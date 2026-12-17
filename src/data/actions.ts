/**
 * Every change the app makes to showroom data goes through these actions. Each one checks the
 * rules, builds all the rows it touches (document, units, receipts, activity log) and saves them in
 * one commit, so a sale, its receipt and the scooter's new status are never saved half-way.
 *
 * Actions throw an Error with a message for the user when a rule is broken.
 */
import type {
  Account,
  AuditEntry,
  Branch,
  ChargeType,
  Customer,
  Expense,
  ExtraCost,
  Guarantor,
  Installment,
  InstallmentFrequency,
  InstallmentPlan,
  LateFeeType,
  MessageLog,
  Part,
  PartAdjustment,
  Payment,
  PaymentAllocation,
  PaymentKind,
  PaymentMode,
  PaymentSplit,
  PurchaseInvoice,
  PurchaseLine,
  PurchaseReturn,
  PurchaseReturnPartLine,
  RecurringExpense,
  Registration,
  WarrantyClaim,
  WarrantyClaimStatus,
  RegistrationStatus,
  Role,
  Sale,
  SaleLine,
  WarrantyTerm,
  ScooterModel,
  ScooterUnit,
  ShowroomData,
  ShowroomSettings,
  Supplier,
  TableName,
  TradeIn,
  UnitCondition,
  RowOf,
} from '@/types/showroom';
import { customerCredit, nextDocNumber, type Derived } from '@/lib/showroom/derive';
import { allocateReceipt, previewPlan } from '@/lib/showroom/installments';
import { dayOf, dayToIso, newId, normSerial, nowIso, round2, rs, todayStr } from '@/lib/showroom/format';
import {
  accountWarnings,
  checkCustomer,
  checkModel,
  checkPart,
  checkUnitPrice,
  customerReceiptWarnings,
  normPhone,
  outByAccount,
  phoneError,
  SCOOTER_PRICE_CHECK,
  registrationErrors,
  supplierPaymentWarnings,
  supplierRefundWarnings,
  warnUnlessConfirmed,
} from '@/lib/showroom/validation';
import { permissionsFor } from '@/lib/showroom/permissions';
import { claimCoverage, deliveredSaleOf, partCoverage } from '@/lib/showroom/warranty';
import { cleanTerms } from '@/lib/showroom/warrantyTerms';
import { WALK_IN_CUSTOMER_ID, walkInCustomer } from './defaults';

export interface Change<T extends TableName = TableName> {
  table: T;
  row: RowOf<T>;
}

export interface Actor {
  userId: string;
  userName: string;
  role: Role;
}

export interface ActionCtx {
  data(): ShowroomData;
  derived(): Derived;
  settings(): ShowroomSettings;
  actor(): Actor;
  branchId(): string;
  /** This PC's letter in document numbers (cloud mode, see pcCode.ts); empty on a single PC. */
  pcCode(): string;
  commit(changes: Change[]): Promise<void>;
}

const EPS = 0.5;
/** A sale price more than this many times the list price is taken as a typing or scanning slip. */
const PRICE_SLIP_FACTOR = 5;
/** A scooter cost above this on a supplier bill is almost always a slip (an extra zero). */
const SCOOTER_COST_CHECK = SCOOTER_PRICE_CHECK;
/** An expense above this is almost always a slip (an extra zero). */
const EXPENSE_CHECK = 5_000_000;

function fail(message: string): never {
  throw new Error(message);
}

const sumSplits = (splits: PaymentSplit[] | undefined) => round2((splits || []).reduce((t, s) => t + (Number(s.amount) || 0), 0));

function cleanSplits(splits: PaymentSplit[] | undefined, accounts: Map<string, Account>): PaymentSplit[] {
  const out: PaymentSplit[] = [];
  for (const s of splits || []) {
    const amount = round2(Number(s.amount) || 0);
    if (amount <= 0) continue;
    if (!s.accountId || !accounts.has(s.accountId)) fail('Choose the account the money goes into (cash, bank or wallet).');
    out.push({ method: s.method, accountId: s.accountId, amount, reference: s.reference?.trim() || undefined });
  }
  return out;
}

const live = <T extends { isDeleted?: boolean }>(rows: T[]) => rows.filter((r) => !r.isDeleted);

