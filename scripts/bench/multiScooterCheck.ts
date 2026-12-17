/**
 * One customer buying (or booking) several scooters on one bill, through the real actions, on data
 * held in memory only: nothing is read from or written to the cloud. Covers full payment, part
 * payment, installments, bookings (scooters in stock and models not in stock yet), delivery with
 * scooters swapped or chosen then, cancel, return, a registration per scooter, a warranty copy per
 * scooter, reports, Check data and the printouts.
 * Run with: npm run sales:check
 */
import { writeFileSync } from 'node:fs';
import { createActions, type ActionCtx, type Change } from '@/data/actions';
import { DEFAULT_SETTINGS, WALK_IN_CUSTOMER_ID, defaultAccounts, defaultBranch, emptyData } from '@/data/defaults';
import { applyRows, openStore, type Store } from '@/data/store';
import { customerPosition, ledgerOf, unitStatusOf } from '@/lib/showroom/derive';
import { addPeriods } from '@/lib/showroom/installments';
import { todayStr } from '@/lib/showroom/format';
import { deliveryNoteHtml, documentHtml, saleInvoiceHtml, scheduleCardHtml, warrantyCardHtml, paidCertificateHtml, type PrintCtx } from '@/lib/showroom/print';
import { ALL_BRANCHES, profitPerScooter, salesList, salesRegister, unitHistory } from '@/lib/showroom/reports';
import { findDataProblems, isWarningError } from '@/lib/showroom/validation';
import { claimCoverage } from '@/lib/showroom/warranty';
import type { Part, Sale, ScooterModel, ScooterUnit, ShowroomData } from '@/types/showroom';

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
const unitNow = (id: string) => d().unitById.get(id)!;
const saleNow = (id: string) => d().saleById.get(id)!;
const scooterLinesOf = (s: Sale) => s.lines.filter((l) => l.kind === 'unit');
const regsOf = (saleId: string) => store.data.registrations.filter((r) => !r.isDeleted && r.saleId === saleId);
const cash = (amount: number) => ({ splits: [{ method: 'cash' as const, accountId: 'account-cash', amount }] });
const printCtx = (): PrintCtx => ({ data: store.data, derived: d(), settings: store.data.settings[0], lang: 'en' });
const noParts = { parts: [], freeItems: [], charges: [] };

