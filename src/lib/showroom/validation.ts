/**
 * Checks that stop clearly wrong values before they are saved. The forms, the Excel import, the
 * actions and the "Check data" page all use these same rules, so every place agrees.
 *
 * Two kinds of problem:
 * - errors: the value cannot be right (a 15 W motor, a 1567 V battery, a Rs 0 price). Saving is refused.
 * - warnings: the value is unusual but can be right (selling below cost, paying more than the
 *   bill, an account going below zero). Saving needs a second "Save anyway" from the user.
 */
import type {
  Customer,
  Part,
  PaymentSplit,
  Registration,
  ScooterModel,
  ScooterUnit,
  ShowroomData,
} from '@/types/showroom';
import { customerPosition, isDelivered, type Derived } from './derive';
import { fmtDate, num, round2, rs, todayStr } from './format';

const EPS = 0.5;

export interface CheckResult {
  errors: string[];
  warnings: string[];
  /** The field each error is about, same order as `errors` (for showing it next to a column or box). */
  errorFields: string[];
}

const result = (): CheckResult => ({ errors: [], warnings: [], errorFields: [] });
const fieldError = (r: CheckResult, field: string, message: string) => {
  r.errors.push(message);
  r.errorFields.push(field);
};

/**
 * Thrown by an action when it found warnings and the user has not said "Save anyway" yet. The
 * screen shows the warnings and, if the user agrees, calls the action again with `confirmed`.
 */
export class WarningError extends Error {
  readonly warnings: string[];
  constructor(warnings: string[]) {
    super(warnings.join('\n'));
    this.name = 'WarningError';
    this.warnings = warnings;
  }
}

export const isWarningError = (e: unknown): e is WarningError =>
  e instanceof WarningError || (!!e && typeof e === 'object' && (e as { name?: string }).name === 'WarningError' && Array.isArray((e as WarningError).warnings));

/** Throws the warnings unless the user already confirmed them. */
export function warnUnlessConfirmed(warnings: string[], confirmed: boolean | undefined) {
  if (warnings.length && !confirmed) throw new WarningError(warnings);
}

const given = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v !== 0;

// ------------------------------------------------------------------
// Scooter models
// ------------------------------------------------------------------

interface Limit {
  label: string;
  min: number;
  max: number;
  unit: string;
  usual: string;
}

/** What a scooter, electric bike or loader can really have. Outside these the value is a slip. */
export const MODEL_LIMITS: Record<'motorPowerW' | 'batteryVoltageV' | 'batteryCapacityAh' | 'rangeKm' | 'topSpeedKmh' | 'chargingHours' | 'maxLoadKg', Limit> = {
  motorPowerW: { label: 'Motor power', min: 100, max: 20000, unit: 'W', usual: '250 to 5,000 W' },
  batteryVoltageV: { label: 'Battery voltage', min: 12, max: 200, unit: 'V', usual: '48, 60, 72 or 96 V' },
  batteryCapacityAh: { label: 'Battery capacity', min: 1, max: 500, unit: 'Ah', usual: '20 to 100 Ah' },
  rangeKm: { label: 'Range', min: 5, max: 1000, unit: 'km', usual: '40 to 200 km' },
  topSpeedKmh: { label: 'Top speed', min: 5, max: 200, unit: 'km/h', usual: '25 to 90 km/h' },
  chargingHours: { label: 'Charging time', min: 0.5, max: 48, unit: 'hours', usual: '3 to 10 hours' },
  maxLoadKg: { label: 'Maximum load', min: 30, max: 5000, unit: 'kg', usual: '100 to 300 kg' },
};

/** A scooter price above this is almost always a slip (an extra zero). */
export const SCOOTER_PRICE_CHECK = 3_000_000;
/** A spare part price above this is almost always a slip. */
export const PART_PRICE_CHECK = 1_000_000;

