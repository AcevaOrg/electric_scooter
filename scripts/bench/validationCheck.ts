/**
 * Checks the save rules (src/lib/showroom/validation.ts) through the real actions, on data held in
 * memory only: nothing is read from or written to the cloud. Each case is one the client's CTO
 * found in the live data (an Rs 27,500,000 payment on an Rs 825,000 bill, a booking showing two
 * different balances, a registration handed over with no scooter, impossible model specs ...).
 * Run with: npm run rules:check
 */
import { createActions, type ActionCtx, type Change } from '@/data/actions';
import { DEFAULT_SETTINGS, defaultAccounts, defaultBranch, emptyData } from '@/data/defaults';
import { loadDemoData } from '@/data/demoData';
import { applyRows, openStore, type Store } from '@/data/store';
import { customerPosition } from '@/lib/showroom/derive';
import { todayStr } from '@/lib/showroom/format';
import { findDataProblems, invoiceLeft, isWarningError } from '@/lib/showroom/validation';
import type { Part, ScooterModel, ScooterUnit, ShowroomData } from '@/types/showroom';

type Row = { id: string } & Record<string, unknown>;

let failures = 0;
let passed = 0;
function ok(cond: unknown, what: string) {
  if (cond) passed++;
  else {
    failures++;
    console.error(`FAIL: ${what}`);
  }
}

async function expectError(run: () => Promise<unknown>, includes: string[], what: string) {
  try {
    await run();
    ok(false, `${what}: expected an error, it saved`);
  } catch (err) {
    if (isWarningError(err)) return ok(false, `${what}: expected an error, got only warnings: ${(err as Error).message}`);
    const msg = (err as Error).message;
    for (const part of includes) ok(msg.includes(part), `${what}: error should mention "${part}" but was: ${msg}`);
  }
}

async function expectWarning(run: () => Promise<unknown>, includes: string[], what: string) {
  try {
    await run();
    ok(false, `${what}: expected warnings, it saved without asking`);
  } catch (err) {
    if (!isWarningError(err)) return ok(false, `${what}: expected warnings, got an error: ${(err as Error).message}`);
    const msg = err.warnings.join(' | ');
    for (const part of includes) ok(msg.includes(part), `${what}: warning should mention "${part}" but was: ${msg}`);
  }
}

// ------------------------------------------------------------------
// A showroom in memory, saved through the same store code the app uses.
// ------------------------------------------------------------------