async function main() {
  await a.saveAccount({ ...store.data.accounts.find((x) => x.id === 'account-cash')!, openingBalance: 9_000_000 });

  // --- Two models, a helmet, and stock bought from a supplier.
  const evee = (await a.saveModel({
    brand: 'Evee', name: 'C1 Air', motorPowerW: 1000, batteryVoltageV: 60, batteryCapacityAh: 32, salePrice: 197_700, defaultPurchasePrice: 165_750,
    colors: ['Black', 'White'], warranty: [{ part: 'Motor', months: 12 }, { part: 'Battery', months: 24 }],
  })) as ScooterModel;
  const yadea = (await a.saveModel({
    brand: 'Yadea', name: 'T5', motorPowerW: 1200, batteryVoltageV: 72, batteryCapacityAh: 30, salePrice: 260_000, defaultPurchasePrice: 220_000,
    colors: ['Red'], warranty: [{ part: 'Motor', months: 12 }],
  })) as ScooterModel;
  const helmet = (await a.savePart({ name: 'Helmet', sku: 'HLM-1', category: 'Helmet', salePrice: 3000, unitCost: 1500, openingQty: 10 })) as Part;
  const supplier = await a.saveSupplier({ name: 'Evee Lahore', phone: '0300-1112223', openingBalance: 0 });
  const nums = (prefix: string, n: number, color: string) =>
    Array.from({ length: n }, (_, i) => ({ motorNo: `${prefix}M${100 + i}`, chassisNo: `${prefix}C${100 + i}`, batterySerials: [`${prefix}B${i}`], color, year: 2026 }));
  await a.createPurchase({
    supplierId: supplier.id, date: today, extraCosts: [], extraCostsPaidTo: 'supplier',
    lines: [
      { kind: 'model', modelId: evee.id, qty: 9, unitCost: 165_750, units: nums('EV', 9, 'Black') },
      { kind: 'model', modelId: yadea.id, qty: 5, unitCost: 220_000, units: nums('YD', 5, 'Red') },
    ],
  });
  const stockOf = (m: ScooterModel) => store.data.units.filter((u) => u.modelId === m.id).sort((x, y) => x.chassisNo.localeCompare(y.chassisNo)) as ScooterUnit[];
  const [a1, a2, a3, a4, a5, a6, a7, a8, a9] = stockOf(evee);
  const [b1, b2, b3, b4, b5] = stockOf(yadea);
  ok(a9 && b5, '9 Evee and 5 Yadea scooters in stock');
  const samad = await a.saveCustomer({ name: 'Samad Saeed', phone: '0314-7149911', cnic: '41201-7274718-9', address: 'Karachi', openingBalance: 0 });

  // =================================================================
  // 1. Full payment: three scooters (two models), own prices, one discount, free helmets,
  //    registration for two of them, and a different warranty on one (admin).
  // =================================================================
  const fee = 3000;
  const plate = 1500;
  const s1 = await a.createSale({
    customerId: samad.id,
    paymentMode: 'full',
    scooters: [
      { unitId: a1.id, price: 196_500 },
      { unitId: a2.id, price: 197_700, register: false },
      { unitId: b1.id, price: 255_000, warranty: [{ part: 'Motor', months: 18 }, { part: 'Battery', months: 6 }] },
    ],
    parts: [],
    freeItems: [{ partId: helmet.id, qty: 2 }],
    charges: [],
    discount: 4_200,
    registration: { registrationFee: fee, plateCharge: plate },
    payment: cash(654_000),
  });
  const sale1 = saleNow(s1.sale.id);
  const lines1 = scooterLinesOf(sale1);
  ok(lines1.length === 3, `sale has 3 scooter lines (got ${lines1.length})`);
  ok(lines1.map((l) => l.unitId).join() === [a1.id, a2.id, b1.id].join(), 'scooter lines keep the order and the scooters chosen');
  ok(lines1.map((l) => l.price).join() === '196500,197700,255000', 'each scooter keeps its own price');
  ok(sale1.subtotal === 649_200 && sale1.discount === 4_200 && sale1.chargesTotal === 9_000 && sale1.total === 654_000, `totals: 649,200 - 4,200 + 9,000 = 654,000 (got ${sale1.subtotal} / ${sale1.discount} / ${sale1.chargesTotal} / ${sale1.total})`);
  const regLine = sale1.lines.find((l) => l.kind === 'charge' && l.chargeType === 'registration');
  const plateLine = sale1.lines.find((l) => l.kind === 'charge' && l.chargeType === 'plate');
  ok(regLine?.qty === 2 && regLine.price === fee, 'registration fee charged for 2 scooters (qty 2 x fee)');
  ok(plateLine?.qty === 2 && plateLine.price === plate, 'number plate charged for 2 scooters');
  const regs1 = regsOf(sale1.id);
  ok(regs1.length === 2, `2 registrations made (got ${regs1.length})`);
  ok(regs1.map((r) => r.unitId).sort().join() === [a1.id, b1.id].sort().join(), 'registrations are for the 2 ticked scooters');
  ok(lines1[0].registrationId && lines1[2].registrationId && !lines1[1].registrationId, 'each registered scooter line names its registration');
  ok(regs1.some((r) => r.id === lines1[0].registrationId && r.unitId === a1.id), 'line 1 registration is for scooter 1');
  ok(sale1.registrationId === lines1[0].registrationId, 'the sale keeps its first registration');
  ok(JSON.stringify(lines1[0].warranty) === JSON.stringify(evee.warranty), 'scooter 1 gets the Evee warranty copy');
  ok(lines1[2].warranty?.[0].months === 18 && lines1[2].warranty?.[1].months === 6, 'scooter 3 keeps the warranty the admin set');
  for (const u of [a1, a2, b1]) ok(unitNow(u.id).status === 'sold_paid' && unitNow(u.id).saleId === sale1.id, `${u.chassisNo} is sold (paid) on this sale`);
  const fin1 = d().saleFin.get(sale1.id)!;
  ok(fin1.balance === 0 && fin1.status === 'paid', 'paid in full');
  ok((d().partQty.get(helmet.id) || 0) === 8, 'two free helmets left the stock');
  for (const u of [a1, a2, b1]) ok((d().salesByUnit.get(u.id) || []).some((s) => s.id === sale1.id), `${u.chassisNo} history shows the sale`);
  const ledger = ledgerOf(d(), 'customer', samad.id).find((e) => e.sourceId === sale1.id);
  ok(ledger?.description.includes('3 scooters') && ledger.description.includes(a1.chassisNo) && ledger.description.includes(b1.chassisNo), `customer ledger names all scooters: ${ledger?.description}`);

  // Reports.
  const all = { branch: ALL_BRANCHES };
  const row1 = salesList(store.data, d(), all).find((r) => r.saleId === sale1.id)!;
  ok(row1.model === 'Evee C1 Air, Evee C1 Air, Yadea T5', `sales list names every model (got ${row1.model})`);
  ok([a1, a2, b1].every((u) => row1.chassisNo.includes(u.chassisNo)), 'sales list shows every chassis number');
  const byModel = salesRegister(store.data, d(), { ...all, groupBy: 'model' });
  const eRow = byModel.find((r) => r.key === evee.id);
  const yRow = byModel.find((r) => r.key === yadea.id);
  ok(eRow?.scooters === 2 && yRow?.scooters === 1, `sales by model: 2 Evee + 1 Yadea (got ${eRow?.scooters} + ${yRow?.scooters})`);
  ok(Math.abs((eRow?.value || 0) + (yRow?.value || 0) - 654_000) < 0.01, 'sales by model: the two rows add up to the sale');
  ok((yRow?.value || 0) > 250_000 && (yRow?.value || 0) < 260_000, `Yadea gets its share of the value (got ${yRow?.value})`);
  ok(profitPerScooter(store.data, d(), all).filter((r) => r.saleId === sale1.id).length === 3, 'profit per scooter lists all 3');
  const hist = unitHistory(store.data, d(), b1.id, today)!;
  ok(hist.warranty.find((w) => w.part === 'Motor')?.months === 18, 'scooter 3 history shows its own warranty (18 months)');
  ok(claimCoverage(d(), unitNow(b1.id), 'Battery', addPeriods(today, 7, 'monthly')).inWarranty === false, 'scooter 3 battery claim after 7 months: outside its 6-month warranty');
  ok(claimCoverage(d(), unitNow(a1.id), 'Battery', addPeriods(today, 7, 'monthly')).inWarranty === true, 'scooter 1 battery claim after 7 months: inside the Evee 24-month warranty');

  // Printouts.
  const inv = saleInvoiceHtml(printCtx(), sale1);
  ok([a1, a2, b1].every((u) => inv.includes(u.chassisNo)), 'invoice shows every chassis number');
  ok(inv.includes('Scooters') && inv.includes('(<span class="ltr">3</span>)'), 'invoice has a table of the 3 scooters');
  ok(inv.includes('18 months') && inv.includes('24 months'), 'invoice shows both warranties (Evee terms and the changed one)');
  const cards = warrantyCardHtml(printCtx(), sale1);
  const sheets = cards.split('<!--next-sheet-->');
  ok(sheets.length === 3, `one warranty card per scooter (got ${sheets.length})`);
  ok(sheets[2].includes(b1.chassisNo) && sheets[2].includes('18 months') && !sheets[2].includes(a1.chassisNo), 'card 3 is for scooter 3 with its own warranty');
  const page = documentHtml({ title: 't', body: cards, lang: 'en' });
  ok((page.match(/<table class="frame"/g) || []).length === 3 && (page.match(/break-before:page/g) || []).length === 2, 'each card prints on its own sheet');
  // PRINT_DIR=<folder>: also save the printouts as pages, to look at them (printed to PDF).
  const dumpDir = process.env.PRINT_DIR;
  const dump = (name: string, body: string) => dumpDir && writeFileSync(`${dumpDir}/${name}.html`, documentHtml({ title: name, body, lang: 'en' }));
  dump('invoice-3-scooters', inv);
  dump('warranty-cards-3', cards);
  dump('delivery-note-3', deliveryNoteHtml(printCtx(), sale1));
  const dn = deliveryNoteHtml(printCtx(), sale1);
  ok([a1, a2, b1].every((u) => dn.includes(u.chassisNo)) && dn.includes('the scooters and items above'), 'delivery note lists every scooter');
  ok(paidCertificateHtml(printCtx(), sale1).includes(b1.chassisNo), 'paid-in-full certificate lists the scooters');

  // =================================================================
  // 2. What is refused.
  // =================================================================
  await expectError(() => a.createSale({ customerId: samad.id, paymentMode: 'full', scooters: [{ unitId: a3.id }, { unitId: a3.id }], ...noParts, discount: 0, payment: cash(395_400) }), ['added twice'], 'the same scooter twice');
  await expectError(() => a.createSale({ customerId: samad.id, paymentMode: 'full', scooters: [{ unitId: a3.id }, { unitId: a1.id }], ...noParts, discount: 0, payment: cash(395_400) }), ['not in stock'], 'a scooter already sold');
  await expectError(() => a.createSale({ customerId: samad.id, paymentMode: 'full', scooters: [{ unitId: a3.id }, { modelId: yadea.id }], ...noParts, discount: 0, payment: cash(457_700) }), ['can only be booked'], 'a model not in stock on a sale');
  await expectError(() => a.createSale({ customerId: WALK_IN_CUSTOMER_ID, paymentMode: 'full', scooters: [{ unitId: a3.id }], ...noParts, discount: 0, payment: cash(197_700) }), ['walk-in'], 'scooters for a walk-in customer');
  await expectError(() => a.createSale({ customerId: samad.id, paymentMode: 'full', scooters: [{ unitId: a3.id }, { unitId: a4.id }], ...noParts, discount: 0, payment: cash(197_700) }), ['Full payment: take exactly 395400'], 'full payment for only one of two scooters');
  ok(unitNow(a3.id).status === 'in_stock' && unitNow(a4.id).status === 'in_stock', 'nothing was saved by the refused sales');

  // =================================================================
  // 3. Part payment on two scooters: both show money due, then paid, then due again on reversal.
  // =================================================================
  const s3 = await a.createSale({ customerId: samad.id, paymentMode: 'partial', scooters: [{ unitId: a3.id }, { unitId: a4.id }], ...noParts, discount: 0, payment: cash(100_000) });
  ok(saleNow(s3.sale.id).total === 395_400, 'two Evee at list price = 395,400');
  ok(unitStatusOf(unitNow(a3.id), d()) === 'sold_due' && unitStatusOf(unitNow(a4.id), d()) === 'sold_due', 'both scooters show money still due');
  const rest = await a.receiveCustomerPayment({ customerId: samad.id, saleId: s3.sale.id, ...cash(295_400) });
  ok(unitNow(a3.id).status === 'sold_paid' && unitNow(a4.id).status === 'sold_paid', 'paying the rest marks both scooters paid');
  await a.reversePayment(rest.id, 'Cheque bounced');
  ok(unitNow(a3.id).status === 'sold_due' && unitNow(a4.id).status === 'sold_due', 'reversing it marks both scooters due again');
  await a.receiveCustomerPayment({ customerId: samad.id, saleId: s3.sale.id, ...cash(295_400) });

  // =================================================================
  // 4. Installments: one plan for two scooters.
  // =================================================================
  const planStart = addPeriods(today, 1, 'monthly');
  const s4 = await a.createSale({
    customerId: samad.id,
    paymentMode: 'installment',
    scooters: [{ unitId: a5.id }, { unitId: b2.id, price: 250_000 }],
    ...noParts,
    discount: 0,
    plan: { downPayment: 100_000, count: 10, frequency: 'monthly', markupPct: 5, firstDueDate: planStart, lateFeeEnabled: false, lateFeeType: 'fixed', lateFeeValue: 0, graceDays: 0 },
    payment: cash(100_000),
  });
  const sale4 = saleNow(s4.sale.id);
  const insts = d().installmentsBySale.get(sale4.id) || [];
  ok(sale4.plan?.price === 447_700, `plan covers both scooters: 197,700 + 250,000 = 447,700 (got ${sale4.plan?.price})`);
  ok(insts.length === 10, '10 installments');
  ok(Math.abs(insts.reduce((t, i) => t + i.amount, 0) + 100_000 - sale4.total) < 1, 'down payment + installments = total with markup');
  ok(unitNow(a5.id).status === 'sold_due' && unitNow(b2.id).status === 'sold_due', 'both installment scooters show money due');
  ok(scheduleCardHtml(printCtx(), sale4).includes(b2.chassisNo) && scheduleCardHtml(printCtx(), sale4).includes(a5.chassisNo), 'installment card lists both scooters');

  // =================================================================
  // 5. Booking: one scooter in stock + two models not in stock yet, registration for all three.
  // =================================================================
  const s5 = await a.createSale({
    customerId: samad.id,
    paymentMode: 'booking',
    scooters: [{ unitId: a6.id }, { modelId: yadea.id, color: 'Red' }, { modelId: evee.id, color: 'White', price: 195_000 }],
    ...noParts,
    discount: 0,
    registration: { registrationFee: fee, plateCharge: plate },
    payment: cash(50_000),
  });
  let sale5 = saleNow(s5.sale.id);
  const lines5 = scooterLinesOf(sale5);
  ok(sale5.status === 'booked' && sale5.total === 197_700 + 260_000 + 195_000 + 3 * (fee + plate), `booking total (got ${sale5.total})`);
  ok(unitNow(a6.id).status === 'booked' && unitNow(a6.id).saleId === sale5.id, 'the scooter in stock is held for the booking');
  ok(!lines5[1].unitId && lines5[1].modelId === yadea.id && lines5[1].color === 'Red', 'line 2 is a Yadea booked in red');
  ok(lines5[2].color === 'White' && lines5[2].price === 195_000, 'line 3 is an Evee booked in white at the agreed price');
  ok(sale5.bookingModelId === yadea.id, 'the booking names the first model not in stock');
  const regs5 = regsOf(sale5.id);
  ok(regs5.length === 3 && regs5.filter((r) => !r.unitId).length === 2, '3 registrations, 2 waiting for their scooter');
  ok(saleInvoiceHtml(printCtx(), sale5).includes('Chosen at delivery'), 'booking receipt says the models are chosen at delivery');
  ok(saleInvoiceHtml(printCtx(), sale5).includes('The booked scooters are held'), 'booking receipt speaks of the scooters');
  dump('booking-receipt-3', saleInvoiceHtml(printCtx(), sale5));

  const due5 = d().saleFin.get(sale5.id)!.balance;
  await expectError(() => a.deliverBooking(sale5.id, { paymentMode: 'full', payment: cash(due5) }), ['Choose the scooter for Yadea T5'], 'delivery before the models have scooters');
  await expectError(
    () => a.deliverBooking(sale5.id, { units: { [lines5[1].id]: b3.id, [lines5[2].id]: b3.id }, paymentMode: 'full', payment: cash(due5) }),
    ['chosen twice'],
    'the same scooter for two lines'
  );
  await expectError(
    () => a.deliverBooking(sale5.id, { units: { [lines5[1].id]: b1.id, [lines5[2].id]: a8.id }, paymentMode: 'full', payment: cash(due5) }),
    ['not available'],
    'a scooter already sold to someone else'
  );
  // Hand over a different Evee for line 1, and scooters for the two models.
  await a.deliverBooking(sale5.id, { units: { [lines5[0].id]: a7.id, [lines5[1].id]: b3.id, [lines5[2].id]: a8.id }, paymentMode: 'full', payment: cash(due5), confirmed: true });
  sale5 = saleNow(sale5.id);
  const after5 = scooterLinesOf(sale5);
  ok(sale5.status === 'open' && d().saleFin.get(sale5.id)!.status === 'paid', 'delivered and paid');
  ok(after5.map((l) => l.unitId).join() === [a7.id, b3.id, a8.id].join(), 'each line now has the scooter handed over');
  ok(unitNow(a6.id).status === 'in_stock' && !unitNow(a6.id).saleId, 'the booked scooter not handed over is back in stock');
  for (const u of [a7, b3, a8]) ok(unitNow(u.id).status === 'sold_paid' && unitNow(u.id).saleId === sale5.id, `${u.chassisNo} sold on the booking`);
  ok(after5.every((l) => !l.color) && after5[2].description.includes('Black'), 'lines describe the scooter given (colour from the scooter)');
  const regs5b = regsOf(sale5.id);
  ok(after5.every((l) => regs5b.find((r) => r.id === l.registrationId)?.unitId === l.unitId), 'each registration moved to its scooter');
  ok(sale5.lines.filter((l) => l.kind === 'charge').length === 2, 'no registration charged twice');

  // =================================================================
  // 6. Booking two scooters in stock, then cancelled: both go back in stock.
  // =================================================================
  const s6 = await a.createSale({ customerId: samad.id, paymentMode: 'booking', scooters: [{ unitId: a9.id }, { unitId: b4.id }], ...noParts, discount: 0, payment: cash(20_000) });
  ok(unitNow(a9.id).status === 'booked' && unitNow(b4.id).status === 'booked', 'both scooters held');
  await a.cancelBooking(s6.sale.id, { forfeit: 0, refund: cash(20_000) });
  ok(unitNow(a9.id).status === 'in_stock' && unitNow(b4.id).status === 'in_stock' && !unitNow(a9.id).saleId && !unitNow(b4.id).saleId, 'cancelled: both back in stock');

  // =================================================================
  // 7. The first sale is returned: all three scooters go back in stock.
  // =================================================================
  await a.returnSale(sale1.id, { deduction: 0 });
  for (const u of [a1, a2, b1]) ok(unitNow(u.id).status === 'in_stock' && !unitNow(u.id).saleId, `${u.chassisNo} back in stock after the return`);

  // =================================================================
  // 8. Booking two models, registration added at delivery for only one of them.
  // =================================================================
  const s8 = await a.createSale({ customerId: samad.id, paymentMode: 'booking', scooters: [{ modelId: evee.id, color: 'Black' }, { modelId: evee.id, color: 'Black' }], ...noParts, discount: 0, payment: cash(10_000) });
  const lines8 = scooterLinesOf(saleNow(s8.sale.id));
  const due8 = d().saleFin.get(s8.sale.id)!.balance + fee + plate;
  await a.deliverBooking(s8.sale.id, {
    units: { [lines8[0].id]: a1.id, [lines8[1].id]: a2.id },
    paymentMode: 'full',
    payment: cash(due8),
    registration: { registrationFee: fee, plateCharge: plate, lineIds: [lines8[1].id] },
  });
  const sale8 = saleNow(s8.sale.id);
  const regs8 = regsOf(sale8.id);
  ok(regs8.length === 1 && regs8[0].unitId === a2.id, 'one registration, for the second scooter');
  ok(sale8.lines.find((l) => l.chargeType === 'registration')?.qty === 1, 'registration charged once');
  ok(d().saleFin.get(sale8.id)!.balance === 0, 'delivery with registration paid in full');

  // =================================================================
  // 9. Older callers (one scooter in unitId) still work.
  // =================================================================
  const s9 = await a.createSale({ customerId: samad.id, paymentMode: 'full', unitId: b5.id, unitPrice: 258_000, ...noParts, discount: 0, registration: { registrationFee: fee, plateCharge: plate }, payment: cash(258_000 + fee + plate) });
  const sale9 = saleNow(s9.sale.id);
  ok(scooterLinesOf(sale9).length === 1 && regsOf(sale9.id).length === 1 && regsOf(sale9.id)[0].unitId === b5.id, 'one scooter with its registration');
  ok(saleInvoiceHtml(printCtx(), sale9).includes('Scooter details'), 'a one-scooter invoice keeps the scooter box');
  dump('invoice-1-scooter', saleInvoiceHtml(printCtx(), sale9));

  // =================================================================
  // Everything adds up and Check data finds nothing wrong.
  // =================================================================
  const pos = customerPosition(d(), samad.id);
  const openDue = [...d().saleFin.entries()].filter(([id]) => saleNow(id).customerId === samad.id && saleNow(id).status !== 'returned' && saleNow(id).status !== 'cancelled').reduce((t, [, f]) => t + f.balance, 0);
  // The returned sale (Rs 654,000 paid, nothing deducted or refunded) left that much as credit.
  ok(pos.bookingDue === 0, 'no booking left to pay');
  ok(Math.abs(pos.owes - pos.credit - (openDue - 654_000)) < 0.01, `customer position = open sales - credit from the return (owes ${pos.owes}, credit ${pos.credit}, open ${openDue})`);
  const problems = findDataProblems(store.data, d(), ctx.settings()).filter((p) => p.level === 'error');
  ok(problems.length === 0, `Check data finds no errors (found: ${problems.map((p) => `${p.title}: ${p.detail}`).join(' | ')})`);

  console.log(failures ? `\n${failures} check(s) FAILED, ${passed} passed.` : `OK: ${passed} checks passed.`);
  process.exit(failures ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