export function checkModel(m: Partial<ScooterModel>): CheckResult {
  const r = result();
  const name = `${m.brand || ''} ${m.name || ''}`.trim() || 'This model';
  for (const key of Object.keys(MODEL_LIMITS) as Array<keyof typeof MODEL_LIMITS>) {
    const v = m[key];
    if (v === undefined || v === null || (typeof v === 'number' && Number.isNaN(v)) || v === 0) continue;
    const l = MODEL_LIMITS[key];
    if (typeof v !== 'number' || v < l.min || v > l.max) {
      fieldError(r, key, `${l.label} ${num(Number(v), 2)} ${l.unit} cannot be right for ${name}. It is usually ${l.usual}.`);
    }
  }
  const batteries = m.batteriesPerScooter;
  if (batteries !== undefined && (!Number.isFinite(batteries) || batteries < 1 || batteries > 10)) {
    fieldError(r, 'batteriesPerScooter', `Batteries per scooter must be between 1 and 10 (it says ${num(batteries)}).`);
  }
  for (const w of m.warranty || []) {
    if (!w.part?.trim()) continue;
    if (!(w.months >= 0) || w.months > 120 || (w.extraMonths !== undefined && (w.extraMonths < 0 || w.extraMonths > 120))) {
      fieldError(r, 'warranty', `Warranty on ${w.part} must be between 0 and 120 months.`);
    }
    if (w.km !== undefined && (w.km < 0 || w.km > 1_000_000)) fieldError(r, 'warranty', `Warranty km limit on ${w.part} looks wrong.`);
  }
  const price = Number(m.salePrice) || 0;
  const cost = Number(m.defaultPurchasePrice) || 0;
  if (!(price > 0)) fieldError(r, 'salePrice', `Enter the sale price of ${name} (it cannot be Rs 0).`);
  if (cost < 0) fieldError(r, 'defaultPurchasePrice', `The purchase price of ${name} cannot be below zero.`);
  if (price > SCOOTER_PRICE_CHECK) r.warnings.push(`The sale price of ${name} is ${rs(price)}. Check for an extra zero.`);
  if (cost > SCOOTER_PRICE_CHECK) r.warnings.push(`The purchase price of ${name} is ${rs(cost)}. Check for an extra zero.`);
  if (price > 0 && cost > 0 && price < cost - EPS) {
    r.warnings.push(`${name} would sell for ${rs(price)}, which is less than its purchase price of ${rs(cost)}.`);
  }
  return r;
}

// ------------------------------------------------------------------
// Spare parts
// ------------------------------------------------------------------

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** True when `name` contains the word `word` (or its plural: Helmet, Helmets, Battery, Batteries). */
function mentions(name: string, word: string): boolean {
  const w = word.trim().toLowerCase();
  if (w.length < 3) return false;
  const stem = w.endsWith('y') ? `${escapeRe(w.slice(0, -1))}(?:y|ies)` : `${escapeRe(w)}(?:s|es)?`;
  return new RegExp(`(^|[^a-z])${stem}($|[^a-z])`, 'i').test(name);
}

/** The category whose name the part's name contains, if it is not the chosen one (a Helmet filed under Charger). */
export function categoryMismatch(name: string, category: string | undefined, categories: string[]): string | undefined {
  if (!name.trim() || !category) return undefined;
  if (mentions(name, category)) return undefined;
  return categories.find((c) => c.toLowerCase() !== category.toLowerCase() && mentions(name, c));
}