const today = todayStr();
function freshData(): ShowroomData {
  const data = emptyData();
  data.branches.push(defaultBranch());
  data.accounts.push(...defaultAccounts());
  data.settings.push({ ...DEFAULT_SETTINGS, id: 'store', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' });
  return data;
}
let store: Store = openStore(freshData(), today);

const ctx: ActionCtx = {
  data: () => store.data,
  derived: () => store.derived,
  settings: () => store.data.settings[0],
  actor: () => ({ userId: 'u1', userName: 'Admin', role: 'admin' }),
  branchId: () => 'branch-main',
  pcCode: () => '',
  async commit(changes: Change[]) {
    const byTable = new Map<string, Row[]>();
    for (const c of changes) {
      if (c.table === 'audit_log') continue;
      byTable.set(c.table, [...(byTable.get(c.table) || []), c.row as unknown as Row]);
    }
    store = applyRows(store, byTable, today);
  },
};
const a = createActions(ctx);
const d = () => store.derived;

async function main() {
  // --- Opening cash so ordinary payments do not trip the "below zero" check.
  await a.saveAccount({ ...store.data.accounts.find((x) => x.id === 'account-cash')!, openingBalance: 5_000_000 });
  await a.saveAccount({ ...store.data.accounts.find((x) => x.id === 'account-bank')!, openingBalance: 0 });

  // --- Scooter models: impossible specs and a Rs 0 price are refused.
  await expectError(
    () => a.saveModel({ brand: 'REVOO', name: '2015', motorPowerW: 15, batteryVoltageV: 1567, salePrice: 0 }),
    ['Motor power 15 W', 'Battery voltage 1,567 V', 'sale price'],
    'REVOO 2015 with 15 W, 1567 V, Rs 0'
  );
  await expectWarning(
    () => a.saveModel({ brand: 'REVOO', name: 'X1', motorPowerW: 1000, batteryVoltageV: 72, salePrice: 250_000, defaultPurchasePrice: 275_000 }),
    ['less than its purchase price'],
    'model priced below its purchase price'
  );
  const model = (await a.saveModel({ brand: 'REVOO', name: 'X1', motorPowerW: 1000, batteryVoltageV: 72, salePrice: 300_000, defaultPurchasePrice: 275_000, colors: ['Red'] })) as ScooterModel;
  ok(model.id, 'a correct model saves without questions');

  // --- Parts: Rs 0 refused; a Helmet filed under Charger is asked about.
  await expectError(() => a.savePart({ name: 'Helmet', category: 'Charger', salePrice: 0, unitCost: 1500 }), ['sale price'], 'helmet with Rs 0 price');
  await expectWarning(() => a.savePart({ name: 'Helmet', category: 'Charger', salePrice: 3000, unitCost: 1500 }), ['sounds like Helmet', 'Charger'], 'helmet under Charger');
  const helmet = (await a.savePart({ name: 'Helmet', sku: 'HLM-1', category: 'Helmet', salePrice: 3000, unitCost: 1500, openingQty: 5 })) as Part;
  ok(helmet.id, 'a helmet under Helmet saves');
  ok(!(await (async () => { try { await a.savePart({ name: 'Battery charger 72V', sku: 'CHG-72', category: 'Charger', salePrice: 9000, unitCost: 6000 }); return false; } catch (e) { console.error('  ->', (e as Error).message); return true; } })()), 'a "Battery charger" under Charger is not questioned');

  // --- Supplier and a bill of 3 scooters at Rs 275,000 = Rs 825,000.
  const supplier = await a.saveSupplier({ name: 'zohaib', phone: '0300-1112223', openingBalance: 0 });
  await expectError(() => a.saveSupplier({ name: 'Bad phone', phone: '12345' }), ['looks wrong'], 'supplier with a 5-digit phone');
  const units = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ motorNo: `M${n}${i}${Date.now() % 1000}`, chassisNo: `C${n}${i}${Date.now() % 1000}`, batterySerials: [`B${n}${i}`], color: 'Red', year: 2026 }));
  // Priced below cost (model price lowered on purpose for this check) is asked about.
  await expectWarning(
    () => a.createPurchase({ supplierId: supplier.id, date: today, lines: [{ kind: 'model', modelId: model.id, qty: 3, unitCost: 275_000, units: units(3).map((u) => ({ ...u, salePrice: 250_000 })) }], extraCosts: [], extraCostsPaidTo: 'supplier' }),
    ['priced Rs', 'less than the cost'],
    'stock-in priced below cost'
  );
  const inv = await a.createPurchase({ supplierId: supplier.id, date: today, lines: [{ kind: 'model', modelId: model.id, qty: 3, unitCost: 275_000, units: units(3) }], extraCosts: [], extraCostsPaidTo: 'supplier' });
  ok(inv.total === 825_000, 'the bill is Rs 825,000');
  await expectError(
    () => a.createPurchase({ supplierId: supplier.id, date: '2999-01-01', lines: [{ kind: 'model', modelId: model.id, qty: 1, unitCost: 275_000, units: units(1) }], extraCosts: [], extraCostsPaidTo: 'supplier' }),
    ['future'],
    'stock-in dated in the future'
  );

  // --- The CTO's case: Rs 27,500,000 paid from the bank against the Rs 825,000 bill.
  const bad = { supplierId: supplier.id, purchaseInvoiceId: inv.id, splits: [{ method: 'bank' as const, accountId: 'account-bank', amount: 27_500_000 }] };
  await expectWarning(() => a.paySupplier(bad), ['more than what is left to pay on bill', 'more than we owe zohaib', 'below zero'], 'Rs 27,500,000 against an Rs 825,000 bill');
  ok(!store.data.payments.some((p) => p.amount === 27_500_000), 'nothing is saved until the user says save anyway');
  const pv = await a.paySupplier({ ...bad, confirmed: true });
  ok(Math.round(d().supplierBalance.get(supplier.id) || 0) === -26_675_000, 'saved anyway: zohaib shows as owing us');
  ok(Math.round(d().accountBalance.get('account-bank') || 0) === -27_500_000, 'saved anyway: bank below zero');
  ok(findDataProblems(store.data, d(), ctx.settings()).some((p) => p.key === `inv-${inv.id}`), 'Check data lists the overpaid bill');
  ok(findDataProblems(store.data, d(), ctx.settings()).some((p) => p.key === 'acc-account-bank'), 'Check data lists the bank below zero');
  // Reversing a payment out puts the money back: no question asked.
  await a.reversePayment(pv.id, 'Typed two extra zeros');
  ok(Math.round(d().supplierBalance.get(supplier.id) || 0) === 825_000, 'after the reversal we owe zohaib Rs 825,000 again');
  ok(Math.round(d().accountBalance.get('account-bank') || 0) === 0, 'after the reversal the bank is back to Rs 0');
  ok(invoiceLeft(d(), inv.id) === 825_000, 'the bill shows Rs 825,000 left to pay');
  // A correct payment from cash saves without questions.
  await a.paySupplier({ supplierId: supplier.id, purchaseInvoiceId: inv.id, splits: [{ method: 'cash', accountId: 'account-cash', amount: 825_000 }] });
  ok(Math.round(d().supplierBalance.get(supplier.id) || 0) === 0, 'paid in full from cash');
  await expectWarning(
    () => a.paySupplier({ supplierId: supplier.id, purchaseInvoiceId: inv.id, splits: [{ method: 'cash', accountId: 'account-cash', amount: 1000 }] }),
    ['already paid'],
    'paying a bill that is already paid'
  );

  // --- Scooters in stock priced below cost.
  const stock = store.data.units.filter((u) => u.status === 'in_stock') as ScooterUnit[];
  await expectWarning(() => a.updateUnit(stock[0].id, { salePrice: 250_000 }), ['less than its cost'], 'scooter repriced below cost');
  await expectError(() => a.updateUnit(stock[0].id, { salePrice: 0 }), ['no sale price'], 'scooter repriced to Rs 0');

  // --- Customers: the same phone twice is asked about.
  const samad = await a.saveCustomer({ name: 'SAMAD SAEED SOOMRO', phone: '0312-3456789', openingBalance: 0 });
  await expectWarning(() => a.saveCustomer({ name: 'SAMAD', phone: '+92 312 3456789', openingBalance: 0 }), ['already saved for SAMAD SAEED SOOMRO'], 'second customer with the same phone');
  await expectError(() => a.saveCustomer({ name: 'Ali', phone: 'abc', openingBalance: 0 }), ['only have digits'], 'customer with letters in the phone');
  // Editing the first one without changing the phone is not asked about.
  await a.saveCustomer({ ...samad, address: 'Hyderabad' });

  // --- Booking S-00002: one balance everywhere.
  const booking = await a.createSale({
    customerId: samad.id,
    paymentMode: 'booking',
    bookingModelId: model.id,
    unitPrice: 45_212,
    parts: [],
    freeItems: [],
    charges: [],
    discount: 0,
    registration: { registrationFee: 2000, plateCharge: 1000 },
    payment: { splits: [{ method: 'cash', accountId: 'account-cash', amount: 40_000 }] },
  });
  const fin = d().saleFin.get(booking.sale.id)!;
  const pos = customerPosition(d(), samad.id);
  ok(fin.balance === 8_212, `booking still to pay is Rs 8,212 (got ${fin.balance})`);
  ok(pos.credit === 0, `the advance is not shown as credit (got ${pos.credit})`);
  ok(pos.owes === 0 && pos.bookingDue === 8_212 && pos.toPay === 8_212, `customer shows Rs 8,212 left on the booking (got owes ${pos.owes}, booking ${pos.bookingDue})`);
  // A general payment from the customer page goes to the open booking, not to loose credit.
  await expectWarning(
    () => a.receiveCustomerPayment({ customerId: samad.id, splits: [{ method: 'cash', accountId: 'account-cash', amount: 82_120 }] }),
    ['more than the Rs', 'customer credit'],
    'receipt with an extra zero'
  );
  await a.receiveCustomerPayment({ customerId: samad.id, splits: [{ method: 'cash', accountId: 'account-cash', amount: 3_000 }] });
  ok(d().saleFin.get(booking.sale.id)!.balance === 5_212, 'a payment taken without choosing the booking still reduces the booking');
  ok(customerPosition(d(), samad.id).credit === 0, 'and does not become credit');

  // --- Registration on that booking: no scooter yet, so it cannot be received or handed over.
  const reg = store.data.registrations.find((r) => r.saleId === booking.sale.id)!;
  await expectError(() => a.updateRegistration(reg.id, { status: 'handed' }), ['No scooter is chosen', 'registration number', 'number plate', 'not handed over yet'], 'handed over with no scooter or numbers');
  await expectError(() => a.updateRegistration(reg.id, { status: 'received', registrationNo: 'R-1', plateNo: 'LEB-26-1' }), ['No scooter is chosen'], 'received with numbers but no scooter');
  await expectError(() => a.updateRegistration(reg.id, { status: 'applied' }), ['No scooter is chosen'], 'applied with no scooter');

  // Deliver it with a scooter: now received needs the numbers, and handed over works once they are in.
  await a.deliverBooking(booking.sale.id, { unitId: stock[0].id, paymentMode: 'full', payment: { splits: [{ method: 'cash', accountId: 'account-cash', amount: 5_212 }] }, confirmed: true });
  await expectError(() => a.updateRegistration(reg.id, { status: 'received' }), ['registration number', 'number plate'], 'received with no numbers');
  await a.updateRegistration(reg.id, { status: 'received', registrationNo: 'HYD-123', plateNo: 'hyd-26-001' });
  await a.updateRegistration(reg.id, { status: 'handed' });
  ok(store.data.registrations.find((r) => r.id === reg.id)!.plateNo === 'HYD-26-001', 'plate number saved in capitals');
  ok(customerPosition(d(), samad.id).toPay === 0, 'after delivery the customer owes nothing');

  // --- Expenses and refunds that would take an account below zero.
  await expectWarning(() => a.saveExpense({ category: 'Rent', amount: 50_000, accountId: 'account-bank' }), ['below zero'], 'expense from an empty bank');
  await expectWarning(() => a.saveExpense({ category: 'Rent', amount: 9_000_000, accountId: 'account-cash' }), ['extra zero'], 'expense with an extra zero');
  const rent = await a.saveExpense({ category: 'Rent', amount: 50_000, accountId: 'account-cash' });
  await a.saveExpense({ ...rent, note: 'December' }); // editing the note asks nothing

  // --- Old bad data (saved before these checks) shows on the Check data page.
  const t = '2026-01-01T00:00:00.000Z';
  const legacy: Record<string, Row[]> = {
    models: [{ id: 'm-old', createdAt: t, updatedAt: t, brand: 'REVOO', name: '2015', category: 'Scooter', motorPowerW: 15, batteryVoltageV: 1567, batteriesPerScooter: 1, warranty: [], colors: [], salePrice: 0, isActive: true }],
    parts: [{ id: 'p-old', createdAt: t, updatedAt: t, name: 'Helmet', sku: 'H-OLD', category: 'Charger', unitCost: 1500, salePrice: 0, minQty: 0, openingQty: 1, isActive: true }],
    customers: [{ id: 'c-old', createdAt: t, updatedAt: t, name: 'SAMAD', phone: '03123456789', openingBalance: 0, isActive: true }],
  };
  store = applyRows(store, Object.entries(legacy), today);
  const problems = findDataProblems(store.data, d(), ctx.settings());
  const has = (key: string) => problems.some((p) => p.key.startsWith(key));
  ok(has('model-m-old'), 'Check data lists REVOO 2015');
  ok(problems.filter((p) => p.key.startsWith('model-m-old')).length >= 3, 'with each wrong value (motor, battery, price)');
  ok(has('part-p-old'), 'Check data lists the helmet under Charger with Rs 0');
  ok(problems.some((p) => p.key.startsWith('dup-') && p.title.includes('SAMAD')), 'Check data lists the two SAMADs with one phone');

  // --- The sample data (Settings > Load sample data) still loads under the new rules, and is clean.
  store = openStore(freshData(), today);
  try {
    await loadDemoData(a, () => store.data, () => store.derived);
    ok(true, 'sample data loads');
    const demoProblems = findDataProblems(store.data, d(), ctx.settings()).filter((p) => p.level === 'error');
    ok(demoProblems.length === 0, `sample data passes Check data (found: ${demoProblems.map((p) => p.title + ': ' + p.detail).join(' | ')})`);
  } catch (err) {
    ok(false, `sample data loads: ${(err as Error).message}`);
  }

  console.log(failures ? `\n${failures} check(s) FAILED, ${passed} passed.` : `OK: ${passed} checks passed.`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