export function createActions(ctx: ActionCtx) {
  const now = () => nowIso();

  /** Gives a row its id (if new), createdAt (if new) and a fresh updatedAt. */
  const stamp = <T extends object>(row: T): T & { id: string; createdAt: string; updatedAt: string } => {
    const t = now();
    const r = row as T & { id?: string; createdAt?: string };
    return { ...row, id: r.id || newId(), createdAt: r.createdAt || t, updatedAt: t };
  };

  const audit = (action: string, entity: TableName | string, recordId: string, summary: string, before?: unknown, after?: unknown): Change<'audit_log'> => {
    const a = ctx.actor();
    const row: AuditEntry = stamp({
      at: now(),
      userId: a.userId,
      userName: a.userName,
      action,
      entity: String(entity),
      recordId,
      summary,
      before: before === undefined ? undefined : JSON.parse(JSON.stringify(before)),
      after: after === undefined ? undefined : JSON.parse(JSON.stringify(after)),
    }) as AuditEntry;
    return { table: 'audit_log', row };
  };

  const can = () => permissionsFor(ctx.actor().role);
  const need = (allowed: boolean, what: string) => {
    if (!allowed) fail(`Your role (${ctx.actor().role}) cannot ${what}.`);
  };

  // With several PCs each number carries this PC's letter (S-A00012), so two PCs never make the same one.
  const next = (table: TableName, kind: string, ahead = 1) => nextDocNumber(ctx.derived(), table, kind + ctx.pcCode(), ahead);
  const numbers = {
    // The highest number used so far is kept up to date as documents are saved: no list is searched.
    sale: () => next('sales', 'S-'),
    receipt: () => next('payments', 'R-'),
    voucher: () => next('payments', 'PV-'),
    reversal: () => next('payments', 'RV-'),
    tradeIn: () => next('payments', 'TI-'),
    credit: () => next('payments', 'CA-'),
    purchase: () => next('purchase_invoices', 'PI-'),
    purchaseReturn: () => next('purchase_returns', 'PR-'),
    expense: () => next('expenses', 'EX-'),
    warrantyClaim: () => next('warranty_claims', 'WC-'),
  };

  /** Reserves numbers for several documents made in one go (they are not saved yet). */
  const numberSeq = (table: TableName, kind: string) => {
    let ahead = 0;
    return () => next(table, kind, ++ahead);
  };

  const findUnitByNumber = (value: string, exceptId?: string): ScooterUnit | undefined => {
    const v = normSerial(value);
    if (!v) return undefined;
    return live(ctx.data().units).find((u) => u.id !== exceptId && (normSerial(u.motorNo) === v || normSerial(u.chassisNo) === v));
  };

  const checkUnitNumbers = (motorNo: string, chassisNo: string, exceptId?: string) => {
    const m = normSerial(motorNo);
    const c = normSerial(chassisNo);
    if (!m) fail('Motor number is required.');
    if (!c) fail('Chassis number is required.');
    const units = live(ctx.data().units).filter((u) => u.id !== exceptId);
    const dupM = units.find((u) => normSerial(u.motorNo) === m);
    if (dupM) fail(`Motor number ${m} already exists (chassis ${dupM.chassisNo}).`);
    const dupC = units.find((u) => normSerial(u.chassisNo) === c);
    if (dupC) fail(`Chassis number ${c} already exists (motor ${dupC.motorNo}).`);
  };

  const modelLabel = (modelId: string | undefined) => {
    const m = modelId ? ctx.derived().modelById.get(modelId) : undefined;
    return m ? `${m.brand} ${m.name}` : 'Scooter';
  };

  /** Refuses the errors of a check and asks about its warnings (see validation.ts). */
  const enforce = (chk: { errors: string[]; warnings: string[] }, confirmed: boolean | undefined) => {
    if (chk.errors.length) fail(chk.errors.slice(0, 6).join('\n'));
    warnUnlessConfirmed(chk.warnings, confirmed);
  };

  const notFuture = (day: string | undefined) => {
    if (day && day.slice(0, 10) > todayStr()) fail('The date cannot be in the future.');
  };

  // ------------------------------------------------------------------
  // Master data
  // ------------------------------------------------------------------

  async function saveModel(input: Partial<ScooterModel>, opts: { confirmed?: boolean } = {}): Promise<ScooterModel> {
    need(can().editMasterData, 'change scooter models');
    const brand = input.brand?.trim();
    const name = input.name?.trim();
    if (!brand) fail('Brand is required.');
    if (!name) fail('Model name is required.');
    const existing = input.id ? ctx.derived().modelById.get(input.id) : undefined;
    const dup = live(ctx.data().models).find(
      (m) => m.id !== input.id && m.brand.toLowerCase() === brand.toLowerCase() && m.name.toLowerCase() === name.toLowerCase()
    );
    if (dup) fail(`${brand} ${name} already exists.`);
    const row = stamp({
      ...(existing || {}),
      ...input,
      brand,
      name,
      category: input.category || existing?.category || 'Scooter',
      batteriesPerScooter: Math.max(1, Math.floor(Number(input.batteriesPerScooter ?? existing?.batteriesPerScooter ?? 1))),
      warranty: (input.warranty ?? existing?.warranty ?? []).filter((w) => w.part?.trim()),
      colors: (input.colors ?? existing?.colors ?? []).map((c) => c.trim()).filter(Boolean),
      salePrice: round2(Number(input.salePrice ?? existing?.salePrice ?? 0)),
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as ScooterModel;
    // Impossible specs (a 15 W motor, a 1567 V battery) and a Rs 0 price are refused; a price
    // below the purchase price or with an extra zero is asked about.
    enforce(checkModel(row), opts.confirmed);
    await ctx.commit([
      { table: 'models', row },
      audit(existing ? 'update' : 'create', 'models', row.id, `${existing ? 'Updated' : 'Added'} model ${brand} ${name}`, existing, row),
    ]);
    return row;
  }

  async function deleteModel(id: string) {
    need(can().deleteMasterData, 'delete scooter models');
    const m = ctx.derived().modelById.get(id);
    if (!m) fail('Model not found.');
    if (live(ctx.data().units).some((u) => u.modelId === id)) fail('This model has scooters in the system. Mark it inactive instead.');
    const row = stamp({ ...m, isDeleted: true }) as ScooterModel;
    await ctx.commit([{ table: 'models', row }, audit('delete', 'models', id, `Deleted model ${m.brand} ${m.name}`, m)]);
  }

  async function updateUnit(id: string, patch: Partial<ScooterUnit>, opts: { confirmed?: boolean } = {}) {
    need(can().editUnit, 'edit scooter details');
    const u = ctx.derived().unitById.get(id);
    if (!u) fail('Scooter not found.');
    const motorNo = patch.motorNo !== undefined ? normSerial(patch.motorNo) : u.motorNo;
    const chassisNo = patch.chassisNo !== undefined ? normSerial(patch.chassisNo) : u.chassisNo;
    checkUnitNumbers(motorNo, chassisNo, id);
    const allowed: Partial<ScooterUnit> = {
      motorNo,
      chassisNo,
      batterySerials: patch.batterySerials?.map(normSerial).filter(Boolean) ?? u.batterySerials,
      controllerSerial: patch.controllerSerial !== undefined ? normSerial(patch.controllerSerial) || undefined : u.controllerSerial,
      chargerSerial: patch.chargerSerial !== undefined ? normSerial(patch.chargerSerial) || undefined : u.chargerSerial,
      keyNo: patch.keyNo !== undefined ? patch.keyNo.trim() || undefined : u.keyNo,
      color: patch.color ?? u.color,
      year: patch.year ?? u.year,
      salePrice: patch.salePrice !== undefined ? round2(patch.salePrice) : u.salePrice,
      notes: patch.notes !== undefined ? patch.notes : u.notes,
      branchId: patch.branchId ?? u.branchId,
    };
    // Cost can be corrected only while the scooter is unsold (profit of a sold scooter is history).
    if (patch.purchaseCost !== undefined && patch.purchaseCost !== u.purchaseCost) {
      if (u.status !== 'in_stock') fail('Cost can only be changed while the scooter is in stock.');
      if (!(patch.purchaseCost >= 0)) fail('Cost cannot be below zero.');
      allowed.purchaseCost = round2(patch.purchaseCost);
    }
    const yearNow = new Date().getFullYear();
    if (allowed.year !== u.year && (!allowed.year || allowed.year < 2000 || allowed.year > yearNow + 1)) fail(`Manufacturing year must be between 2000 and ${yearNow + 1}.`);
    const row = stamp({ ...u, ...allowed }) as ScooterUnit;
    // The price only matters while the scooter can still be sold.
    if (row.status === 'in_stock' || row.status === 'booked') {
      const cost = round2((row.purchaseCost || 0) + (row.extraCost || 0) + (ctx.derived().engine.linked.get(id) || 0));
      enforce(checkUnitPrice(row, cost), opts.confirmed);
    }
    await ctx.commit([{ table: 'units', row }, audit('update', 'units', id, `Edited scooter ${row.chassisNo}`, u, row)]);
    return row;
  }

  async function savePart(input: Partial<Part>, opts: { confirmed?: boolean } = {}): Promise<Part> {
    need(can().editMasterData, 'change parts');
    const name = input.name?.trim();
    if (!name) fail('Part name is required.');
    const existing = input.id ? ctx.derived().partById.get(input.id) : undefined;
    const sku = (input.sku ?? existing?.sku ?? '').trim().toUpperCase() || `P-${Date.now().toString(36).toUpperCase()}`;
    const barcode = (input.barcode ?? existing?.barcode ?? '').trim() || undefined;
    const parts = live(ctx.data().parts).filter((p) => p.id !== input.id);
    if (parts.some((p) => p.sku.toUpperCase() === sku)) fail(`SKU ${sku} is already used.`);
    if (barcode && parts.some((p) => p.barcode === barcode)) fail(`Barcode ${barcode} is already used.`);
    const row = stamp({
      ...(existing || {}),
      ...input,
      name,
      sku,
      barcode,
      category: input.category || existing?.category || 'Accessory',
      unitCost: round2(Number(input.unitCost ?? existing?.unitCost ?? 0)),
      salePrice: round2(Number(input.salePrice ?? existing?.salePrice ?? 0)),
      minQty: Number(input.minQty ?? existing?.minQty ?? 0),
      // Opening quantity is set once; later changes go through stock adjustments.
      openingQty: existing ? existing.openingQty : Number(input.openingQty ?? 0),
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as Part;
    // A Rs 0 price is refused; a price below cost or a Helmet filed under Charger is asked about.
    enforce(checkPart(row, ctx.settings().partCategories || []), opts.confirmed);
    await ctx.commit([
      { table: 'parts', row },
      audit(existing ? 'update' : 'create', 'parts', row.id, `${existing ? 'Updated' : 'Added'} part ${name}`, existing, row),
    ]);
    return row;
  }

  async function deletePart(id: string) {
    need(can().deleteMasterData, 'delete parts');
    const p = ctx.derived().partById.get(id);
    if (!p) fail('Part not found.');
    const row = stamp({ ...p, isDeleted: true }) as Part;
    await ctx.commit([{ table: 'parts', row }, audit('delete', 'parts', id, `Deleted part ${p.name}`, p)]);
  }

  async function adjustPartStock(partId: string, qtyChange: number, reason: string) {
    need(can().adjustStock, 'adjust stock');
    const p = ctx.derived().partById.get(partId);
    if (!p) fail('Part not found.');
    if (!qtyChange) fail('Enter the quantity to add or remove.');
    if (!reason.trim()) fail('Give a reason for the adjustment.');
    const a = ctx.actor();
    const row = stamp({
      partId,
      qtyChange,
      reason: reason.trim(),
      date: todayStr(),
      branchId: ctx.branchId(),
      userId: a.userId,
      userName: a.userName,
    }) as PartAdjustment;
    await ctx.commit([
      { table: 'part_adjustments', row },
      audit('adjust', 'parts', partId, `Stock ${qtyChange > 0 ? '+' : ''}${qtyChange} ${p.name}: ${reason.trim()}`),
    ]);
  }

  async function saveCustomer(input: Partial<Customer>, opts: { confirmed?: boolean } = {}): Promise<Customer> {
    const name = input.name?.trim();
    if (!name) fail('Customer name is required.');
    const existing = input.id ? ctx.derived().customerById.get(input.id) : undefined;
    const cnic = input.cnic?.trim() || undefined;
    if (cnic && !/^\d{5}-\d{7}-\d$/.test(cnic)) fail('CNIC must look like 35202-1234567-1.');
    if (cnic) {
      const dup = live(ctx.data().customers).find((c) => c.id !== input.id && c.cnic === cnic);
      if (dup) fail(`A customer with CNIC ${cnic} already exists: ${dup.name}.`);
    }
    if (existing && input.openingBalance !== undefined && input.openingBalance !== existing.openingBalance) {
      need(can().editMasterData, 'change an opening balance');
    }
    const row = stamp({
      ...(existing || {}),
      ...input,
      name,
      cnic,
      phone: (input.phone ?? existing?.phone ?? '').trim(),
      openingBalance: round2(Number(input.openingBalance ?? existing?.openingBalance ?? 0)),
      branchId: input.branchId ?? existing?.branchId ?? ctx.branchId(),
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as Customer;
    // A phone that cannot be a phone is refused; a phone already saved for another customer is
    // asked about (usually the same person added twice). An unchanged phone is not asked again.
    const chk = checkCustomer(row, live(ctx.data().customers));
    if (existing && normPhone(existing.phone) === normPhone(row.phone)) chk.warnings = [];
    enforce(chk, opts.confirmed);
    await ctx.commit([
      { table: 'customers', row },
      audit(existing ? 'update' : 'create', 'customers', row.id, `${existing ? 'Updated' : 'Added'} customer ${name}`, existing, row),
    ]);
    return row;
  }

  async function deleteCustomer(id: string) {
    need(can().deleteMasterData, 'delete customers');
    const c = ctx.derived().customerById.get(id);
    if (!c) fail('Customer not found.');
    if (live(ctx.data().sales).some((s) => s.customerId === id)) fail('This customer has sales. Mark them inactive instead.');
    if (Math.abs(ctx.derived().customerBalance.get(id) || 0) > EPS) fail('This customer has a balance. Clear it first.');
    const row = stamp({ ...c, isDeleted: true }) as Customer;
    await ctx.commit([{ table: 'customers', row }, audit('delete', 'customers', id, `Deleted customer ${c.name}`, c)]);
  }

  async function saveSupplier(input: Partial<Supplier>): Promise<Supplier> {
    need(can().purchase, 'manage suppliers');
    const name = input.name?.trim();
    if (!name) fail('Supplier name is required.');
    const phoneProblem = phoneError(input.phone);
    if (phoneProblem) fail(phoneProblem);
    const existing = input.id ? ctx.derived().supplierById.get(input.id) : undefined;
    const row = stamp({
      ...(existing || {}),
      ...input,
      name,
      phone: (input.phone ?? existing?.phone ?? '').trim(),
      openingBalance: round2(Number(input.openingBalance ?? existing?.openingBalance ?? 0)),
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as Supplier;
    await ctx.commit([
      { table: 'suppliers', row },
      audit(existing ? 'update' : 'create', 'suppliers', row.id, `${existing ? 'Updated' : 'Added'} supplier ${name}`, existing, row),
    ]);
    return row;
  }

  async function deleteSupplier(id: string) {
    need(can().deleteMasterData, 'delete suppliers');
    const s = ctx.derived().supplierById.get(id);
    if (!s) fail('Supplier not found.');
    if (live(ctx.data().purchase_invoices).some((p) => p.supplierId === id)) fail('This supplier has purchase invoices. Mark them inactive instead.');
    if (Math.abs(ctx.derived().supplierBalance.get(id) || 0) > EPS) fail('This supplier has a balance. Clear it first.');
    const row = stamp({ ...s, isDeleted: true }) as Supplier;
    await ctx.commit([{ table: 'suppliers', row }, audit('delete', 'suppliers', id, `Deleted supplier ${s.name}`, s)]);
  }

  async function saveBranch(input: Partial<Branch>): Promise<Branch> {
    need(can().manageBranches, 'manage branches');
    const name = input.name?.trim();
    if (!name) fail('Branch name is required.');
    const existing = input.id ? ctx.derived().branchById.get(input.id) : undefined;
    const row = stamp({ ...(existing || {}), ...input, name, isActive: input.isActive ?? existing?.isActive ?? true, createdAt: existing?.createdAt }) as Branch;
    await ctx.commit([
      { table: 'branches', row },
      audit(existing ? 'update' : 'create', 'branches', row.id, `${existing ? 'Updated' : 'Added'} branch ${name}`, existing, row),
    ]);
    return row;
  }

  async function saveAccount(input: Partial<Account>): Promise<Account> {
    need(can().manageSettings, 'manage accounts');
    const name = input.name?.trim();
    if (!name) fail('Account name is required.');
    const existing = input.id ? ctx.derived().accountById.get(input.id) : undefined;
    const row = stamp({
      ...(existing || {}),
      ...input,
      name,
      type: input.type || existing?.type || 'cash',
      openingBalance: round2(Number(input.openingBalance ?? existing?.openingBalance ?? 0)),
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as Account;
    await ctx.commit([
      { table: 'accounts', row },
      audit(existing ? 'update' : 'create', 'accounts', row.id, `${existing ? 'Updated' : 'Added'} account ${name}`, existing, row),
    ]);
    return row;
  }

  async function updateSettings(patch: Partial<ShowroomSettings>) {
    need(can().manageSettings, 'change settings');
    const before = ctx.settings();
    const row = stamp({ ...before, ...patch, id: 'store' }) as ShowroomSettings;
    await ctx.commit([{ table: 'settings', row }, audit('update', 'settings', 'store', 'Changed settings')]);
  }

  /** Anyone who may enter expenses can add a new expense category on the spot. */
  async function addExpenseCategory(name: string): Promise<string> {
    need(can().addExpense, 'add expense categories');
    const v = name.trim().replace(/\s+/g, ' ');
    if (!v) fail('Type a category name.');
    if (v.length > 40) fail('Category name is too long (40 letters at most).');
    const before = ctx.settings();
    const list = before.expenseCategories || [];
    const hit = list.find((c) => c.toLowerCase() === v.toLowerCase());
    if (hit) return hit;
    const row = stamp({ ...before, expenseCategories: [...list, v], id: 'store' }) as ShowroomSettings;
    await ctx.commit([{ table: 'settings', row }, audit('update', 'settings', 'store', `Added expense category ${v}`)]);
    return v;
  }

  // ------------------------------------------------------------------
  // Purchases (stock-in)
  // ------------------------------------------------------------------

  interface NewUnitRow {
    motorNo: string;
    chassisNo: string;
    batterySerials: string[];
    controllerSerial?: string;
    chargerSerial?: string;
    keyNo?: string;
    color: string;
    year: number;
    salePrice?: number;
    notes?: string;
  }

  interface NewPurchaseInput {
    supplierId: string;
    supplierInvoiceNo?: string;
    date: string;
    paymentTerms?: string;
    dueDate?: string;
    notes?: string;
    lines: Array<{ kind: 'model' | 'part'; modelId?: string; partId?: string; qty: number; unitCost: number; units?: NewUnitRow[] }>;
    extraCosts: ExtraCost[];
    extraCostsPaidTo: 'supplier' | 'separately';
    extraCostsAccountId?: string;
    /** How extra costs are spread over the scooters: by cost (default) or equally. */
    spread?: 'value' | 'equal';
    payNow?: { splits: PaymentSplit[]; note?: string };
    /** The user saw the warnings (price below cost, paying more than the bill ...) and said save anyway. */
    confirmed?: boolean;
  }

  /** Checks a stock-in before saving. Returns every problem found (empty = OK). */
  function validatePurchase(input: NewPurchaseInput): string[] {
    const errors: string[] = [];
    const d = ctx.derived();
    if (!d.supplierById.has(input.supplierId)) errors.push('Choose a supplier.');
    if (!input.date) errors.push('Enter the invoice date.');
    else if (input.date > todayStr()) errors.push('The invoice date cannot be in the future.');
    if (input.dueDate && input.date && input.dueDate < input.date) errors.push('The due date is before the invoice date.');
    if (!input.lines.length) errors.push('Add at least one line.');
    const seenMotor = new Map<string, string>();
    const seenChassis = new Map<string, string>();
    const units = live(ctx.data().units);
    const existingMotor = new Set(units.map((u) => normSerial(u.motorNo)));
    const existingChassis = new Set(units.map((u) => normSerial(u.chassisNo)));
    input.lines.forEach((l, li) => {
      const ln = `Line ${li + 1}`;
      if (!(l.qty > 0)) errors.push(`${ln}: quantity must be more than 0.`);
      if (!(l.unitCost >= 0)) errors.push(`${ln}: enter the unit cost.`);
      if (l.kind === 'part') {
        if (!l.partId || !d.partById.has(l.partId)) errors.push(`${ln}: choose a part.`);
        return;
      }
      const model = l.modelId ? d.modelById.get(l.modelId) : undefined;
      if (!model) {
        errors.push(`${ln}: choose a scooter model.`);
        return;
      }
      const rows = l.units || [];
      if (rows.length !== l.qty) errors.push(`${ln} (${model.brand} ${model.name}): ${l.qty} scooters but ${rows.length} rows of numbers.`);
      rows.forEach((u, ri) => {
        const rn = `${model.name} row ${ri + 1}`;
        const m = normSerial(u.motorNo);
        const c = normSerial(u.chassisNo);
        if (!m) errors.push(`${rn}: motor number missing.`);
        if (!c) errors.push(`${rn}: chassis number missing.`);
        if (m && existingMotor.has(m)) errors.push(`${rn}: motor number ${m} already exists.`);
        if (c && existingChassis.has(c)) errors.push(`${rn}: chassis number ${c} already exists.`);
        if (m && seenMotor.has(m)) errors.push(`${rn}: motor number ${m} is repeated (${seenMotor.get(m)}).`);
        if (c && seenChassis.has(c)) errors.push(`${rn}: chassis number ${c} is repeated (${seenChassis.get(c)}).`);
        if (m) seenMotor.set(m, rn);
        if (c) seenChassis.set(c, rn);
        const serials = (u.batterySerials || []).map(normSerial).filter(Boolean);
        if (serials.length < (model.batteriesPerScooter || 1)) {
          errors.push(`${rn}: ${model.batteriesPerScooter || 1} battery serial number(s) needed.`);
        }
        if (!u.color?.trim()) errors.push(`${rn}: colour missing.`);
        if (!u.year || u.year < 2000 || u.year > new Date().getFullYear() + 1) errors.push(`${rn}: manufacturing year missing or wrong.`);
        if (!(Number(u.salePrice ?? model.salePrice) > 0)) errors.push(`${rn}: sale price missing (Rs 0). Set it here or on the model.`);
      });
    });
    const extra = round2(input.extraCosts.reduce((t, x) => t + (Number(x.amount) || 0), 0));
    if (extra > 0 && input.extraCostsPaidTo === 'separately' && !input.extraCostsAccountId) {
      errors.push('Choose the account the extra costs were paid from.');
    }
    if (extra > 0 && !input.lines.some((l) => l.kind === 'model')) {
      errors.push('Extra costs are spread over scooters: add a scooter line or remove the extra costs.');
    }
    return errors;
  }

  async function createPurchase(input: NewPurchaseInput): Promise<PurchaseInvoice> {
    need(can().purchase, 'record purchases');
    const errors = validatePurchase(input);
    if (errors.length) fail(errors.slice(0, 6).join('\n') + (errors.length > 6 ? `\n... and ${errors.length - 6} more` : ''));
    const d = ctx.derived();
    const a = ctx.actor();
    const branchId = ctx.branchId();
    const invoiceId = newId();
    const extraCosts = input.extraCosts
      .map((x) => ({ label: x.label.trim() || 'Extra cost', amount: round2(Number(x.amount) || 0) }))
      .filter((x) => x.amount > 0);
    const extraTotal = round2(extraCosts.reduce((t, x) => t + x.amount, 0));

    // Scooters on the invoice, to spread the extra costs over.
    const scooterCosts: number[] = [];
    for (const l of input.lines) if (l.kind === 'model') for (let i = 0; i < l.qty; i++) scooterCosts.push(l.unitCost);
    const totalScooterCost = scooterCosts.reduce((t, x) => t + x, 0);
    const shares = scooterCosts.map((cost) =>
      extraTotal <= 0
        ? 0
        : input.spread === 'equal' || totalScooterCost <= 0
          ? extraTotal / scooterCosts.length
          : (extraTotal * cost) / totalScooterCost
    );
    // Whole rupees per scooter; the last scooter takes the rounding difference.
    const rounded = shares.map((s) => Math.round(s));
    if (rounded.length) rounded[rounded.length - 1] = round2(extraTotal - rounded.slice(0, -1).reduce((t, x) => t + x, 0));

    const changes: Change[] = [];
    const lines: PurchaseLine[] = [];
    let shareIdx = 0;
    for (const l of input.lines) {
      if (l.kind === 'part') {
        const part = d.partById.get(l.partId!)!;
        lines.push({ id: newId(), kind: 'part', partId: part.id, description: part.name, qty: l.qty, unitCost: round2(l.unitCost) });
        continue;
      }
      const model = d.modelById.get(l.modelId!)!;
      const unitIds: string[] = [];
      for (const u of l.units || []) {
        const unit = stamp({
          modelId: model.id,
          motorNo: normSerial(u.motorNo),
          chassisNo: normSerial(u.chassisNo),
          batterySerials: (u.batterySerials || []).map(normSerial).filter(Boolean),
          controllerSerial: normSerial(u.controllerSerial) || undefined,
          chargerSerial: normSerial(u.chargerSerial) || undefined,
          keyNo: u.keyNo?.trim() || undefined,
          color: u.color.trim(),
          year: Number(u.year),
          condition: 'new' as UnitCondition,
          purchaseCost: round2(l.unitCost),
          extraCost: rounded[shareIdx++] || 0,
          salePrice: round2(u.salePrice ?? model.salePrice ?? 0),
          supplierId: input.supplierId,
          purchaseInvoiceId: invoiceId,
          branchId,
          status: 'in_stock' as const,
          stockInDate: input.date,
          notes: u.notes?.trim() || undefined,
        }) as ScooterUnit;
        unitIds.push(unit.id);
        changes.push({ table: 'units', row: unit });
      }
      lines.push({
        id: newId(),
        kind: 'model',
        modelId: model.id,
        description: `${model.brand} ${model.name}`,
        qty: l.qty,
        unitCost: round2(l.unitCost),
        unitIds,
      });
    }
    const subtotal = round2(lines.reduce((t, l) => t + l.qty * l.unitCost, 0));
    const invoice = stamp({
      id: invoiceId,
      number: numbers.purchase(),
      supplierId: input.supplierId,
      supplierInvoiceNo: input.supplierInvoiceNo?.trim() || undefined,
      date: input.date,
      paymentTerms: input.paymentTerms?.trim() || undefined,
      dueDate: input.dueDate || undefined,
      branchId,
      lines,
      extraCosts,
      extraCostsPaidTo: input.extraCostsPaidTo,
      extraCostsAccountId: input.extraCostsPaidTo === 'separately' ? input.extraCostsAccountId : undefined,
      subtotal,
      extraCostTotal: extraTotal,
      total: round2(subtotal + (input.extraCostsPaidTo === 'supplier' ? extraTotal : 0)),
      notes: input.notes?.trim() || undefined,
      status: 'posted' as const,
      userId: a.userId,
      userName: a.userName,
    }) as PurchaseInvoice;
    changes.unshift({ table: 'purchase_invoices', row: invoice });

    if (input.payNow) {
      const splits = cleanSplits(input.payNow.splits, d.accountById);
      const amount = sumSplits(splits);
      if (amount > 0) {
        changes.push({
          table: 'payments',
          row: stamp({
            receiptNo: numbers.voucher(),
            date: dayToIso(input.date),
            branchId,
            userId: a.userId,
            userName: a.userName,
            direction: 'out' as const,
            partyType: 'supplier' as const,
            partyId: input.supplierId,
            kind: 'supplier_payment' as PaymentKind,
            purchaseInvoiceId: invoiceId,
            amount,
            splits,
            allocations: [],
            note: input.payNow.note?.trim() || `Paid with ${invoice.number}`,
          }) as Payment,
        });
      }
    }
    // Unusual values are asked about before anything is saved.
    const warnings: string[] = [];
    const belowCost = new Map<string, { n: number; price: number; cost: number }>();
    for (const c of changes) {
      if (c.table !== 'units') continue;
      const u = c.row as ScooterUnit;
      const cost = round2(u.purchaseCost + u.extraCost);
      if (cost > 0 && u.salePrice < cost - EPS) {
        const g = belowCost.get(u.modelId) || { n: 0, price: u.salePrice, cost };
        belowCost.set(u.modelId, { n: g.n + 1, price: Math.min(g.price, u.salePrice), cost: Math.max(g.cost, cost) });
      }
    }
    for (const [modelId, g] of belowCost) {
      warnings.push(`${g.n} x ${modelLabel(modelId)} would be priced ${rs(g.price)}, less than the cost of ${rs(g.cost)} each. Change the sale price on the model or on each scooter.`);
    }
    for (const l of input.lines) {
      if (l.kind === 'model') {
        if (l.unitCost > SCOOTER_COST_CHECK) warnings.push(`${modelLabel(l.modelId)} costs ${rs(l.unitCost)} each. Check for an extra zero.`);
        else if (!(l.unitCost > 0)) warnings.push(`${modelLabel(l.modelId)} has a cost of Rs 0. Enter the price on the supplier's bill.`);
      } else {
        const part = d.partById.get(l.partId!);
        if (part && l.unitCost > 0 && part.salePrice < l.unitCost - EPS) {
          warnings.push(`${part.name} costs ${rs(l.unitCost)} but sells for ${rs(part.salePrice)}. Change its sale price after saving if this is right.`);
        }
      }
    }
    const paidNow = changes.filter((c) => c.table === 'payments').reduce((t, c) => t + (c.row as Payment).amount, 0);
    if (paidNow > invoice.total + EPS) {
      warnings.push(`Paying ${rs(paidNow)} now is more than this bill of ${rs(invoice.total)}. The extra ${rs(paidNow - invoice.total)} becomes an advance with the supplier.`);
    }
    const out = outByAccount(input.payNow ? cleanSplits(input.payNow.splits, d.accountById) : []);
    if (invoice.extraCostsAccountId && invoice.extraCostsPaidTo === 'separately' && extraTotal > 0) {
      out.set(invoice.extraCostsAccountId, round2((out.get(invoice.extraCostsAccountId) || 0) + extraTotal));
    }
    warnings.push(...accountWarnings(d, out));
    warnUnlessConfirmed(warnings, input.confirmed);

    const scooterCount = lines.filter((l) => l.kind === 'model').reduce((t, l) => t + l.qty, 0);
    changes.push(
      audit('create', 'purchase_invoices', invoiceId, `Stock-in ${invoice.number}: ${scooterCount} scooter(s), total ${invoice.total}`, undefined, {
        supplier: d.supplierById.get(input.supplierId)?.name,
        total: invoice.total,
      })
    );
    await ctx.commit(changes);
    return invoice;
  }

  async function cancelPurchase(id: string, reason: string) {
    need(can().cancelPurchase, 'cancel purchase invoices');
    const inv = ctx.derived().purchaseById.get(id);
    if (!inv || inv.status !== 'posted') fail('Invoice not found or already cancelled.');
    if (!reason.trim()) fail('Give a reason for cancelling.');
    const units = live(ctx.data().units).filter((u) => u.purchaseInvoiceId === id);
    const notInStock = units.filter((u) => u.status !== 'in_stock');
    if (notInStock.length) fail(`Cannot cancel: ${notInStock.length} scooter(s) from this invoice are booked, sold or returned.`);
    const changes: Change[] = [
      { table: 'purchase_invoices', row: stamp({ ...inv, status: 'cancelled' as const, cancelReason: reason.trim() }) as PurchaseInvoice },
      ...units.map((u) => ({ table: 'units' as const, row: stamp({ ...u, isDeleted: true }) as ScooterUnit })),
      audit('cancel', 'purchase_invoices', id, `Cancelled ${inv.number}: ${reason.trim()}`, inv),
    ];
    await ctx.commit(changes);
  }

  async function createPurchaseReturn(input: {
    supplierId: string;
    date: string;
    unitIds: string[];
    partLines: PurchaseReturnPartLine[];
    amount?: number;
    reason?: string;
  }): Promise<PurchaseReturn> {
    need(can().purchase, 'return stock to suppliers');
    const d = ctx.derived();
    if (!d.supplierById.has(input.supplierId)) fail('Choose the supplier.');
    if (!input.unitIds.length && !input.partLines.length) fail('Add the scooters or parts being returned.');
    const units = input.unitIds.map((id) => d.unitById.get(id));
    units.forEach((u) => {
      if (!u) fail('Scooter not found.');
      if (u.status !== 'in_stock') fail(`Scooter ${u.chassisNo} is not in stock.`);
    });
    for (const pl of input.partLines) {
      const part = d.partById.get(pl.partId);
      if (!part) fail('Part not found.');
      if (!(pl.qty > 0)) fail(`Enter the quantity of ${part.name} being returned.`);
      if ((d.partQty.get(pl.partId) || 0) < pl.qty) fail(`Only ${d.partQty.get(pl.partId) || 0} ${part.name} in stock.`);
    }
    const defaultAmount = round2(
      units.reduce((t, u) => t + (u!.purchaseCost || 0), 0) + input.partLines.reduce((t, pl) => t + pl.qty * pl.unitCost, 0)
    );
    const amount = round2(input.amount ?? defaultAmount);
    if (!(amount >= 0)) fail('Enter the amount to take off the supplier balance.');
    const a = ctx.actor();
    const ret = stamp({
      number: numbers.purchaseReturn(),
      supplierId: input.supplierId,
      date: input.date || todayStr(),
      branchId: ctx.branchId(),
      unitIds: input.unitIds,
      partLines: input.partLines.map((p) => ({ ...p, unitCost: round2(p.unitCost) })),
      amount,
      reason: input.reason?.trim() || undefined,
      userId: a.userId,
      userName: a.userName,
    }) as PurchaseReturn;
    const changes: Change[] = [
      { table: 'purchase_returns', row: ret },
      ...units.map((u) => ({ table: 'units' as const, row: stamp({ ...u!, status: 'returned' as const }) as ScooterUnit })),
      audit('create', 'purchase_returns', ret.id, `Purchase return ${ret.number}: ${units.length} scooter(s), ${amount}`),
    ];
    await ctx.commit(changes);
    return ret;
  }

  // ------------------------------------------------------------------
  // Sales, bookings, installments
  // ------------------------------------------------------------------

  interface PlanInput {
    downPayment: number;
    count: number;
    frequency: InstallmentFrequency;
    markupPct: number;
    firstDueDate: string;
    lateFeeEnabled: boolean;
    lateFeeType: LateFeeType;
    lateFeeValue: number;
    graceDays: number;
    guarantor?: Guarantor;
    chequeNumbers?: string[];
  }

  interface TradeInInput {
    modelId: string;
    motorNo: string;
    chassisNo: string;
    color: string;
    year?: number;
    conditionNotes?: string;
    agreedValue: number;
    /** Sale price of the used scooter (defaults to the agreed value). */
    resalePrice?: number;
  }

  /** One scooter on a sale: a scooter in stock, or (bookings only) a model not in stock yet. */
  interface SaleScooterInput {
    unitId?: string;
    /** Booking by model: the scooter is chosen when it is delivered. */
    modelId?: string;
    color?: string;
    /** Left out: the list price. */
    price?: number;
    discount?: number;
    /** Warranty for this scooter on this sale. Left out: the model's terms. Only an admin can change it. */
    warranty?: WarrantyTerm[];
    /** With `registration` on the sale: registration and number plate for this scooter too (default yes). */
    register?: boolean;
  }

  interface NewSaleInput {
    customerId: string;
    date?: string; // YYYY-MM-DD
    paymentMode: PaymentMode;
    /** The scooters sold or booked on this one bill. */
    scooters?: SaleScooterInput[];
    /** One scooter (older callers): used when `scooters` is left out. */
    unitId?: string;
    unitPrice?: number;
    unitDiscount?: number;
    unitWarranty?: WarrantyTerm[];
    bookingModelId?: string;
    bookingColor?: string;
    parts: Array<{ partId: string; qty: number; price: number; discount?: number }>;
    freeItems: Array<{ partId: string; qty: number }>;
    charges: Array<{ type: ChargeType; description: string; amount: number }>;
    /** Overall discount on top of line discounts. */
    discount: number;
    tradeIn?: TradeInInput;
    /** Registration fee and plate charge for EACH registered scooter. */
    registration?: { registrationFee: number; plateCharge: number };
    plan?: PlanInput;
    promisedDate?: string;
    payment: { splits: PaymentSplit[]; note?: string };
    useCredit?: number;
    notes?: string;
    /** The user saw the warnings (selling below cost) and said save anyway. */
    confirmed?: boolean;
  }

  type ScooterFields = Pick<NewSaleInput, 'scooters' | 'unitId' | 'unitPrice' | 'unitDiscount' | 'unitWarranty' | 'bookingModelId' | 'bookingColor'>;

  /** The scooters of a new sale: `scooters`, or the one-scooter fields older callers send. */
  function scootersOf(input: ScooterFields): SaleScooterInput[] {
    if (input.scooters) return input.scooters;
    const one = { price: input.unitPrice, discount: input.unitDiscount, warranty: input.unitWarranty };
    if (input.unitId) return [{ unitId: input.unitId, ...one }];
    if (input.bookingModelId) return [{ modelId: input.bookingModelId, color: input.bookingColor, ...one }];
    return [];
  }

  /** How many scooters get a registration and number plate. */
  const registeredCount = (scooters: SaleScooterInput[], registration: NewSaleInput['registration']) =>
    registration && (registration.registrationFee > 0 || registration.plateCharge > 0) ? scooters.filter((s) => s.register !== false).length : 0;

  /** Charge lines for registering `count` scooters (fee and plate per scooter, as quantity x price). */
  function registrationLines(registration: NewSaleInput['registration'], count: number): SaleLine[] {
    if (!registration || count <= 0) return [];
    const out: SaleLine[] = [];
    const add = (chargeType: ChargeType, description: string, amount: number) => {
      const price = round2(Number(amount) || 0);
      if (price > 0) out.push({ id: newId(), kind: 'charge', chargeType, description, qty: count, price, discount: 0, cost: 0 });
    };
    add('registration', 'Registration fee', registration.registrationFee);
    add('plate', 'Number plate', registration.plateCharge);
    return out;
  }

  /** A sale whose scooter and parts go for less than they cost. */
  function belowCostWarnings(lines: SaleLine[], overallDiscount: number): string[] {
    const goods = lines.filter((l) => (l.kind === 'unit' && l.unitId) || l.kind === 'part');
    const cost = round2(goods.reduce((t, l) => t + (l.cost || 0), 0));
    if (cost <= 0) return [];
    const net = round2(goods.reduce((t, l) => t + l.price * l.qty - (l.discount || 0), 0) - (overallDiscount || 0));
    if (net >= cost - EPS) return [];
    return [`This sells for ${rs(net)} (after discount), which is ${rs(cost - net)} less than what it cost the showroom (${rs(cost)}).`];
  }

  interface SaleResult {
    sale: Sale;
    receipts: Payment[];
  }

  /**
   * Builds the lines and totals of a sale: one line per scooter, then parts, free items and charges.
   * Shared by the sale screen preview and createSale.
   */
  function buildSaleLines(input: ScooterFields & Pick<NewSaleInput, 'parts' | 'freeItems' | 'charges' | 'registration'>) {
    const d = ctx.derived();
    const lines: SaleLine[] = [];
    const scooters = scootersOf(input);
    const seen = new Set<string>();
    for (const s of scooters) {
      if (s.unitId) {
        const u = d.unitById.get(s.unitId);
        if (!u) fail('Scooter not found.');
        if (seen.has(u.id)) fail(`Scooter ${u.chassisNo} is added twice.`);
        seen.add(u.id);
        const cost = d.unitCost.get(u.id)?.total ?? u.purchaseCost;
        lines.push({
          id: newId(),
          kind: 'unit',
          unitId: u.id,
          modelId: u.modelId,
          description: `${modelLabel(u.modelId)} - ${u.color}${u.condition === 'used' ? ' (used)' : ''}`,
          qty: 1,
          price: round2(s.price ?? u.salePrice),
          discount: round2(s.discount || 0),
          cost,
          warranty: cleanTerms(s.warranty ?? d.modelById.get(u.modelId)?.warranty),
        });
      } else if (s.modelId) {
        const m = d.modelById.get(s.modelId);
        if (!m) fail('Model not found.');
        const color = s.color?.trim() || undefined;
        lines.push({
          id: newId(),
          kind: 'unit',
          modelId: m.id,
          description: `${m.brand} ${m.name}${color ? ` - ${color}` : ''}`,
          qty: 1,
          price: round2(s.price ?? m.salePrice),
          discount: round2(s.discount || 0),
          cost: 0,
          warranty: cleanTerms(s.warranty ?? m.warranty),
          color,
        });
      } else {
        fail('Choose the scooter (or the model to book).');
      }
    }
    for (const p of input.parts) {
      const part = d.partById.get(p.partId);
      if (!part) fail('Part not found.');
      if (!(p.qty > 0)) fail(`Quantity of ${part.name} must be more than 0.`);
      lines.push({
        id: newId(),
        kind: 'part',
        partId: part.id,
        description: part.name,
        qty: p.qty,
        price: round2(p.price),
        discount: round2(p.discount || 0),
        cost: round2(part.unitCost * p.qty),
      });
    }
    for (const f of input.freeItems) {
      const part = d.partById.get(f.partId);
      if (!part) fail('Part not found.');
      if (!(f.qty > 0)) fail(`Quantity of ${part.name} must be more than 0.`);
      lines.push({
        id: newId(),
        kind: 'free',
        partId: part.id,
        description: `${part.name} (free)`,
        qty: f.qty,
        price: 0,
        discount: 0,
        cost: round2(part.unitCost * f.qty),
      });
    }
    for (const c of input.charges) {
      const amount = round2(Number(c.amount) || 0);
      if (amount <= 0) continue;
      lines.push({
        id: newId(),
        kind: 'charge',
        chargeType: c.type,
        description: c.description.trim() || 'Charge',
        qty: 1,
        price: amount,
        discount: 0,
        cost: 0,
      });
    }
    lines.push(...registrationLines(input.registration, registeredCount(scooters, input.registration)));
    return lines;
  }

  function saleTotals(lines: SaleLine[], overallDiscount: number, markupAmount = 0) {
    const goods = lines.filter((l) => l.kind === 'unit' || l.kind === 'part');
    const subtotal = round2(goods.reduce((t, l) => t + l.price * l.qty, 0));
    const lineDiscounts = round2(goods.reduce((t, l) => t + (l.discount || 0), 0));
    const discount = round2(lineDiscounts + (overallDiscount || 0));
    const chargesTotal = round2(lines.filter((l) => l.kind === 'charge').reduce((t, l) => t + l.price * l.qty, 0));
    const base = round2(subtotal - discount + chargesTotal);
    return { subtotal, discount, chargesTotal, base, markupAmount: round2(markupAmount), total: round2(base + markupAmount) };
  }

  /**
   * A price far above the list price is almost always a slip (a barcode scanned into the price
   * box, an extra zero). It is refused rather than saved.
   */
  function checkPrices(lines: SaleLine[]) {
    const d = ctx.derived();
    for (const l of lines) {
      if (l.kind !== 'unit' && l.kind !== 'part') continue;
      const list = l.kind === 'part' ? d.partById.get(l.partId || '')?.salePrice : l.unitId ? d.unitById.get(l.unitId)?.salePrice : d.modelById.get(l.modelId || '')?.salePrice;
      if (list && list > 0 && l.price > list * PRICE_SLIP_FACTOR) {
        fail(`The price of ${l.description} (${l.price.toLocaleString('en-PK')}) is more than ${PRICE_SLIP_FACTOR} times its list price. Check it.`);
      }
    }
  }

  function checkPartStock(lines: SaleLine[]) {
    const d = ctx.derived();
    const need_ = new Map<string, number>();
    for (const l of lines) if ((l.kind === 'part' || l.kind === 'free') && l.partId) need_.set(l.partId, (need_.get(l.partId) || 0) + l.qty);
    for (const [partId, qty] of need_) {
      const have = d.partQty.get(partId) || 0;
      if (have < qty) fail(`Only ${have} ${d.partById.get(partId)?.name || 'item'} in stock.`);
    }
  }

  function buildPlan(p: PlanInput, price: number): { plan: InstallmentPlan; schedule: Array<{ seq: number; dueDate: string; amount: number }> } {
    if (!(p.count >= 1)) fail('Number of installments must be at least 1.');
    if (!(p.downPayment >= 0)) fail('Down payment cannot be negative.');
    if (p.downPayment > price + EPS) fail('Down payment is more than the price.');
    if (!p.firstDueDate) fail('Choose the first installment date.');
    const pv = previewPlan({ price, downPayment: p.downPayment, count: p.count, frequency: p.frequency, markupPct: p.markupPct, firstDueDate: p.firstDueDate });
    if (pv.financed <= 0) fail('Nothing left to pay in installments: use full payment instead.');
    const g = p.guarantor;
    const guarantor = g && g.name?.trim() ? { ...g, name: g.name.trim() } : undefined;
    if (guarantor?.cnic && !/^\d{5}-\d{7}-\d$/.test(guarantor.cnic)) fail('Guarantor CNIC must look like 35202-1234567-1.');
    return {
      plan: {
        price: round2(price),
        downPayment: round2(p.downPayment),
        count: Math.floor(p.count),
        frequency: p.frequency,
        markupPct: p.markupPct || 0,
        markupAmount: pv.markupAmount,
        installmentAmount: pv.installmentAmount,
        firstDueDate: p.firstDueDate,
        lateFeeEnabled: !!p.lateFeeEnabled,
        lateFeeType: p.lateFeeType,
        lateFeeValue: Number(p.lateFeeValue) || 0,
        graceDays: Number(p.graceDays) || 0,
        guarantor,
        chequeNumbers: (p.chequeNumbers || []).map((c) => c.trim()).filter(Boolean),
      },
      schedule: pv.schedule,
    };
  }

  function installmentRows(sale: Sale, schedule: Array<{ seq: number; dueDate: string; amount: number }>): Installment[] {
    return schedule.map(
      (s) =>
        stamp({
          saleId: sale.id,
          customerId: sale.customerId,
          seq: s.seq,
          dueDate: s.dueDate,
          amount: s.amount,
          lateFee: 0,
        }) as Installment
    );
  }

  function receipt(fields: Partial<Payment> & Pick<Payment, 'direction' | 'partyType' | 'partyId' | 'kind' | 'amount' | 'receiptNo'>): Payment {
    const a = ctx.actor();
    return stamp({
      date: now(),
      branchId: ctx.branchId(),
      userId: a.userId,
      userName: a.userName,
      splits: [],
      allocations: [],
      ...fields,
    }) as Payment;
  }

  async function createSale(input: NewSaleInput): Promise<SaleResult> {
    need(can().sell, 'make sales');
    const d = ctx.derived();
    const a = ctx.actor();
    const branchId = ctx.branchId();
    const isBooking = input.paymentMode === 'booking';
    const changes: Change[] = [];

    // Customer.
    const customerId = input.customerId;
    if (customerId === WALK_IN_CUSTOMER_ID && !d.customerById.has(WALK_IN_CUSTOMER_ID)) {
      changes.push({ table: 'customers', row: walkInCustomer() });
    } else if (!d.customerById.has(customerId)) {
      fail('Choose or add the customer.');
    }
    const walkIn = customerId === WALK_IN_CUSTOMER_ID;

    // Scooters: one or more on the same bill.
    // Only the admin may give a different warranty from the model's.
    const scooters = scootersOf(input).map((s) => ({ ...s, warranty: can().manageSettings ? s.warranty : undefined }));
    const units: ScooterUnit[] = [];
    for (const s of scooters) {
      if (s.unitId) {
        const unit = d.unitById.get(s.unitId);
        if (!unit) fail('Scooter not found.');
        if (unit.status !== 'in_stock') fail(`Scooter ${unit.chassisNo} is not in stock (${unit.status.replace('_', ' ')}).`);
        if (units.some((u) => u.id === unit.id)) fail(`Scooter ${unit.chassisNo} is added twice.`);
        units.push(unit);
      } else if (s.modelId) {
        if (!isBooking) fail('A model that is not in stock can only be booked. Choose a scooter in stock to sell.');
      } else {
        fail('Choose the scooter (or the model to book).');
      }
    }
    if (isBooking && !scooters.length) fail('A booking needs a scooter or a model.');
    if (walkIn && (scooters.length || isBooking || input.paymentMode !== 'full')) {
      fail('A walk-in customer can only buy parts with full payment. Add the customer for a scooter sale.');
    }

    const lines = buildSaleLines({
      scooters,
      parts: input.parts,
      freeItems: input.freeItems,
      charges: input.charges,
      registration: input.registration,
    });
    // Free gifts and charges go with something sold: a sale of only free items would be a Rs 0 bill.
    if (!lines.some((l) => l.kind === 'unit' || l.kind === 'part')) fail('Add a scooter or a part to the sale. Free gifts and charges go with one.');
    checkPrices(lines);
    if (!isBooking) checkPartStock(lines);
    if (input.paymentMode === 'installment' && !input.plan) fail('Set up the installment plan.');
    if (input.paymentMode === 'installment' && !units.length) fail('Installment plans are for scooter sales.');
    const scooterLinesNew = lines.filter((l) => l.kind === 'unit');
    const firstModelLine = scooterLinesNew.find((l) => !l.unitId);

    const saleId = newId();
    const saleDate = input.date ? dayToIso(input.date) : now();

    // Trade-in.
    let tradeIn: TradeIn | undefined;
    let tradeInValue = 0;
    if (input.tradeIn) {
      const t = input.tradeIn;
      if (!d.modelById.has(t.modelId)) fail('Choose the model of the old scooter.');
      tradeInValue = round2(Number(t.agreedValue) || 0);
      if (tradeInValue <= 0) fail('Enter the agreed value of the old scooter.');
      checkUnitNumbers(t.motorNo, t.chassisNo);
      if (!t.color?.trim()) fail('Enter the colour of the old scooter.');
      const usedUnitId = newId();
      const tradeInId = newId();
      const usedUnit = stamp({
        id: usedUnitId,
        modelId: t.modelId,
        motorNo: normSerial(t.motorNo),
        chassisNo: normSerial(t.chassisNo),
        batterySerials: [],
        color: t.color.trim(),
        year: Number(t.year) || new Date().getFullYear(),
        condition: 'used' as UnitCondition,
        purchaseCost: tradeInValue,
        extraCost: 0,
        salePrice: round2(t.resalePrice ?? tradeInValue),
        tradeInId,
        branchId,
        status: 'in_stock' as const,
        stockInDate: dayOf(saleDate),
        notes: t.conditionNotes?.trim() ? `Trade-in: ${t.conditionNotes.trim()}` : 'Trade-in',
      }) as ScooterUnit;
      tradeIn = stamp({
        id: tradeInId,
        saleId,
        customerId,
        modelId: t.modelId,
        motorNo: usedUnit.motorNo,
        chassisNo: usedUnit.chassisNo,
        color: usedUnit.color,
        year: usedUnit.year,
        conditionNotes: t.conditionNotes?.trim() || undefined,
        agreedValue: tradeInValue,
        unitId: usedUnitId,
        date: saleDate,
      }) as TradeIn;
      changes.push({ table: 'units', row: usedUnit }, { table: 'trade_ins', row: tradeIn });
    }

    // Totals and plan.
    const base = saleTotals(lines, input.discount);
    if (base.base < 0) fail('Discount is more than the price.');
    let plan: InstallmentPlan | undefined;
    let schedule: Array<{ seq: number; dueDate: string; amount: number }> = [];
    const credit = round2(Math.min(Number(input.useCredit) || 0, customerCredit(d, customerId)));
    if (input.paymentMode === 'installment') {
      // The plan covers what is left after the trade-in and any customer credit used.
      const built = buildPlan(input.plan!, round2(base.base - tradeInValue - credit));
      plan = built.plan;
      schedule = built.schedule;
    }
    const totals = saleTotals(lines, input.discount, plan?.markupAmount || 0);

    // Money taken now.
    const splits = cleanSplits(input.payment.splits, d.accountById);
    const paidNow = sumSplits(splits);
    const dueAfterTradeIn = round2(totals.total - tradeInValue - credit);
    if (input.paymentMode === 'full' && Math.abs(paidNow - Math.max(0, dueAfterTradeIn)) > EPS) {
      fail(`Full payment: take exactly ${Math.max(0, dueAfterTradeIn)} (received ${paidNow}). Use partial payment if the customer pays less.`);
    }
    if (input.paymentMode === 'partial' && paidNow > dueAfterTradeIn + EPS) fail('Payment is more than the amount due. Use full payment.');
    if (input.paymentMode === 'installment' && Math.abs(paidNow - plan!.downPayment) > EPS) {
      fail(`Take the down payment of ${plan!.downPayment} now (received ${paidNow}).`);
    }
    if (isBooking && paidNow + tradeInValue + credit <= 0) fail('Take a booking advance (token).');
    if (isBooking && paidNow > dueAfterTradeIn + EPS) fail('Advance is more than the price.');
    if (input.date) notFuture(input.date);
    if (input.paymentMode === 'partial' && input.promisedDate && input.promisedDate < dayOf(saleDate)) fail('The promised date is before the sale date.');
    warnUnlessConfirmed(belowCostWarnings(lines, input.discount), input.confirmed);

    // One registration and number plate per registered scooter; its line remembers which.
    const registrations: Registration[] = [];
    if (registeredCount(scooters, input.registration)) {
      scooterLinesNew.forEach((line, i) => {
        if (scooters[i].register === false) return;
        const reg = stamp({
          saleId,
          customerId,
          unitId: line.unitId,
          registrationFee: round2(input.registration!.registrationFee),
          plateCharge: round2(input.registration!.plateCharge),
          status: 'pending' as RegistrationStatus,
        }) as Registration;
        line.registrationId = reg.id;
        registrations.push(reg);
        changes.push({ table: 'registrations', row: reg });
      });
    }

    const sale = stamp({
      id: saleId,
      number: numbers.sale(),
      date: saleDate,
      branchId,
      customerId,
      salespersonId: a.userId,
      salespersonName: a.userName,
      paymentMode: input.paymentMode,
      status: isBooking ? ('booked' as const) : ('open' as const),
      lines,
      subtotal: totals.subtotal,
      discount: totals.discount,
      chargesTotal: totals.chargesTotal,
      markupAmount: totals.markupAmount,
      total: totals.total,
      tradeInId: tradeIn?.id,
      tradeInValue,
      bookingModelId: isBooking ? firstModelLine?.modelId : undefined,
      bookingColor: isBooking ? firstModelLine?.color : undefined,
      deliveredAt: undefined,
      promisedDate: input.paymentMode === 'partial' ? input.promisedDate || undefined : undefined,
      plan,
      registrationId: registrations[0]?.id,
      notes: input.notes?.trim() || undefined,
    }) as Sale;
    changes.unshift({ table: 'sales', row: sale });

    if (schedule.length) for (const i of installmentRows(sale, schedule)) changes.push({ table: 'installments', row: i });

    // Receipts: trade-in, customer credit used, money now. The non-installment part of the sale is
    // paid first, so none of these touch the installments.
    const receipts: Payment[] = [];
    const nextReceipt = numberSeq('payments', 'R-');
    let open = totals.total - (plan ? schedule.reduce((t, s) => t + s.amount, 0) : 0);
    const alloc = (amount: number): PaymentAllocation[] => {
      const x = round2(Math.max(0, Math.min(amount, open)));
      open = round2(open - x);
      return x > 0 ? [{ saleId, amount: x }] : [];
    };
    if (tradeIn) {
      receipts.push(
        receipt({
          receiptNo: numbers.tradeIn(),
          date: saleDate,
          direction: 'in',
          partyType: 'customer',
          partyId: customerId,
          kind: 'trade_in',
          saleId,
          amount: tradeInValue,
          allocations: alloc(tradeInValue),
          note: `Old scooter ${tradeIn.chassisNo}`,
        })
      );
    }
    if (credit > 0) {
      receipts.push(
        receipt({
          receiptNo: numbers.credit(),
          date: saleDate,
          direction: 'in',
          partyType: 'customer',
          partyId: customerId,
          kind: 'credit_applied',
          saleId,
          amount: credit,
          allocations: alloc(credit),
          note: 'Customer credit used',
        })
      );
    }
    if (paidNow > 0) {
      const kind: PaymentKind = isBooking ? 'booking_token' : input.paymentMode === 'full' ? 'sale_payment' : 'down_payment';
      receipts.push(
        receipt({
          receiptNo: nextReceipt(),
          date: saleDate,
          direction: 'in',
          partyType: 'customer',
          partyId: customerId,
          kind,
          saleId,
          amount: paidNow,
          splits,
          allocations: alloc(paidNow),
          note: input.payment.note?.trim() || undefined,
        })
      );
    }
    for (const r of receipts) changes.push({ table: 'payments', row: r });

    const fullyPaid = !isBooking && round2(totals.total - tradeInValue - credit - paidNow) <= EPS;
    for (const unit of units) {
      changes.push({
        table: 'units',
        row: stamp({ ...unit, status: isBooking ? 'booked' : fullyPaid ? 'sold_paid' : 'sold_due', saleId }) as ScooterUnit,
      });
    }
    const what =
      scooterLinesNew.length > 1
        ? `${scooterLinesNew.length} scooters (${scooterLinesNew.map((l) => l.description).join(', ')})`
        : lines.map((l) => l.description).slice(0, 2).join(', ');
    changes.push(
      audit(
        'create',
        'sales',
        saleId,
        `${isBooking ? 'Booking' : 'Sale'} ${sale.number}: ${what}, total ${sale.total}`,
        undefined,
        { customer: d.customerById.get(customerId)?.name ?? 'Walk-in', total: sale.total, mode: sale.paymentMode }
      )
    );
    await ctx.commit(changes);
    return { sale, receipts };
  }

  /**
   * A booking becomes a sale when its scooters are handed over. Every scooter line needs a scooter:
   * the one booked, or one chosen now (`units`: line id -> scooter; `unitId` for the first line).
   */
  async function deliverBooking(
    saleId: string,
    input: {
      unitId?: string;
      units?: Record<string, string>;
      paymentMode: Exclude<PaymentMode, 'booking'>;
      plan?: PlanInput;
      promisedDate?: string;
      payment: { splits: PaymentSplit[]; note?: string };
      /** Fee and plate per scooter; `lineIds` picks the scooters (default: all of them). */
      registration?: { registrationFee: number; plateCharge: number; lineIds?: string[] };
      /** The user saw the warnings (selling below cost) and said save anyway. */
      confirmed?: boolean;
    }
  ): Promise<SaleResult> {
    need(can().sell, 'deliver bookings');
    const d = ctx.derived();
    const sale = d.saleById.get(saleId);
    if (!sale || sale.status !== 'booked') fail('This booking is not open.');
    const bookedLines = sale.lines.filter((l) => l.kind === 'unit');
    if (!bookedLines.length) fail('This booking has no scooter.');

    // The scooter handed over for each line.
    const chosen = new Map<string, ScooterUnit>();
    bookedLines.forEach((l, i) => {
      const id = input.units?.[l.id] || (i === 0 ? input.unitId : undefined) || l.unitId;
      if (!id) {
        fail(bookedLines.length > 1 ? `Choose the scooter for ${l.description} (scan its chassis number).` : 'Choose the scooter to deliver (scan its chassis number).');
      }
      const unit = d.unitById.get(id);
      if (!unit) fail('Scooter not found.');
      if ([...chosen.values()].some((u) => u.id === unit.id)) fail(`Scooter ${unit.chassisNo} is chosen twice.`);
      const heldHere = unit.status === 'booked' && unit.saleId === saleId;
      if (!heldHere && unit.status !== 'in_stock') fail(`Scooter ${unit.chassisNo} is not available.`);
      chosen.set(l.id, unit);
    });
    const handedIds = new Set([...chosen.values()].map((u) => u.id));

    const changes: Change[] = [];
    // A booked scooter that is not handed over (another one was chosen) goes back in stock.
    for (const l of bookedLines) {
      if (!l.unitId || handedIds.has(l.unitId)) continue;
      const old = d.unitById.get(l.unitId);
      if (old && old.saleId === saleId) changes.push({ table: 'units', row: stamp({ ...old, status: 'in_stock' as const, saleId: undefined }) as ScooterUnit });
    }

    // Registrations already on the booking follow their scooter. Old bookings kept one, on the sale only.
    const regs = ctx.data().registrations.filter((r) => !r.isDeleted && (r.saleId === saleId || r.id === sale.registrationId));
    const lineOfLegacyReg = sale.registrationId && !bookedLines.some((l) => l.registrationId) ? bookedLines[0].id : undefined;
    // New registrations, only when the booking had none.
    const regInput = input.registration && !regs.length ? input.registration : undefined;
    const regLineIds = regInput ? new Set(regInput.lineIds ?? bookedLines.map((l) => l.id)) : new Set<string>();
    const newRegCount = regInput && (regInput.registrationFee > 0 || regInput.plateCharge > 0) ? bookedLines.filter((l) => regLineIds.has(l.id)).length : 0;
    const newRegs: Registration[] = [];

    let lines = sale.lines.map((l) => {
      const unit = chosen.get(l.id);
      if (!unit) return l;
      let registrationId = l.registrationId;
      const regId = l.registrationId || (l.id === lineOfLegacyReg ? sale.registrationId : undefined);
      const reg = regId ? regs.find((r) => r.id === regId) : undefined;
      if (reg && reg.unitId !== unit.id) changes.push({ table: 'registrations', row: stamp({ ...reg, unitId: unit.id }) as Registration });
      if (newRegCount && regLineIds.has(l.id)) {
        const r = stamp({
          saleId,
          customerId: sale.customerId,
          unitId: unit.id,
          registrationFee: round2(regInput!.registrationFee),
          plateCharge: round2(regInput!.plateCharge),
          status: 'pending' as RegistrationStatus,
        }) as Registration;
        newRegs.push(r);
        changes.push({ table: 'registrations', row: r });
        registrationId = r.id;
      }
      return {
        ...l,
        unitId: unit.id,
        modelId: unit.modelId,
        description: `${modelLabel(unit.modelId)} - ${unit.color}${unit.condition === 'used' ? ' (used)' : ''}`,
        cost: d.unitCost.get(unit.id)?.total ?? unit.purchaseCost,
        // Bookings saved before warranty copies were kept get the model's terms now.
        warranty: l.warranty ?? cleanTerms(d.modelById.get(unit.modelId)?.warranty),
        color: undefined,
        ...(registrationId ? { registrationId } : {}),
      };
    });
    if (newRegCount) lines = [...lines, ...registrationLines(regInput, newRegCount)];
    checkPartStock(lines);

    const fin = d.saleFin.get(saleId)!;
    const overall = round2(sale.discount - sale.lines.reduce((t, l) => t + (l.kind === 'unit' || l.kind === 'part' ? l.discount || 0 : 0), 0));
    const base = saleTotals(lines, overall);
    let plan: InstallmentPlan | undefined;
    let schedule: Array<{ seq: number; dueDate: string; amount: number }> = [];
    if (input.paymentMode === 'installment') {
      if (!input.plan) fail('Set up the installment plan.');
      const built = buildPlan(input.plan, round2(base.base - fin.paid));
      plan = built.plan;
      schedule = built.schedule;
    }
    const totals = saleTotals(lines, overall, plan?.markupAmount || 0);
    const splits = cleanSplits(input.payment.splits, d.accountById);
    const paidNow = sumSplits(splits);
    const due = round2(totals.total - fin.paid);
    if (input.paymentMode === 'full' && Math.abs(paidNow - Math.max(0, due)) > EPS) fail(`Full payment: take exactly ${Math.max(0, due)} (received ${paidNow}).`);
    if (input.paymentMode === 'partial' && paidNow > due + EPS) fail('Payment is more than the amount due. Use full payment.');
    if (input.paymentMode === 'installment' && Math.abs(paidNow - plan!.downPayment) > EPS) fail(`Take the down payment of ${plan!.downPayment} now.`);
    warnUnlessConfirmed(belowCostWarnings(lines, overall), input.confirmed);

    const deliveredAt = now();
    const updated = stamp({
      ...sale,
      lines,
      paymentMode: input.paymentMode,
      status: 'open' as const,
      subtotal: totals.subtotal,
      discount: totals.discount,
      chargesTotal: totals.chargesTotal,
      markupAmount: totals.markupAmount,
      total: totals.total,
      plan,
      promisedDate: input.paymentMode === 'partial' ? input.promisedDate || undefined : undefined,
      deliveredAt,
      bookingModelId: sale.bookingModelId,
      registrationId: sale.registrationId || newRegs[0]?.id,
    }) as Sale;
    changes.unshift({ table: 'sales', row: updated });
    if (schedule.length) for (const i of installmentRows(updated, schedule)) changes.push({ table: 'installments', row: i });

    const receipts: Payment[] = [];
    if (paidNow > 0) {
      const nonInst = round2(totals.total - schedule.reduce((t, s) => t + s.amount, 0) - fin.paid);
      receipts.push(
        receipt({
          receiptNo: numbers.receipt(),
          date: deliveredAt,
          direction: 'in',
          partyType: 'customer',
          partyId: sale.customerId,
          kind: input.paymentMode === 'full' ? 'sale_payment' : 'down_payment',
          saleId,
          amount: paidNow,
          splits,
          allocations: [{ saleId, amount: round2(Math.max(0, Math.min(paidNow, nonInst))) }].filter((x) => x.amount > 0),
          note: input.payment.note?.trim() || 'Paid on delivery',
        })
      );
    }
    for (const r of receipts) changes.push({ table: 'payments', row: r });
    const fullyPaid = round2(due - paidNow) <= EPS;
    const handed = [...chosen.values()];
    for (const unit of handed) changes.push({ table: 'units', row: stamp({ ...unit, status: fullyPaid ? 'sold_paid' : 'sold_due', saleId }) as ScooterUnit });
    changes.push(audit('deliver', 'sales', saleId, `Delivered booking ${sale.number} (${handed.map((u) => u.chassisNo).join(', ')})`, sale, updated));
    await ctx.commit(changes);
    return { sale: updated, receipts };
  }

  async function cancelBooking(saleId: string, input: { forfeit: number; reason?: string; refund?: { splits: PaymentSplit[] }; confirmed?: boolean }) {
    need(can().cancelBooking, 'cancel bookings');
    const d = ctx.derived();
    const sale = d.saleById.get(saleId);
    if (!sale || sale.status !== 'booked') fail('This booking is not open.');
    const fin = d.saleFin.get(saleId)!;
    const forfeit = round2(Number(input.forfeit) || 0);
    if (forfeit < 0 || forfeit > fin.paid + EPS) fail(`The amount kept can be at most the advance (${fin.paid}).`);
    const splits = cleanSplits(input.refund?.splits, d.accountById);
    const refund = sumSplits(splits);
    if (refund > round2(fin.paid - forfeit) + EPS) fail(`Refund can be at most ${round2(fin.paid - forfeit)}.`);
    warnUnlessConfirmed(accountWarnings(d, outByAccount(splits)), input.confirmed);
    const a = ctx.actor();
    const changes: Change[] = [];
    const updated = stamp({ ...sale, status: 'cancelled' as const, cancelInfo: { date: now(), reason: input.reason?.trim(), forfeit, userId: a.userId, userName: a.userName } }) as Sale;
    changes.push({ table: 'sales', row: updated });
    // Every scooter held for the booking goes back in stock.
    for (const l of sale.lines) {
      const unit = l.kind === 'unit' && l.unitId ? d.unitById.get(l.unitId) : undefined;
      if (unit && unit.status === 'booked' && unit.saleId === saleId) {
        changes.push({ table: 'units', row: stamp({ ...unit, status: 'in_stock' as const, saleId: undefined }) as ScooterUnit });
      }
    }
    if (refund > 0) {
      changes.push({
        table: 'payments',
        row: receipt({
          receiptNo: numbers.voucher(),
          direction: 'out',
          partyType: 'customer',
          partyId: sale.customerId,
          kind: 'refund',
          saleId,
          amount: refund,
          splits,
          note: `Booking ${sale.number} cancelled`,
        }),
      });
    }
    changes.push(audit('cancel', 'sales', saleId, `Cancelled booking ${sale.number}${input.reason ? `: ${input.reason}` : ''} (kept ${forfeit}, refunded ${refund})`, sale));
    await ctx.commit(changes);
  }

  /** Sale return: scooter back in stock; what was paid is refunded or kept as credit, minus a deduction. */
  async function returnSale(saleId: string, input: { deduction: number; reason?: string; refund?: { splits: PaymentSplit[] }; confirmed?: boolean }) {
    need(can().returnSale, 'take sale returns');
    const d = ctx.derived();
    const sale = d.saleById.get(saleId);
    if (!sale || (sale.status !== 'open' && sale.status !== 'paid')) fail('Only a delivered sale can be returned.');
    const fin = d.saleFin.get(saleId)!;
    const deduction = round2(Number(input.deduction) || 0);
    if (deduction < 0 || deduction > fin.paid + EPS) fail(`Deduction can be at most what was paid (${fin.paid}).`);
    const splits = cleanSplits(input.refund?.splits, d.accountById);
    const refund = sumSplits(splits);
    // What the customer has to their name after the return: paid - deduction, less anything else they owe.
    const balanceAfter = round2(
      (d.customerBalance.get(sale.customerId) || 0) - sale.total - (fin.lateFees || 0) + deduction + (d.bookingAdvance.get(sale.customerId) || 0)
    );
    const creditAfter = balanceAfter < 0 ? -balanceAfter : 0;
    if (refund > creditAfter + EPS) fail(`Refund can be at most ${round2(creditAfter)} (what the customer has paid minus deduction and other dues).`);
    warnUnlessConfirmed(accountWarnings(d, outByAccount(splits)), input.confirmed);
    const a = ctx.actor();
    const changes: Change[] = [];
    const updated = stamp({ ...sale, status: 'returned' as const, returnInfo: { date: now(), reason: input.reason?.trim(), deduction, userId: a.userId, userName: a.userName } }) as Sale;
    changes.push({ table: 'sales', row: updated });
    for (const l of sale.lines) {
      if (l.kind !== 'unit' || !l.unitId) continue;
      const u = d.unitById.get(l.unitId);
      if (u && u.saleId === saleId) changes.push({ table: 'units', row: stamp({ ...u, status: 'in_stock' as const, saleId: undefined }) as ScooterUnit });
    }
    // Late fees on a returned sale are dropped with it.
    for (const i of d.installmentsBySale.get(saleId) || []) {
      if (i.lateFee) changes.push({ table: 'installments', row: stamp({ ...i, lateFee: 0 }) as Installment });
    }
    if (refund > 0) {
      changes.push({
        table: 'payments',
        row: receipt({
          receiptNo: numbers.voucher(),
          direction: 'out',
          partyType: 'customer',
          partyId: sale.customerId,
          kind: 'refund',
          saleId,
          amount: refund,
          splits,
          note: `Sale ${sale.number} returned`,
        }),
      });
    }
    changes.push(audit('return', 'sales', saleId, `Sale ${sale.number} returned (deduction ${deduction}, refunded ${refund})${input.reason ? `: ${input.reason}` : ''}`, sale));
    await ctx.commit(changes);
  }

  /** Receipt from a customer: for one sale, or applied to their open sales oldest first. */
  async function receiveCustomerPayment(input: { customerId: string; saleId?: string; splits: PaymentSplit[]; note?: string; date?: string; confirmed?: boolean }): Promise<Payment> {
    need(can().receivePayments, 'receive payments');
    const d = ctx.derived();
    if (!d.customerById.has(input.customerId)) fail('Customer not found.');
    const splits = cleanSplits(input.splits, d.accountById);
    const amount = sumSplits(splits);
    if (amount <= 0) fail('Enter the amount received.');
    const sale = input.saleId ? d.saleById.get(input.saleId) : undefined;
    if (input.saleId && !sale) fail('Sale not found.');
    if (sale && (sale.status === 'returned' || sale.status === 'cancelled')) fail('This sale is closed.');
    notFuture(input.date);
    // More than everything still to pay is usually a typing slip (an extra zero).
    warnUnlessConfirmed(customerReceiptWarnings(d, { customerId: input.customerId, saleId: input.saleId, amount }), input.confirmed);
    const { allocations } = allocateReceipt({ amount, customerId: input.customerId, saleId: input.saleId, derived: d });
    const kind: PaymentKind = sale
      ? sale.status === 'booked'
        ? 'booking_token'
        : sale.plan
          ? 'installment'
          : 'sale_payment'
      : 'customer_payment';
    const p = receipt({
      receiptNo: numbers.receipt(),
      date: input.date ? dayToIso(input.date) : now(),
      direction: 'in',
      partyType: 'customer',
      partyId: input.customerId,
      kind,
      saleId: input.saleId,
      amount,
      splits,
      allocations,
      note: input.note?.trim() || undefined,
    });
    const changes: Change[] = [{ table: 'payments', row: p }];
    // Scooters whose sale is now fully paid.
    const paidBySale = new Map<string, number>();
    for (const al of allocations) paidBySale.set(al.saleId, (paidBySale.get(al.saleId) || 0) + al.amount);
    for (const [sid, paid] of paidBySale) {
      const fin = d.saleFin.get(sid);
      const s = d.saleById.get(sid);
      if (!fin || !s || s.status === 'booked') continue;
      if (fin.balance - paid <= EPS) {
        for (const l of s.lines) {
          const u = l.unitId ? d.unitById.get(l.unitId) : undefined;
          if (u && u.saleId === sid && u.status === 'sold_due') changes.push({ table: 'units', row: stamp({ ...u, status: 'sold_paid' as const }) as ScooterUnit });
        }
      }
    }
    changes.push(audit('create', 'payments', p.id, `Receipt ${p.receiptNo}: ${amount} from ${d.customerById.get(input.customerId)?.name}`));
    await ctx.commit(changes);
    return p;
  }

  async function refundCustomer(input: { customerId: string; splits: PaymentSplit[]; note?: string; confirmed?: boolean }): Promise<Payment> {
    need(can().refund, 'refund customers');
    const d = ctx.derived();
    const splits = cleanSplits(input.splits, d.accountById);
    const amount = sumSplits(splits);
    if (amount <= 0) fail('Enter the refund amount.');
    const credit = customerCredit(d, input.customerId);
    if (amount > credit + EPS) fail(`The customer has only ${credit} credit.`);
    warnUnlessConfirmed(accountWarnings(d, outByAccount(splits)), input.confirmed);
    const p = receipt({
      receiptNo: numbers.voucher(),
      direction: 'out',
      partyType: 'customer',
      partyId: input.customerId,
      kind: 'refund',
      amount,
      splits,
      note: input.note?.trim() || 'Credit refunded',
    });
    await ctx.commit([{ table: 'payments', row: p }, audit('create', 'payments', p.id, `Refund ${p.receiptNo}: ${amount}`)]);
    return p;
  }

  async function paySupplier(input: {
    supplierId: string;
    splits: PaymentSplit[];
    purchaseInvoiceId?: string;
    note?: string;
    date?: string;
    /** The user saw the warnings (more than the bill, account below zero) and said save anyway. */
    confirmed?: boolean;
  }): Promise<Payment> {
    need(can().purchase, 'pay suppliers');
    const d = ctx.derived();
    if (!d.supplierById.has(input.supplierId)) fail('Supplier not found.');
    const splits = cleanSplits(input.splits, d.accountById);
    const amount = sumSplits(splits);
    if (amount <= 0) fail('Enter the amount paid.');
    notFuture(input.date);
    if (input.purchaseInvoiceId) {
      const inv = d.purchaseById.get(input.purchaseInvoiceId);
      if (!inv || inv.supplierId !== input.supplierId) fail('That bill is not from this supplier.');
      if (inv.status !== 'posted') fail(`Bill ${inv.number} is cancelled.`);
    }
    // A payment far above the bill (Rs 27,500,000 against Rs 825,000) is asked about, never saved silently.
    warnUnlessConfirmed(supplierPaymentWarnings(d, { supplierId: input.supplierId, amount, purchaseInvoiceId: input.purchaseInvoiceId, splits }), input.confirmed);
    const p = receipt({
      receiptNo: numbers.voucher(),
      date: input.date ? dayToIso(input.date) : now(),
      direction: 'out',
      partyType: 'supplier',
      partyId: input.supplierId,
      kind: 'supplier_payment',
      purchaseInvoiceId: input.purchaseInvoiceId,
      amount,
      splits,
      note: input.note?.trim() || undefined,
    });
    await ctx.commit([{ table: 'payments', row: p }, audit('create', 'payments', p.id, `Paid ${amount} to ${d.supplierById.get(input.supplierId)?.name} (${p.receiptNo})`)]);
    return p;
  }

  async function receiveSupplierRefund(input: { supplierId: string; splits: PaymentSplit[]; note?: string; confirmed?: boolean }): Promise<Payment> {
    need(can().purchase, 'record supplier refunds');
    const d = ctx.derived();
    if (!d.supplierById.has(input.supplierId)) fail('Supplier not found.');
    const splits = cleanSplits(input.splits, d.accountById);
    const amount = sumSplits(splits);
    if (amount <= 0) fail('Enter the amount received.');
    warnUnlessConfirmed(supplierRefundWarnings(d, { supplierId: input.supplierId, amount }), input.confirmed);
    const p = receipt({
      receiptNo: numbers.receipt(),
      direction: 'in',
      partyType: 'supplier',
      partyId: input.supplierId,
      kind: 'supplier_refund',
      amount,
      splits,
      note: input.note?.trim() || 'Refund from supplier',
    });
    await ctx.commit([{ table: 'payments', row: p }, audit('create', 'payments', p.id, `Refund ${amount} from ${d.supplierById.get(input.supplierId)?.name}`)]);
    return p;
  }

  /** Undoes a receipt with a reversal entry. The original is never changed. */
  async function reversePayment(paymentId: string, reason: string, opts: { confirmed?: boolean } = {}): Promise<Payment> {
    need(can().reversePayment, 'reverse receipts');
    const d = ctx.derived();
    const p = d.paymentById.get(paymentId);
    if (!p) fail('Receipt not found.');
    if (p.reversalOfId) fail('A reversal cannot be reversed. Enter the receipt again instead.');
    if (d.reversedIds.has(p.id)) fail('This receipt is already reversed.');
    if (p.kind === 'trade_in') fail('A trade-in is undone by returning the sale.');
    if (!reason.trim()) fail('Give a reason for the reversal.');
    // Undoing money that came in takes it back out of the account it went into.
    if (p.direction === 'in') warnUnlessConfirmed(accountWarnings(d, outByAccount(p.splits)), opts.confirmed);
    const a = ctx.actor();
    const rev = stamp({
      ...p,
      id: newId(),
      createdAt: undefined,
      receiptNo: numbers.reversal(),
      date: now(),
      userId: a.userId,
      userName: a.userName,
      branchId: ctx.branchId(),
      reversalOfId: p.id,
      reversalReason: reason.trim(),
      note: `Reversal of ${p.receiptNo}`,
    }) as Payment;
    const changes: Change[] = [{ table: 'payments', row: rev }];
    // Scooters whose sale owes money again.
    for (const al of p.allocations || []) {
      const s = d.saleById.get(al.saleId);
      if (!s || s.status === 'booked') continue;
      for (const l of s.lines) {
        const u = l.unitId ? d.unitById.get(l.unitId) : undefined;
        if (u && u.saleId === s.id && u.status === 'sold_paid') changes.push({ table: 'units', row: stamp({ ...u, status: 'sold_due' as const }) as ScooterUnit });
      }
    }
    changes.push(audit('reverse', 'payments', p.id, `Reversed ${p.receiptNo} (${p.amount}): ${reason.trim()}`, p));
    await ctx.commit(changes);
    return rev;
  }

  // ------------------------------------------------------------------
  // Expenses
  // ------------------------------------------------------------------

  async function saveExpense(input: Partial<Expense>, opts: { confirmed?: boolean } = {}): Promise<Expense> {
    const existing = input.id ? ctx.data().expenses.find((e) => e.id === input.id && !e.isDeleted) : undefined;
    if (existing) need(can().editExpense, 'edit expenses');
    else need(can().addExpense, 'add expenses');
    const amount = round2(Number(input.amount ?? existing?.amount) || 0);
    if (amount <= 0) fail('Enter the amount.');
    const category = (input.category ?? existing?.category ?? '').trim();
    if (!category) fail('Choose a category.');
    const accountId = input.accountId ?? existing?.accountId;
    if (!accountId || !ctx.derived().accountById.has(accountId)) fail('Choose where the money was paid from.');
    if (input.unitId && !ctx.derived().unitById.has(input.unitId)) fail('Scooter not found.');
    notFuture(input.date);
    // Asked about: an amount with an extra zero, or one the account does not have. Editing an
    // expense gives its old amount back to its account first; an edit that takes no more money
    // out is not asked about again.
    const warnings: string[] = [];
    if (amount > EXPENSE_CHECK) warnings.push(`An expense of ${rs(amount)} is very large. Check for an extra zero.`);
    if (!existing || existing.accountId !== accountId || amount > existing.amount + EPS) {
      const back = existing ? new Map([[existing.accountId, existing.amount]]) : undefined;
      warnings.push(...accountWarnings(ctx.derived(), new Map([[accountId, amount]]), back));
    }
    warnUnlessConfirmed(warnings, opts.confirmed);
    const a = ctx.actor();
    const row = stamp({
      ...(existing || {}),
      ...input,
      number: existing?.number || numbers.expense(),
      date: input.date || existing?.date || todayStr(),
      category,
      amount,
      accountId,
      method: input.method || existing?.method || 'cash',
      unitId: input.unitId || undefined,
      note: input.note?.trim() || undefined,
      branchId: input.branchId || existing?.branchId || ctx.branchId(),
      userId: existing?.userId || a.userId,
      userName: existing?.userName || a.userName,
      createdAt: existing?.createdAt,
    }) as Expense;
    await ctx.commit([
      { table: 'expenses', row },
      audit(existing ? 'update' : 'create', 'expenses', row.id, `${existing ? 'Edited' : 'Added'} expense ${row.number}: ${category} ${amount}`, existing, row),
    ]);
    return row;
  }

  async function deleteExpense(id: string) {
    need(can().editExpense, 'delete expenses');
    const e = ctx.data().expenses.find((x) => x.id === id && !x.isDeleted);
    if (!e) fail('Expense not found.');
    await ctx.commit([
      { table: 'expenses', row: stamp({ ...e, isDeleted: true }) as Expense },
      audit('delete', 'expenses', id, `Deleted expense ${e.number}: ${e.category} ${e.amount}`, e),
    ]);
  }

  async function saveRecurringExpense(input: Partial<RecurringExpense>): Promise<RecurringExpense> {
    need(can().editExpense, 'set up recurring expenses');
    const existing = input.id ? ctx.data().recurring_expenses.find((r) => r.id === input.id) : undefined;
    const category = (input.category ?? existing?.category ?? '').trim();
    if (!category) fail('Choose a category.');
    const day = Math.min(28, Math.max(1, Math.floor(Number(input.dayOfMonth ?? existing?.dayOfMonth ?? 1))));
    const row = stamp({
      ...(existing || {}),
      ...input,
      category,
      amount: round2(Number(input.amount ?? existing?.amount) || 0),
      dayOfMonth: day,
      isActive: input.isActive ?? existing?.isActive ?? true,
      createdAt: existing?.createdAt,
    }) as RecurringExpense;
    await ctx.commit([{ table: 'recurring_expenses', row }, audit(existing ? 'update' : 'create', 'recurring_expenses', row.id, `Recurring expense ${category}`)]);
    return row;
  }

  async function deleteRecurringExpense(id: string) {
    need(can().editExpense, 'remove recurring expenses');
    const r = ctx.data().recurring_expenses.find((x) => x.id === id);
    if (!r) fail('Not found.');
    await ctx.commit([{ table: 'recurring_expenses', row: stamp({ ...r, isDeleted: true }) as RecurringExpense }, audit('delete', 'recurring_expenses', id, `Removed recurring ${r.category}`)]);
  }

  /** Posts this month's entry of a recurring expense (the reminder is only a reminder until then). */
  async function postRecurringExpense(id: string, input: { amount: number; accountId: string; date?: string; confirmed?: boolean }) {
    const r = ctx.data().recurring_expenses.find((x) => x.id === id && !x.isDeleted);
    if (!r) fail('Not found.');
    const month = (input.date || todayStr()).slice(0, 7);
    const expense = await saveExpense({
      category: r.category,
      amount: input.amount,
      accountId: input.accountId,
      date: input.date || todayStr(),
      note: r.note || `${r.category} for ${month}`,
      branchId: r.branchId,
    }, { confirmed: input.confirmed });
    await ctx.commit([{ table: 'recurring_expenses', row: stamp({ ...r, lastPostedMonth: month }) as RecurringExpense }]);
    return expense;
  }

  // ------------------------------------------------------------------
  // Registration and number plate
  // ------------------------------------------------------------------

  async function updateRegistration(id: string, patch: Partial<Registration>) {
    const r = ctx.data().registrations.find((x) => x.id === id && !x.isDeleted);
    if (!r) fail('Registration not found.');
    const next: Registration = { ...r, ...patch };
    next.registrationNo = next.registrationNo?.trim() || undefined;
    next.plateNo = next.plateNo?.trim().toUpperCase() || undefined;
    const today = todayStr();
    if (patch.status && patch.status !== r.status) {
      if (patch.status === 'applied' && !next.appliedDate) next.appliedDate = today;
      if (patch.status === 'received' && !next.receivedDate) next.receivedDate = today;
      if (patch.status === 'handed' && !next.handedDate) next.handedDate = today;
    }
    // Received or handed over needs the scooter, the registration number and the plate; handed
    // over also needs the scooter itself delivered. A move back (to Pending) is always allowed.
    const problems = registrationErrors(next, ctx.derived(), ctx.data().registrations);
    if (problems.length) fail(problems.join('\n'));
    const row = stamp(next) as Registration;
    await ctx.commit([{ table: 'registrations', row }, audit('update', 'registrations', id, `Registration ${r.status} -> ${row.status}`, r, row)]);
    return row;
  }

  // ------------------------------------------------------------------
  // Warranty claims
  // ------------------------------------------------------------------

  async function createWarrantyClaim(input: {
    /** A scooter claim (a part of it, or the whole scooter). */
    unitId?: string;
    /** A spare-part claim: the part and the sale it was sold on. */
    partId?: string;
    saleId?: string;
    qty?: number;
    part: string;
    issue: string;
    date?: string;
    odometerKm?: number;
    /** Leave out to follow the warranty check; pass true to accept an expired claim as goodwill. */
    accepted?: boolean;
    notes?: string;
  }): Promise<WarrantyClaim> {
    need(can().warrantyClaims, 'register warranty claims');
    const isPart = !!input.partId;
    const date = input.date || todayStr();
    if (date > todayStr()) fail('The date cannot be in the future.');
    const issue = input.issue.trim();
    if (!issue) fail('Describe the problem.');
    const km = input.odometerKm !== undefined && Number.isFinite(input.odometerKm) && input.odometerKm >= 0 ? input.odometerKm : undefined;
    const claims = live(ctx.data().warranty_claims);
    let part = input.part.trim();
    let unit: ScooterUnit | undefined;
    let sale: Sale | undefined;
    let qty: number | undefined;
    let cov: ReturnType<typeof claimCoverage>;
    if (isPart) {
      const p = ctx.derived().partById.get(input.partId!);
      if (!p) fail('Spare part not found.');
      sale = input.saleId ? ctx.derived().saleById.get(input.saleId) : undefined;
      if (!sale || (sale.status !== 'open' && sale.status !== 'paid')) fail('Choose the completed sale this part was sold on.');
      const line = sale.lines.find((l) => (l.kind === 'part' || l.kind === 'free') && l.partId === p.id);
      if (!line) fail(`${p.name} is not on sale ${sale.number}.`);
      qty = Math.max(1, Math.min(Math.floor(Number(input.qty) || 1), line.qty));
      part = p.name;
      if (claims.some((c) => c.partId === p.id && c.saleId === sale!.id && c.status !== 'closed')) fail(`There is already an open claim for ${p.name} on sale ${sale.number}.`);
      cov = partCoverage(ctx.derived(), p.id, sale.id, date);
    } else {
      unit = live(ctx.data().units).find((u) => u.id === input.unitId);
      if (!unit) fail('Scooter not found.');
      sale = deliveredSaleOf(unit, ctx.derived());
      if (!sale) fail('Only a scooter that was delivered to a customer can have a warranty claim.');
      if (!part) fail('Choose the part that failed.');
      const u = unit;
      if (claims.some((c) => c.unitId === u.id && c.status !== 'closed' && c.part.trim().toLowerCase() === part.toLowerCase())) {
        fail(`There is already an open claim for the ${part} of this scooter.`);
      }
      cov = claimCoverage(ctx.derived(), unit, part, date, km);
    }
    const a = ctx.actor();
    const row = stamp({
      number: numbers.warrantyClaim(),
      date,
      branchId: ctx.branchId(),
      userId: a.userId,
      userName: a.userName,
      kind: isPart ? ('part' as const) : ('unit' as const),
      unitId: unit?.id,
      partId: isPart ? input.partId : undefined,
      qty,
      saleId: sale.id,
      customerId: sale.customerId,
      part,
      issue,
      odometerKm: km,
      inWarranty: cov.inWarranty,
      coverageNote: cov.note,
      accepted: input.accepted ?? cov.inWarranty,
      status: 'received' as WarrantyClaimStatus,
      notes: input.notes?.trim() || undefined,
    }) as WarrantyClaim;
    await ctx.commit([
      { table: 'warranty_claims', row },
      audit('create', 'warranty_claims', row.id, `Warranty claim ${row.number}: ${part} ${unit ? `of ${unit.chassisNo}` : `x${qty} (sale ${sale.number})`} (${cov.inWarranty ? 'in warranty' : 'out of warranty'})`, undefined, row),
    ]);
    return row;
  }

  async function updateWarrantyClaim(id: string, patch: Partial<WarrantyClaim>): Promise<WarrantyClaim> {
    need(can().warrantyClaims, 'update warranty claims');
    const c = ctx.data().warranty_claims.find((x) => x.id === id && !x.isDeleted);
    if (!c) fail('Warranty claim not found.');
    const next: WarrantyClaim = { ...c, ...patch };
    next.issue = (next.issue || '').trim();
    if (!next.issue) fail('Describe the problem.');
    const today = todayStr();
    const moved = patch.status !== undefined && patch.status !== c.status;
    if (moved) {
      if (next.status === 'with_supplier' && !next.sentToSupplierDate) next.sentToSupplierDate = today;
      if (next.status === 'resolved') {
        if (!next.accepted) fail('This claim is not accepted. Mark it as rejected instead, or accept it as goodwill first.');
        if (!next.resolution) fail('Say how it was resolved (repaired or replaced).');
        if (!next.resolvedDate) next.resolvedDate = today;
      }
      if (next.status === 'rejected') {
        if (!(next.resolutionNotes || '').trim()) fail('Write the reason for rejecting this claim.');
        next.resolution = undefined;
        if (!next.resolvedDate) next.resolvedDate = today;
      }
      if (next.status === 'closed' && !next.closedDate) next.closedDate = today;
      if (next.status !== 'closed') next.closedDate = undefined;
    }
    if (next.sentToSupplierDate && next.sentToSupplierDate < next.date) fail('The supplier date cannot be before the claim date.');
    if (next.status === 'resolved' && next.resolution === 'replaced' && next.unitId && !next.newSerial?.trim() && /battery|controller|charger/i.test(next.part)) {
      fail('Enter the serial number of the replacement part.');
    }
    const row = stamp(next) as WarrantyClaim;
    const changes: Change[] = [{ table: 'warranty_claims', row }];
    // A replaced battery, controller or charger gets its new serial on the scooter, so unit history stays true.
    const newSerial = row.newSerial?.trim();
    if (moved && row.status === 'resolved' && row.resolution === 'replaced' && newSerial && row.unitId) {
      const unit = live(ctx.data().units).find((u) => u.id === row.unitId);
      if (unit) {
        const part = row.part.toLowerCase();
        let nu: ScooterUnit | undefined;
        if (part.includes('battery')) {
          const old = row.oldSerial?.trim();
          const serials = [...unit.batterySerials];
          const at = old ? serials.findIndex((x) => normSerial(x) === normSerial(old)) : -1;
          if (at >= 0) serials[at] = newSerial;
          else serials.push(newSerial);
          nu = { ...unit, batterySerials: serials };
        } else if (part.includes('controller')) nu = { ...unit, controllerSerial: newSerial };
        else if (part.includes('charger')) nu = { ...unit, chargerSerial: newSerial };
        if (nu) changes.push({ table: 'units', row: stamp(nu) as ScooterUnit });
      }
    }
    changes.push(audit('update', 'warranty_claims', id, moved ? `Warranty claim ${c.number}: ${c.status} -> ${row.status}` : `Edited warranty claim ${c.number}`, c, row));
    await ctx.commit(changes);
    return row;
  }

  async function deleteWarrantyClaim(id: string) {
    need(can().deleteMasterData, 'delete warranty claims');
    const c = ctx.data().warranty_claims.find((x) => x.id === id && !x.isDeleted);
    if (!c) fail('Warranty claim not found.');
    await ctx.commit([
      { table: 'warranty_claims', row: stamp({ ...c, isDeleted: true }) as WarrantyClaim },
      audit('delete', 'warranty_claims', id, `Deleted warranty claim ${c.number}`, c),
    ]);
  }

  // ------------------------------------------------------------------
  // Messages (WhatsApp / SMS placeholder)
  // ------------------------------------------------------------------

  async function logMessage(input: Omit<MessageLog, 'id' | 'createdAt' | 'updatedAt' | 'userName'>) {
    const row = stamp({ ...input, userName: ctx.actor().userName }) as MessageLog;
    await ctx.commit([{ table: 'messages', row }]);
    return row;
  }

  // ------------------------------------------------------------------
  // Excel import (go-live data)
  // ------------------------------------------------------------------

  /** Import rows are checked with the same rules as the forms; the screen shows them per row first. */
  const refuseImport = (problems: string[]) => {
    if (problems.length) fail(problems.slice(0, 6).join('\n') + (problems.length > 6 ? `\n... and ${problems.length - 6} more` : ''));
  };

  async function importCustomers(rows: Array<Pick<Customer, 'name' | 'phone' | 'cnic' | 'address' | 'fatherName' | 'openingBalance'>>) {
    need(can().importData, 'import data');
    refuseImport(rows.flatMap((r, i) => {
      const e = phoneError(r.phone);
      return e ? [`Row ${i + 1} (${r.name}): ${e}`] : [];
    }));
    const changes: Change[] = rows.map((r) => ({
      table: 'customers' as const,
      row: stamp({ ...r, name: r.name.trim(), phone: (r.phone || '').trim(), openingBalance: round2(r.openingBalance || 0), branchId: ctx.branchId(), isActive: true }) as Customer,
    }));
    changes.push(audit('import', 'customers', '-', `Imported ${rows.length} customers`));
    await ctx.commit(changes);
    return rows.length;
  }

  async function importSuppliers(rows: Array<Pick<Supplier, 'name' | 'phone' | 'company' | 'address' | 'ntn' | 'openingBalance'>>) {
    need(can().importData, 'import data');
    const changes: Change[] = rows.map((r) => ({
      table: 'suppliers' as const,
      row: stamp({ ...r, name: r.name.trim(), phone: (r.phone || '').trim(), openingBalance: round2(r.openingBalance || 0), isActive: true }) as Supplier,
    }));
    changes.push(audit('import', 'suppliers', '-', `Imported ${rows.length} suppliers`));
    await ctx.commit(changes);
    return rows.length;
  }

  async function importModels(rows: Array<Partial<ScooterModel>>) {
    need(can().importData, 'import data');
    refuseImport(rows.flatMap((r, i) => checkModel({ batteriesPerScooter: 1, ...r }).errors.map((e) => `Row ${i + 1}: ${e}`)));
    const changes: Change[] = rows.map((r) => ({
      table: 'models' as const,
      row: stamp({ batteriesPerScooter: 1, warranty: [], colors: [], salePrice: 0, category: 'Scooter', ...r, isActive: true }) as ScooterModel,
    }));
    changes.push(audit('import', 'models', '-', `Imported ${rows.length} models`));
    await ctx.commit(changes);
    return rows.length;
  }

  /** Scooters already in the showroom at go-live (no purchase invoice). */
  async function importOpeningUnits(
    rows: Array<{ modelId: string; motorNo: string; chassisNo: string; batterySerials: string[]; color: string; year: number; cost: number; salePrice?: number; condition?: UnitCondition; supplierId?: string; keyNo?: string }>
  ) {
    need(can().importData, 'import data');
    const d = ctx.derived();
    refuseImport(rows.flatMap((r, i) => {
      const price = r.salePrice ?? d.modelById.get(r.modelId)?.salePrice ?? 0;
      return checkUnitPrice({ chassisNo: normSerial(r.chassisNo), salePrice: price }, r.cost).errors.map((e) => `Row ${i + 1}: ${e}`);
    }));
    const changes: Change[] = rows.map((r) => {
      const model = d.modelById.get(r.modelId);
      return {
        table: 'units' as const,
        row: stamp({
          modelId: r.modelId,
          motorNo: normSerial(r.motorNo),
          chassisNo: normSerial(r.chassisNo),
          batterySerials: r.batterySerials.map(normSerial).filter(Boolean),
          keyNo: r.keyNo?.trim() || undefined,
          color: r.color.trim(),
          year: r.year,
          condition: r.condition || 'new',
          purchaseCost: round2(r.cost),
          extraCost: 0,
          salePrice: round2(r.salePrice ?? model?.salePrice ?? 0),
          supplierId: r.supplierId,
          branchId: ctx.branchId(),
          status: 'in_stock' as const,
          stockInDate: todayStr(),
          notes: 'Opening stock',
        }) as ScooterUnit,
      };
    });
    changes.push(audit('import', 'units', '-', `Imported ${rows.length} scooters (opening stock)`));
    await ctx.commit(changes);
    return rows.length;
  }

  async function importParts(rows: Array<Pick<Part, 'name' | 'sku' | 'barcode' | 'category' | 'unitCost' | 'salePrice' | 'minQty' | 'openingQty'>>) {
    need(can().importData, 'import data');
    refuseImport(rows.flatMap((r, i) => checkPart(r).errors.map((e) => `Row ${i + 1}: ${e}`)));
    const changes: Change[] = rows.map((r) => ({
      table: 'parts' as const,
      row: stamp({ ...r, sku: r.sku.trim().toUpperCase(), isActive: true }) as Part,
    }));
    changes.push(audit('import', 'parts', '-', `Imported ${rows.length} parts`));
    await ctx.commit(changes);
    return rows.length;
  }

  return {
    findUnitByNumber,
    saveModel,
    deleteModel,
    updateUnit,
    savePart,
    deletePart,
    adjustPartStock,
    saveCustomer,
    deleteCustomer,
    saveSupplier,
    deleteSupplier,
    saveBranch,
    saveAccount,
    updateSettings,
    addExpenseCategory,
    validatePurchase,
    createPurchase,
    cancelPurchase,
    createPurchaseReturn,
    buildSaleLines,
    saleTotals,
    createSale,
    deliverBooking,
    cancelBooking,
    returnSale,
    receiveCustomerPayment,
    refundCustomer,
    paySupplier,
    receiveSupplierRefund,
    reversePayment,
    saveExpense,
    deleteExpense,
    saveRecurringExpense,
    deleteRecurringExpense,
    postRecurringExpense,
    updateRegistration,
    createWarrantyClaim,
    updateWarrantyClaim,
    deleteWarrantyClaim,
    logMessage,
    importCustomers,
    importSuppliers,
    importModels,
    importOpeningUnits,
    importParts,
  };
}

export type ShowroomActions = ReturnType<typeof createActions>;
export type NewSaleInput = Parameters<ShowroomActions['createSale']>[0];
export type NewPurchaseInput = Parameters<ShowroomActions['createPurchase']>[0];
export type DeliverBookingInput = Parameters<ShowroomActions['deliverBooking']>[1];
export type SaleResult = Awaited<ReturnType<ShowroomActions['createSale']>>;