export function checkPart(p: Partial<Part>, categories: string[] = []): CheckResult {
  const r = result();
  const name = p.name?.trim() || 'This part';
  const price = Number(p.salePrice) || 0;
  const cost = Number(p.unitCost) || 0;
  if (!(price > 0)) fieldError(r, 'salePrice', `Enter the sale price of ${name} (it cannot be Rs 0).`);
  if (cost < 0) fieldError(r, 'unitCost', `The cost of ${name} cannot be below zero.`);
  if ((Number(p.minQty) || 0) < 0) fieldError(r, 'minQty', `The low-stock level of ${name} cannot be below zero.`);
  if ((Number(p.openingQty) || 0) < 0) fieldError(r, 'openingQty', `The opening quantity of ${name} cannot be below zero.`);
  if (p.warrantyMonths !== undefined && p.warrantyMonths !== null && (p.warrantyMonths < 0 || p.warrantyMonths > 120)) {
    fieldError(r, 'warrantyMonths', `Warranty on ${name} must be between 0 and 120 months.`);
  }
  if (price > PART_PRICE_CHECK) r.warnings.push(`The sale price of ${name} is ${rs(price)}. Check for an extra zero.`);
  if (price > 0 && cost > 0 && price < cost - EPS) r.warnings.push(`${name} would sell for ${rs(price)}, which is less than its cost of ${rs(cost)}.`);
  const other = categoryMismatch(name, p.category, categories);
  if (other) r.warnings.push(`"${name}" sounds like ${other}, but its category is ${p.category}. Check the category.`);
  return r;
}

// ------------------------------------------------------------------
// Scooters in stock
// ------------------------------------------------------------------

/** Sale price of one scooter against what it cost (purchase + its share of extra costs + repairs). */
export function checkUnitPrice(u: Pick<ScooterUnit, 'chassisNo' | 'salePrice'>, cost: number): CheckResult {
  const r = result();
  const price = Number(u.salePrice) || 0;
  const label = u.chassisNo ? `Scooter ${u.chassisNo}` : 'This scooter';
  if (!(price > 0)) fieldError(r, 'salePrice', `${label} has no sale price (Rs 0). Enter its price.`);
  else if (cost > 0 && price < cost - EPS) r.warnings.push(`${label} is priced ${rs(price)}, less than its cost of ${rs(cost)}.`);
  if (price > SCOOTER_PRICE_CHECK) r.warnings.push(`${label} is priced ${rs(price)}. Check for an extra zero.`);
  return r;
}

// ------------------------------------------------------------------
// Customers and suppliers
// ------------------------------------------------------------------

/** Phone number as digits, Pakistani numbers in the 03XX form: +92 300 1234567 and 0300-1234567 match. */
export function normPhone(phone: string | undefined): string {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('0092')) d = d.slice(4);
  else if (d.startsWith('92') && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith('3')) d = `0${d}`;
  return d;
}

/** An error message when a typed phone number cannot be a phone number. Empty phone is allowed. */
export function phoneError(phone: string | undefined): string | undefined {
  const raw = String(phone || '').trim();
  if (!raw) return undefined;
  if (/[a-z]/i.test(raw)) return 'Phone number can only have digits (like 0300-1234567).';
  const d = normPhone(raw);
  if (d.length < 10 || d.length > 13) return `Phone number ${raw} looks wrong. Type it like 0300-1234567.`;
  if (d.startsWith('03') && d.length !== 11) return `Mobile number ${raw} must have 11 digits, like 0300-1234567.`;
  return undefined;
}

/** Other customers saved with the same phone number. */
export function samePhoneCustomers(customers: Customer[], phone: string | undefined, exceptId?: string): Customer[] {
  const p = normPhone(phone);
  if (p.length < 10) return [];
  return customers.filter((c) => !c.isDeleted && c.id !== exceptId && normPhone(c.phone) === p);
}

export function checkCustomer(c: Partial<Customer>, customers: Customer[]): CheckResult {
  const r = result();
  const err = phoneError(c.phone);
  if (err) fieldError(r, 'phone', err);
  const same = samePhoneCustomers(customers, c.phone, c.id);
  if (same.length) {
    r.warnings.push(
      `Phone ${c.phone} is already saved for ${same.map((x) => x.name).join(', ')}. If this is the same person, use that customer instead of adding them twice.`
    );
  }
  return r;
}

// ------------------------------------------------------------------
// Registration and number plate
// ------------------------------------------------------------------

/** Shown under the status choice: what each step needs before it can be saved. */
export const REGISTRATION_RULE =
  'Applied needs the scooter chosen. Received and Handed over also need the registration number and the number plate; Handed over needs the scooter delivered.';

/** What has to be in place before a registration can move to a status. */
export function registrationErrors(next: Registration, d: Pick<Derived, 'saleById' | 'unitById'>, others: Registration[]): string[] {
  const errors: string[] = [];
  const sale = d.saleById.get(next.saleId);
  const status = next.status;
  if (sale && (sale.status === 'returned' || sale.status === 'cancelled')) {
    if (status !== 'pending') errors.push(`Sale ${sale.number} was ${sale.status}. Its registration cannot move on.`);
    return errors;
  }
  if (status !== 'pending') {
    const unit = next.unitId ? d.unitById.get(next.unitId) : undefined;
    if (!unit) errors.push('No scooter is chosen for this sale yet. Deliver the booking with a scooter first, then the registration can move on.');
  }
  if (status === 'received' || status === 'handed') {
    if (!next.registrationNo?.trim()) errors.push('Enter the registration number first.');
    if (!next.plateNo?.trim()) errors.push('Enter the number plate first.');
  }
  if (status === 'handed' && sale && !isDelivered(sale)) errors.push(`Booking ${sale.number} is not handed over yet. Deliver the scooter first.`);
  const today = todayStr();
  for (const [label, day] of [['Applied', next.appliedDate], ['Received', next.receivedDate], ['Handed', next.handedDate]] as const) {
    if (day && day > today) errors.push(`${label} date ${fmtDate(day)} is in the future.`);
  }
  if (next.appliedDate && next.receivedDate && next.receivedDate < next.appliedDate) errors.push('Received date is before the applied date.');
  if (next.receivedDate && next.handedDate && next.handedDate < next.receivedDate) errors.push('Handed date is before the received date.');
  const key = (s: string | undefined) => String(s || '').replace(/[\s-]/g, '').toUpperCase();
  const reg = key(next.registrationNo);
  const plate = key(next.plateNo);
  for (const o of others) {
    if (o.isDeleted || o.id === next.id) continue;
    const s = d.saleById.get(o.saleId);
    if (s && (s.status === 'returned' || s.status === 'cancelled')) continue;
    if (reg && key(o.registrationNo) === reg) errors.push(`Registration number ${next.registrationNo} is already used on sale ${s?.number || ''}.`.replace(' .', '.'));
    if (plate && key(o.plateNo) === plate) errors.push(`Number plate ${next.plateNo} is already used on sale ${s?.number || ''}.`.replace(' .', '.'));
  }
  return errors;
}

/** What is missing on a registration that is already marked received or handed over (old data). */
export function registrationGaps(r: Registration, d: Pick<Derived, 'saleById' | 'unitById'>): string[] {
  if (r.isDeleted || (r.status !== 'received' && r.status !== 'handed')) return [];
  const sale = d.saleById.get(r.saleId);
  if (sale && (sale.status === 'returned' || sale.status === 'cancelled')) return [];
  const gaps: string[] = [];
  if (!r.unitId || !d.unitById.get(r.unitId)) gaps.push('no scooter');
  if (!r.registrationNo?.trim()) gaps.push('no registration number');
  if (!r.plateNo?.trim()) gaps.push('no number plate');
  if (r.status === 'handed' && sale && !isDelivered(sale)) gaps.push('booking not handed over');
  return gaps;
}

// ------------------------------------------------------------------
// Money
// ------------------------------------------------------------------

/** Money leaving each account (several splits from one account are added together). */
export function outByAccount(splits: PaymentSplit[] | undefined): Map<string, number> {
  const out = new Map<string, number>();
  for (const s of splits || []) {
    const a = round2(Number(s.amount) || 0);
    if (a > 0 && s.accountId) out.set(s.accountId, round2((out.get(s.accountId) || 0) + a));
  }
  return out;
}

/**
 * Accounts that would go below zero. `back` is money that comes back into an account in the same
 * step (an expense being edited gives its old amount back first).
 */
export function accountWarnings(d: Pick<Derived, 'accountById' | 'accountBalance'>, out: Map<string, number>, back?: Map<string, number>): string[] {
  const warnings: string[] = [];
  for (const [id, amount] of out) {
    const acc = d.accountById.get(id);
    const now = round2((d.accountBalance.get(id) || 0) + (back?.get(id) || 0));
    const after = round2(now - amount);
    if (after < -EPS) {
      warnings.push(
        `${acc?.name || 'The account'} has ${rs(now)}. Paying ${rs(amount)} from it leaves ${rs(after)}, below zero. If the real balance is more, correct the account's opening balance in Settings > Accounts.`
      );
    }
  }
  return warnings;
}

/** What is still owed on one purchase invoice: its total less the payments made against it. */
export function invoiceLeft(d: Pick<Derived, 'purchaseById' | 'paymentsByParty' | 'reversedIds'>, invoiceId: string): number {
  const inv = d.purchaseById.get(invoiceId);
  if (!inv || inv.status !== 'posted') return 0;
  let paid = 0;
  for (const p of d.paymentsByParty.get(inv.supplierId) || []) {
    if (p.partyType !== 'supplier' || p.kind !== 'supplier_payment' || p.purchaseInvoiceId !== invoiceId) continue;
    if (p.reversalOfId || d.reversedIds.has(p.id)) continue;
    paid += p.amount;
  }
  return Math.max(0, round2(inv.total - paid));
}

/** A payment to a supplier: more than the bill, more than we owe, or an account going below zero. */
export function supplierPaymentWarnings(
  d: Derived,
  input: { supplierId: string; amount: number; purchaseInvoiceId?: string; splits: PaymentSplit[] }
): string[] {
  const warnings: string[] = [];
  const supplier = d.supplierById.get(input.supplierId);
  const owed = Math.max(0, round2(d.supplierBalance.get(input.supplierId) || 0));
  const inv = input.purchaseInvoiceId ? d.purchaseById.get(input.purchaseInvoiceId) : undefined;
  if (inv) {
    const left = invoiceLeft(d, inv.id);
    if (input.amount > left + EPS) {
      warnings.push(
        left > EPS
          ? `${rs(input.amount)} is more than what is left to pay on bill ${inv.number} (${rs(left)} of ${rs(inv.total)}). Check for extra zeros.`
          : `Bill ${inv.number} (${rs(inv.total)}) is already paid. ${rs(input.amount)} more would be an extra payment.`
      );
    }
  }
  if (input.amount > owed + EPS) {
    warnings.push(
      owed > EPS
        ? `${rs(input.amount)} is more than we owe ${supplier?.name || 'this supplier'} in all (${rs(owed)}). The extra ${rs(input.amount - owed)} becomes an advance with them.`
        : `We owe ${supplier?.name || 'this supplier'} nothing right now. ${rs(input.amount)} would be an advance with them.`
    );
  }
  warnings.push(...accountWarnings(d, outByAccount(input.splits)));
  return warnings;
}

/** Money received from a customer that is more than everything they still have to pay. */
export function customerReceiptWarnings(d: Derived, input: { customerId: string; saleId?: string; amount: number }): string[] {
  const sale = input.saleId ? d.saleById.get(input.saleId) : undefined;
  const due = sale ? d.saleFin.get(sale.id)?.balance || 0 : customerPosition(d, input.customerId).toPay;
  if (input.amount <= due + EPS) return [];
  const extra = round2(input.amount - due);
  if (due <= EPS) {
    return [`${sale ? `Sale ${sale.number} is` : 'This customer is'} already fully paid. ${rs(input.amount)} would be kept as customer credit. Check the amount.`];
  }
  return [`${rs(input.amount)} is more than the ${rs(due)} still to pay${sale ? ` on ${sale.number}` : ''}. The extra ${rs(extra)} would be kept as customer credit. Check for extra zeros.`];
}

/** Money a supplier pays back that is more than they owe us. */
export function supplierRefundWarnings(d: Derived, input: { supplierId: string; amount: number }): string[] {
  const owesUs = Math.max(0, round2(-(d.supplierBalance.get(input.supplierId) || 0)));
  if (input.amount <= owesUs + EPS) return [];
  return [
    owesUs > EPS
      ? `${rs(input.amount)} is more than the supplier owes us (${rs(owesUs)}). Check the amount.`
      : `The supplier owes us nothing right now. Check the amount of ${rs(input.amount)}.`,
  ];
}

// ------------------------------------------------------------------
// Saved data that breaks the rules (for the "Check data" page)
// ------------------------------------------------------------------

export type ProblemArea = 'Money' | 'Bookings' | 'Registrations' | 'Scooter models' | 'Parts' | 'Scooters in stock' | 'Customers';

export interface DataProblem {
  key: string;
  area: ProblemArea;
  /** 'error': cannot be right. 'warning': unusual, check it. */
  level: 'error' | 'warning';
  title: string;
  detail: string;
  /** Screen where it can be fixed. */
  to: string;
}

/**
 * Everything already saved that the rules above would not let through today, so old mistakes
 * (made before these checks, or brought in by an import) can be found and corrected.
 */
export function findDataProblems(data: ShowroomData, d: Derived, settings: { partCategories?: string[] }): DataProblem[] {
  const out: DataProblem[] = [];
  const add = (p: DataProblem) => out.push(p);

  // Money: overpaid bills, suppliers we paid too much, accounts below zero.
  const paidOnBill = new Map<string, { paid: number; vouchers: string[] }>();
  for (const p of data.payments) {
    if (p.isDeleted || p.kind !== 'supplier_payment' || !p.purchaseInvoiceId || p.reversalOfId || d.reversedIds.has(p.id)) continue;
    const x = paidOnBill.get(p.purchaseInvoiceId) || { paid: 0, vouchers: [] };
    x.paid = round2(x.paid + p.amount);
    x.vouchers.push(p.receiptNo);
    paidOnBill.set(p.purchaseInvoiceId, x);
  }
  for (const [invId, { paid, vouchers }] of paidOnBill) {
    const inv = d.purchaseById.get(invId);
    if (!inv || inv.isDeleted || inv.status !== 'posted') continue;
    if (paid > inv.total + EPS) {
      const supplier = d.supplierById.get(inv.supplierId);
      add({
        key: `inv-${inv.id}`,
        area: 'Money',
        level: 'error',
        title: `Bill ${inv.number} of ${rs(inv.total)} has ${rs(paid)} paid against it`,
        detail: `${supplier?.name || 'Supplier'} · payment ${vouchers.join(', ')}. If an amount was typed wrong, reverse that payment on the supplier page and enter the right one.`,
        to: `/suppliers/${inv.supplierId}`,
      });
    }
  }
  for (const [id, bal] of d.supplierBalance) {
    if (bal >= -EPS) continue;
    const s = d.supplierById.get(id);
    if (!s || s.isDeleted) continue;
    add({
      key: `sup-${id}`,
      area: 'Money',
      level: 'warning',
      title: `${s.name} owes us ${rs(-bal)}`,
      detail: 'We paid this supplier more than all their bills. Fine for an advance or a return; otherwise a payment may be wrong.',
      to: `/suppliers/${id}`,
    });
  }
  for (const a of data.accounts) {
    if (a.isDeleted) continue;
    const bal = d.accountBalance.get(a.id) || 0;
    if (bal >= -EPS) continue;
    add({
      key: `acc-${a.id}`,
      area: 'Money',
      level: 'error',
      title: `${a.name} shows ${rs(bal)}`,
      detail: 'An account cannot hold less than nothing. A payment may be wrong, or the opening balance was not entered (Settings > Accounts).',
      to: '/settings?tab=accounts',
    });
  }

  // Bookings whose customer has free credit sitting next to money still to pay on the booking.
  for (const s of d.openSales.values()) {
    if (s.status !== 'booked') continue;
    const pos = customerPosition(d, s.customerId);
    if (pos.credit > EPS && pos.bookingDue > EPS) {
      const c = d.customerById.get(s.customerId);
      add({
        key: `bk-${s.id}`,
        area: 'Bookings',
        level: 'warning',
        title: `${c?.name || 'Customer'} has ${rs(pos.credit)} credit but ${rs(pos.bookingDue)} still to pay on booking ${s.number}`,
        detail: 'Money was probably taken without choosing the booking. It will be used when the scooter is delivered, or refund the credit if it is not theirs.',
        to: `/sales/${s.id}`,
      });
    }
  }

  // Registrations moved on without a scooter or numbers.
  for (const r of data.registrations) {
    const gaps = registrationGaps(r, d);
    if (!gaps.length) continue;
    const sale = d.saleById.get(r.saleId);
    const c = d.customerById.get(r.customerId || sale?.customerId || '');
    add({
      key: `reg-${r.id}`,
      area: 'Registrations',
      level: 'error',
      title: `${sale?.number || 'Sale'} is marked "${r.status === 'handed' ? 'Handed to customer' : 'Received'}" with ${gaps.join(', ')}`,
      detail: `${c?.name || ''} · set the status back to Pending or Applied, or add what is missing.`.replace(/^ · /, ''),
      to: sale ? `/sales/${sale.id}` : '/registrations',
    });
  }

  // Scooter models and parts with impossible values.
  for (const m of data.models) {
    if (m.isDeleted) continue;
    const chk = checkModel(m);
    for (const [i, msg] of [...chk.errors.map((x) => ['error', x] as const), ...chk.warnings.map((x) => ['warning', x] as const)].entries()) {
      add({ key: `model-${m.id}-${i}`, area: 'Scooter models', level: msg[0], title: `${m.brand} ${m.name}`, detail: msg[1], to: '/stock?tab=models' });
    }
  }
  for (const p of data.parts) {
    if (p.isDeleted) continue;
    const chk = checkPart(p, settings.partCategories || []);
    for (const [i, msg] of [...chk.errors.map((x) => ['error', x] as const), ...chk.warnings.map((x) => ['warning', x] as const)].entries()) {
      add({ key: `part-${p.id}-${i}`, area: 'Parts', level: msg[0], title: p.name, detail: msg[1], to: '/stock?tab=parts' });
    }
  }

  // Scooters in the showroom priced at nothing or below cost.
  for (const u of data.units) {
    if (u.isDeleted || (u.status !== 'in_stock' && u.status !== 'booked')) continue;
    const cost = d.unitCost.get(u.id)?.total ?? u.purchaseCost;
    const chk = checkUnitPrice(u, cost);
    const m = d.modelById.get(u.modelId);
    for (const [i, msg] of [...chk.errors.map((x) => ['error', x] as const), ...chk.warnings.map((x) => ['warning', x] as const)].entries()) {
      add({ key: `unit-${u.id}-${i}`, area: 'Scooters in stock', level: msg[0], title: `${m ? `${m.brand} ${m.name}` : 'Scooter'} · ${u.chassisNo}`, detail: msg[1], to: `/stock/units/${u.id}` });
    }
  }

  // Customers: phone numbers that cannot be right, and the same phone on two customers.
  const byPhone = new Map<string, Customer[]>();
  for (const c of data.customers) {
    if (c.isDeleted) continue;
    const err = phoneError(c.phone);
    if (err) add({ key: `cph-${c.id}`, area: 'Customers', level: 'error', title: c.name, detail: err, to: `/customers/${c.id}` });
    const p = normPhone(c.phone);
    if (p.length >= 10) byPhone.set(p, [...(byPhone.get(p) || []), c]);
  }
  for (const [phone, list] of byPhone) {
    if (list.length < 2) continue;
    add({
      key: `dup-${phone}`,
      area: 'Customers',
      level: 'warning',
      title: `${list.map((c) => c.name).join(' and ')} have the same phone (${list[0].phone})`,
      detail: 'If they are one person, keep one record: a customer with no sales can be deleted, otherwise mark the extra one inactive.',
      to: `/customers/${list[0].id}`,
    });
  }

  const rank = { error: 0, warning: 1 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}
