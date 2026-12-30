/**
 * Checks the cloud sync, the upload queue and the backup file against an in-memory IndexedDB and a
 * stand-in for Supabase (fakeSupabase.ts), so nothing reaches the real cloud database.
 * Run with: npm run sync:check
 */
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { server, stampText } from './fakeSupabase';
import { getMeta, localDb } from '@/data/localDb';
import { journalRows, loadData, wholeTableQuicker, writeSnapshotIfDue } from '@/data/snapshot';
import { TABLES } from '@/data/schema';
import { PULL_PAGE, checkServer, databaseVersion, fetchRow, pullTable, pushOutbox, refusalText, toDbRow } from '@/data/cloudSync';
import { discardOutboxItem, failedItems, outboxKey, outboxState, queueRows, refetchDone, retryFailed, rowsToRefetch } from '@/data/outbox';
import { compareTimes, dropStoredOnDisk, freshRows, refetchedRows, rowsToRestore, sameTime } from '@/data/remote';
import { PC_CODE_RE, pickPcCode, savePcCode, savedPcCode, usedPcCodes } from '@/data/pcCode';
import { nextDocNumber } from '@/lib/showroom/derive';
import { csvField } from '@/lib/reportExport';
import { createScanGuard } from '@/lib/scanGuard';
import { clearLoginFailures, loginPauseLeft, noteLoginFailure } from '@/lib/loginThrottle';
import { clearSaleDraft, readSaleDraft, writeSaleDraft } from '@/components/showroom/sales/saleDraft';
import { applyRows, openStore } from '@/data/store';
import { backupChunks } from '@/data/backup';
import { emptyData } from '@/data/defaults';
import type { ShowroomData } from '@/types/showroom';

type Row = { id: string } & Record<string, unknown>;

let checks = 0;
function ok(cond: unknown, what: string): asserts cond {
  checks++;
  if (!cond) {
    console.error(`FAILED: ${what}`);
    process.exit(1);
  }
}
const step = (name: string) => console.log(`- ${name}`);

const TODAY = '2026-12-15';
const customer = (id: string, extra: Record<string, unknown> = {}): Row => ({
  id,
  name: `Customer ${id}`,
  phone: '0300',
  createdAt: '2026-12-01T09:00:00.000Z',
  updatedAt: '2026-12-01T09:00:00.000Z',
  ...extra,
});
const queue = (table: string, rows: Row[], pending: Set<string>) =>
  localDb.transaction('rw', localDb.outbox, async () => {
    const keys = await queueRows([[table, rows]], (k) => pending.has(k));
    for (const k of keys) pending.add(k);
  });

// ---------------------------------------------------------------------------
step('upload queue from the earlier version keeps its changes and refusals');
{
  // The database as version 3 wrote it, before localDb opens it.
  const old = new Dexie(localDb.name);
  const stores: Record<string, string> = {};
  for (const t of TABLES) stores[t.name] = t.name === 'attachments' ? 'id, [ownerType+ownerId]' : 'id';
  stores.outbox = '++seq, table, rowId';
  stores.meta = 'key';
  old.version(1).stores(stores);
  const indexed: Record<string, string> = {};
  for (const t of TABLES) if (t.localIndexes?.length) indexed[t.name] = ['id', ...t.localIndexes].join(', ');
  old.version(2).stores(indexed);
  old.version(3).stores({ snapshot: '', journal: '++seq' });
  await old.table('outbox').bulkAdd([
    { table: 'customers', rowId: 'a', row: customer('a'), createdAt: TODAY, attempts: 0 },
    { table: 'customers', rowId: 'b', row: customer('b'), createdAt: TODAY, attempts: 2, failed: true, lastError: 'refused b' },
    { table: 'customers', rowId: 'c', row: customer('c'), createdAt: TODAY, attempts: 1, failed: false },
  ]);
  old.close();

  await localDb.open();
  ok(localDb.verno === 4, `database upgraded to version 4 (is ${localDb.verno})`);
  const all = await localDb.outbox.toArray();
  ok(all.length === 3, 'all 3 queued changes kept');
  ok(all.find((i) => i.rowId === 'b')?.failed === 1, 'refused change still marked refused');
  ok(!('failed' in all.find((i) => i.rowId === 'c')!), 'false refusal mark removed');
  const state = await outboxState();
  ok(state.pending === 2 && state.failed === 1 && state.lastError === 'refused b', `counts from the indexes (${JSON.stringify({ ...state, keys: [...state.keys] })})`);
  ok(state.keys.size === 3 && state.keys.has('customers:b'), 'waiting rows listed');
  await localDb.outbox.clear();
}

// ---------------------------------------------------------------------------
step('saving one row ten times without internet leaves one waiting copy');
{
  const pending = new Set<string>();
  for (let i = 0; i < 10; i++) await queue('customers', [customer('x1', { name: `v${i}` })], pending);
  await queue('customers', [customer('x2'), customer('x2', { name: 'second copy in one save' })], pending);
  const items = await localDb.outbox.toArray();
  ok(items.length === 2, `2 waiting copies (has ${items.length})`);
  ok(items.find((i) => i.rowId === 'x1')?.row.name === 'v9', 'the waiting copy is the last save');
  ok(items.find((i) => i.rowId === 'x2')?.row.name === 'second copy in one save', 'a row saved twice in one go keeps its last copy');
  await localDb.outbox.clear();
}

// ---------------------------------------------------------------------------
step('a save made while an upload is running is uploaded too');
{
  server.reset();
  const pending = new Set<string>();
  await queue('customers', [customer('r1', { name: 'first' })], pending);
  let saved = false;
  server.beforeUpsert = async () => {
    if (saved) return;
    saved = true;
    await queue('customers', [customer('r1', { name: 'second' })], pending);
  };
  const res = await pushOutbox();
  ok(!res.offline && res.failed === 0, 'upload finished');
  ok(server.rows('customers').find((r) => r.id === 'r1')?.name === 'second', 'the cloud has the newer save');
  ok((await localDb.outbox.count()) === 0, 'nothing left waiting');
}

// ---------------------------------------------------------------------------
step('a row saved with a key the queue did not know is still sent as its newest copy');
{
  server.reset();
  await queue('customers', [customer('k1', { name: 'old' })], new Set());
  await queue('customers', [customer('k1', { name: 'new' })], new Set()); // both copies kept
  ok((await localDb.outbox.count()) === 2, 'two copies waiting');
  await pushOutbox();
  ok(server.rows('customers').find((r) => r.id === 'k1')?.name === 'new', 'the newest copy wins');
  ok((await localDb.outbox.count()) === 0, 'both copies done');
}

// ---------------------------------------------------------------------------
step('250 refused changes do not hold back the ones saved after them');
{
  server.reset();
  server.refuse = (_t, r) => (String(r.name).startsWith('bad') ? 'duplicate chassis number' : undefined);
  const pending = new Set<string>();
  await queue('customers', Array.from({ length: 250 }, (_, i) => customer(`bad${i}`, { name: `bad ${i}` })), pending);
  await queue('customers', Array.from({ length: 5 }, (_, i) => customer(`good${i}`, { name: `good ${i}` })), pending);
  let res = await pushOutbox();
  ok(res.failed === 250 && res.pushed === 5, `250 refused, 5 sent (${JSON.stringify(res)})`);
  ok(server.rows('customers').filter((r) => String(r.id).startsWith('good')).length === 5, 'the 5 good changes reached the cloud');
  const state = await outboxState();
  ok(state.pending === 0 && state.failed === 250 && state.lastError === 'duplicate chassis number', 'counts: 0 waiting, 250 refused');
  ok((await failedItems()).length === 250, 'refused changes listed');

  // A new good save after them is sent straight away, without walking the refusals again one by one.
  await queue('customers', [customer('good-late', { name: 'good late' })], pending);
  const before = server.upserts;
  res = await pushOutbox();
  ok(res.pushed === 1 && server.upserts - before === 1, `one request for the new save (${server.upserts - before})`);

  await retryFailed();
  ok((await outboxState()).failed === 0 && (await outboxState()).pending === 250, 'retry puts them back in the queue');
  server.refuse = () => undefined;
  res = await pushOutbox();
  ok(res.pushed === 250 && (await localDb.outbox.count()) === 0, 'sent once the cause is fixed');
}

// ---------------------------------------------------------------------------
step('no internet: the upload stops and keeps everything');
{
  server.reset();
  await queue('customers', [customer('off1')], new Set());
  server.offline = true;
  const res = await pushOutbox();
  ok(res.offline && (await localDb.outbox.count()) === 1, 'kept for later');
  await localDb.outbox.clear();
}

// ---------------------------------------------------------------------------
step('download pages never skip a row, even when rows change while it runs');
{
  server.reset();
  const list = server.rows('customers');
  // 1500 rows saved in one request share one time (more than a page), then 1700 more one by one.
  const batch = server.now();
  for (let i = 0; i < 1500; i++) list.push(toDbRow('customers', customer(`b${String(i).padStart(4, '0')}`, { updatedAt: batch, createdAt: batch })));
  for (let i = 0; i < 1700; i++) {
    const at = server.now();
    list.push(toDbRow('customers', customer(`s${String(i).padStart(4, '0')}`, { updatedAt: at, createdAt: at })));
  }
  const total = list.length;
  // After the first page another PC edits a row that was on it, and a row on a later page.
  server.afterPage = (_t, page) => {
    if (page !== 0) return;
    const at = server.now();
    for (const id of ['b0003', 's0900']) {
      const r = list.find((x) => x.id === id)!;
      r.name = `edited ${id}`;
      r.updated_at = at;
    }
  };
  const { rows, maxUpdatedAt } = await pullTable('customers');
  const ids = new Set(rows.map((r) => r.id as string));
  ok(ids.size === total, `every row downloaded (${ids.size} of ${total})`);
  const store0 = openStore(emptyData(), TODAY);
  const s1 = applyRows(store0, [['customers', rows as Row[]]], TODAY);
  const edited = s1.data.customers.find((c) => c.id === 'b0003');
  ok(edited?.name === 'edited b0003', 'the edited row ends up as its newest copy');
  ok(server.selects >= Math.ceil(total / PULL_PAGE), 'read page by page');

  // ---------------------------------------------------------------------------
  step('a download with nothing new applies nothing; a changed row is applied once');
  server.afterPage = () => {};
  const again = await pullTable('customers', maxUpdatedAt);
  ok(again.rows.length > 0, `the look-back brings rows again (${again.rows.length})`);
  ok(freshRows(s1, 'customers', again.rows as Row[], () => false).length === 0, 'none of them is applied');

  server.clock += 60e6; // a minute later
  const at = server.now();
  for (const id of ['s0001', 's0002', 's1699']) {
    const r = list.find((x) => x.id === id)!;
    r.name = `changed ${id}`;
    r.updated_at = at;
  }
  const third = await pullTable('customers', again.maxUpdatedAt);
  const fresh = freshRows(s1, 'customers', third.rows as Row[], () => false);
  ok(fresh.length === 3 && fresh.every((r) => String(r.name).startsWith('changed')), `exactly the 3 changed rows (${fresh.length})`);
  const withPending = freshRows(s1, 'customers', third.rows as Row[], (k) => k === outboxKey('customers', 's0002'));
  ok(withPending.length === 2 && !withPending.some((r) => r.id === 's0002'), "a row with this device's own unsent change is not overwritten");

  const s2 = applyRows(s1, [['customers', fresh]], TODAY);
  const live = list.filter((x) => ['s0001', 's0002'].includes(x.id as string)).map((x) => ({ ...x, updated_at: String(x.updated_at).replace('T', ' ').replace('+00:00', '+00') }));
  const { fromDbRow } = await import('@/data/cloudSync');
  ok(freshRows(s2, 'customers', live.map((x) => fromDbRow('customers', x)) as Row[], () => false).length === 0, 'the same rows from a live update (other time format) are not applied again');
}

// ---------------------------------------------------------------------------
step('timestamps written in different ways');
{
  ok(sameTime('2026-12-15T10:00:00.1234+00:00', '2026-12-15 10:00:00.1234+00'), 'API and live update format');
  ok(sameTime('2026-12-15T10:00:00.123+00:00', '2026-12-15T10:00:00.123Z'), 'Z and +00:00');
  ok(sameTime('2026-12-15T15:00:00.5+05:00', '2026-12-15T10:00:00.500000+00:00'), 'other time zone, same instant');
  ok(!sameTime('2026-12-15T10:00:00.123456+00:00', '2026-12-15T10:00:00.123457+00:00'), 'one microsecond apart');
  ok(!sameTime(undefined, undefined) && !sameTime('', ''), 'missing times are never the same');
  ok(stampText(1734256800000000) === '2024-12-15T10:00:00+00:00', 'stand-in writes whole seconds like PostgREST');
}

// ---------------------------------------------------------------------------
step('activity log rows already on disk are not written again');
{
  const t = '2026-12-15T10:00:00.5+00:00';
  await localDb.table_('audit_log').bulkPut([{ id: 'l1', at: t, createdAt: t, updatedAt: t }]);
  const rows = [
    { id: 'l1', at: t, createdAt: t, updatedAt: '2026-12-15 10:00:00.5+00' },
    { id: 'l2', at: t, createdAt: t, updatedAt: t },
  ];
  const left = await dropStoredOnDisk('audit_log', rows);
  ok(left.length === 1 && left[0].id === 'l2', 'only the new entry is kept');
  await localDb.table_('audit_log').clear();
}

// ---------------------------------------------------------------------------
step('backup file made in pieces is the same text as before');
{
  const data = emptyData() as unknown as Record<string, Row[]>;
  data.customers = Array.from({ length: 4501 }, (_, i) => customer(`c${i}`, { notes: i % 7 ? undefined : 'quote " and \\ slash, ünïcode' }));
  data.models = [{ id: 'm1', name: 'Model', createdAt: TODAY, updatedAt: TODAY }];
  const audit = Array.from({ length: 2501 }, (_, i) => ({ id: `a${String(i).padStart(5, '0')}`, at: TODAY, createdAt: TODAY, updatedAt: TODAY }));
  const photos = Array.from({ length: 45 }, (_, i) => ({ id: `p${i}`, ownerType: 'customer', ownerId: 'c1', dataUrl: 'data:image/png;base64,' + 'A'.repeat(1000), createdAt: TODAY, updatedAt: TODAY }));
  await localDb.table_('audit_log').bulkPut(audit);
  await localDb.table_('attachments').bulkPut(photos);
  const exportedAt = '2026-12-15T10:00:00.000Z';

  // What the app wrote before, as one string.
  const [attachments, audit_log] = await Promise.all([localDb.table_('attachments').toArray(), localDb.table_('audit_log').toArray()]);
  const expected = JSON.stringify({ app: 'scooter-showroom-pos', version: 1, exportedAt, data: { ...data, audit_log, attachments } });

  const pieces: string[] = [];
  let pauses = 0;
  for await (const p of backupChunks(data as unknown as ShowroomData, async () => void pauses++, exportedAt)) pieces.push(p);
  const text = pieces.join('');
  ok(text === expected, 'same text, character for character');
  ok(pieces.length > 10 && pauses > 5, `made in pieces with pauses (${pieces.length} pieces, ${pauses} pauses)`);
  ok(Math.max(...pieces.map((p) => p.length)) < expected.length / 2, 'no piece holds most of the file');

  const empty: string[] = [];
  await localDb.table_('audit_log').clear();
  await localDb.table_('attachments').clear();
  for await (const p of backupChunks(emptyData(), undefined, exportedAt)) empty.push(p);
  ok(empty.join('') === JSON.stringify({ app: 'scooter-showroom-pos', version: 1, exportedAt, data: { ...emptyData(), audit_log: [], attachments: [] } }), 'empty data too');
}

// ---------------------------------------------------------------------------
// Things that use localStorage get an in-memory one (Node has none).
{
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
}

// ---------------------------------------------------------------------------
step('each PC puts its own letter in document numbers');
{
  const data = emptyData() as unknown as Record<string, Row[]>;
  const sale = (id: string, number: string) => ({ id, number, customerId: 'c', date: TODAY, status: 'paid', lines: [], subtotal: 0, discount: 0, total: 0, createdAt: TODAY, updatedAt: TODAY });
  data.sales = [sale('s1', 'S-00012'), sale('s2', 'S-A00003'), sale('s3', 'S-B00001'), sale('s4', 'S-A00002')];
  const st = openStore(data as unknown as ShowroomData, TODAY);
  const used = usedPcCodes(st.derived.docMax);
  ok(used.has('A') && used.has('B') && used.size === 2, `letters in use found (${[...used].join(',')})`);
  ok(pickPcCode(used, false) === 'C', 'a new PC that has synced takes the first free letter');
  for (let i = 0; i < 50; i++) {
    const c = pickPcCode(used, true, Math.random);
    ok(!used.has(c) && c.length === 1, 'a new PC before its first sync takes a random free letter');
  }
  ok(nextDocNumber(st.derived, 'sales', 'S-A') === 'S-A00004', 'PC A continues its own series');
  ok(nextDocNumber(st.derived, 'sales', 'S-B') === 'S-B00002', 'PC B continues its own series');
  ok(nextDocNumber(st.derived, 'sales', 'S-C') === 'S-C00001', 'a new PC starts its own series');
  ok(nextDocNumber(st.derived, 'sales', 'S-') === 'S-00013', 'the plain series (one PC, local mode) is unchanged');
  ok(savedPcCode() === undefined, 'no letter saved yet');
  savePcCode('B');
  ok(savedPcCode() === 'B', 'letter saved on this PC');
  let refused = false;
  try {
    savePcCode('B1');
  } catch {
    refused = true;
  }
  ok(refused && PC_CODE_RE.test('AB') && !PC_CODE_RE.test('ABC'), 'only one or two letters are accepted');
}

// ---------------------------------------------------------------------------
step('database with showroom_push: a sale goes up in one transaction');
{
  server.reset();
  server.version = 3;
  ok((await checkServer()) === 'ready' && databaseVersion() === 3, 'database version read');
  await localDb.outbox.clear();
  const pending = new Set<string>();
  const saleRows = (n: string, chassis: string): Array<[string, Row[]]> => [
    ['sales', [{ id: `sale-${n}`, number: `S-A0000${n}`, customerId: 'c1', date: TODAY, status: 'paid', lines: [], total: 1000, createdAt: TODAY, updatedAt: TODAY }]],
    ['units', [{ id: `unit-${n}`, chassisNo: chassis, motorNo: `M${n}`, modelId: 'm1', color: 'Red', status: 'sold_paid', createdAt: TODAY, updatedAt: TODAY }]],
    ['payments', [{ id: `pay-${n}`, receiptNo: `R-A0000${n}`, date: TODAY, direction: 'in', partyType: 'customer', partyId: 'c1', kind: 'sale', amount: 1000, createdAt: TODAY, updatedAt: TODAY }]],
  ];
  const queueDoc = (doc: Array<[string, Row[]]>) =>
    localDb.transaction('rw', localDb.outbox, async () => {
      for (const k of await queueRows(doc, (key) => pending.has(key))) pending.add(k);
    });
  await queueDoc(saleRows('1', 'GOOD1'));
  let res = await pushOutbox();
  ok(res.pushed === 3 && server.pushes === 1 && server.upserts === 0, `one call for the whole sale (${server.pushes} push, ${server.upserts} table uploads)`);
  ok(['sales', 'units', 'payments'].every((t) => server.rows(t).length === 1), 'sale, scooter and receipt all in the cloud');

  step('a refused sale is held back whole; the others still go up');
  server.refuse = (t, r) => (t === 'units' && r.chassis_no === 'TAKEN' ? 'duplicate key value violates unique constraint "units_chassis_no_uniq"' : undefined);
  await queueDoc(saleRows('2', 'GOOD2'));
  await queueDoc(saleRows('3', 'TAKEN'));
  await queueDoc(saleRows('4', 'GOOD4'));
  res = await pushOutbox();
  ok(res.pushed === 6 && res.failed === 3, `2 sales sent, 1 held back (${JSON.stringify(res)})`);
  ok(!server.rows('sales').some((r) => r.id === 'sale-3') && !server.rows('payments').some((r) => r.id === 'pay-3'), 'no half of the refused sale reached the cloud');
  ok(server.rows('sales').some((r) => r.id === 'sale-4'), 'the sale after it reached the cloud');
  const held = await failedItems();
  ok(held.length === 3 && held.every((i) => /chassis number is already saved on another PC/.test(i.lastError || '')), `all 3 rows held, with a clear reason (${held[0]?.lastError})`);
  ok(refusalText('new row violates row-level security policy').includes('Admin'), 'permission refusals explained too');

  step('an import of many rows with one bad row: only that row is held back');
  await localDb.outbox.clear();
  pending.clear();
  const many = Array.from({ length: 150 }, (_, i) => ({ id: `imp${i}`, chassisNo: i === 70 ? 'TAKEN' : `IMP${i}`, motorNo: `IM${i}`, modelId: 'm1', color: 'Red', status: 'in_stock', createdAt: TODAY, updatedAt: TODAY }));
  await queueDoc([['units', many]]);
  res = await pushOutbox();
  ok(res.failed === 1 && res.pushed === 149, `149 sent, 1 held (${JSON.stringify(res)})`);
  server.refuse = () => undefined;

  step('a sale split by the page boundary still goes up in one call');
  await localDb.outbox.clear();
  pending.clear();
  for (let i = 0; i < 195; i++) await queueDoc([['customers', [customer(`pc${i}`)]]]);
  const bigDoc: Array<[string, Row[]]> = [['installments', Array.from({ length: 30 }, (_, i) => ({ id: `inst${i}`, saleId: 'sale-x', seq: i + 1, dueDate: TODAY, amount: 100, createdAt: TODAY, updatedAt: TODAY }))]];
  await queueDoc(bigDoc);
  for (let i = 0; i < 50; i++) await queueDoc([['customers', [customer(`pd${i}`)]]]);
  const calls: string[][] = [];
  server.beforeUpsert = async (_name, rows) => void calls.push(rows.map((r) => String(r.id)));
  res = await pushOutbox();
  server.beforeUpsert = async () => {};
  const callOf = (id: string) => calls.findIndex((c) => c.includes(id));
  ok(res.pushed === 275 && calls.length === 2, `275 rows in ${calls.length} calls`);
  ok(Array.from({ length: 30 }, (_, i) => callOf(`inst${i}`)).every((c) => c === 0), 'the 30 rows of the sale on the page boundary went up together');
  ok(callOf('pd0') === 1, 'the rows after it went in the next call');
  ok((await localDb.outbox.count()) === 0, 'nothing left waiting');

  step('an older database (version 2) gets the rows table by table, as before');
  server.version = 2;
  await checkServer();
  await queueDoc(saleRows('5', 'GOOD5'));
  const [p0, u0] = [server.pushes, server.upserts];
  res = await pushOutbox();
  ok(res.pushed === 3 && server.pushes === p0 && server.upserts - u0 === 3, 'three table uploads, no showroom_push call');
}

// ---------------------------------------------------------------------------
step('vendor switch OFF: the upload waits and keeps every change; ON: they go up');
{
  server.reset();
  await localDb.outbox.clear();
  server.version = 3;
  await checkServer();
  const pending = new Set<string>();
  await queue('customers', [customer('k1'), customer('k2')], pending);

  server.switchOn = false;
  let res = await pushOutbox();
  ok(res.offline && res.failed === 0 && res.pushed === 0, 'OFF: the upload stops, as without internet');
  ok(res.lastError === server.switchMessage, `OFF: the vendor's message is the reason given (${res.lastError})`);
  let waiting = await localDb.outbox.toArray();
  ok(waiting.length === 2 && waiting.every((i) => !i.failed), 'OFF: both changes still waiting, none marked refused');

  server.version = 2;
  await checkServer();
  res = await pushOutbox();
  waiting = await localDb.outbox.toArray();
  ok(res.offline && res.failed === 0 && waiting.every((i) => !i.failed), 'OFF: the same on an older database (table by table)');
  server.version = 3;
  await checkServer();

  server.switchOn = true;
  res = await pushOutbox();
  ok(res.pushed === 2 && !res.offline && (await localDb.outbox.count()) === 0, 'ON: both changes go up');
  ok(['k1', 'k2'].every((id) => server.rows('customers').some((r) => r.id === id)), 'ON: both saved in the cloud');

  // A row-level security refusal while the switch is ON (e.g. store settings by a non-admin) is
  // still a refusal; so is one on a database without the switch.
  server.refuse = (table) => (table === 'customers' ? 'new row violates row-level security policy for table "customers"' : undefined);
  await queue('customers', [customer('k3')], new Set());
  res = await pushOutbox();
  ok(res.failed === 1 && !res.offline, 'ON: a real permission refusal is marked refused');
  server.switchInstalled = false;
  await queue('customers', [customer('k4')], new Set());
  res = await pushOutbox();
  ok(res.failed === 1 && !res.offline, 'no switch installed: a permission refusal is marked refused');
  await localDb.outbox.clear();
  server.reset();
}

// ---------------------------------------------------------------------------
step('discarding a refused change brings back the cloud copy');
{
  server.reset();
  await localDb.outbox.clear();
  server.rows('customers').push(toDbRow('customers', customer('dc1', { name: 'Cloud name', updatedAt: server.now() })));
  const data = emptyData() as unknown as Record<string, Row[]>;
  data.customers = [customer('dc1', { name: 'Refused name', updatedAt: '2026-12-15T11:00:00.000Z' }), customer('dc2', { name: 'Never in cloud' })];
  const st = openStore(data as unknown as ShowroomData, TODAY);
  await localDb.outbox.bulkAdd([
    { table: 'customers', rowId: 'dc1', row: data.customers[0], createdAt: TODAY, attempts: 1, failed: 1, lastError: 'x' },
    { table: 'customers', rowId: 'dc2', row: data.customers[1], createdAt: TODAY, attempts: 1, failed: 1, lastError: 'x' },
  ]);
  for (const item of await failedItems()) await discardOutboxItem(item.seq!);
  ok((await localDb.outbox.count()) === 0, 'refused changes dropped');
  const keys = await rowsToRefetch();
  ok(keys.length === 2, 'both rows listed to be read again');

  server.offline = true;
  let got = await refetchedRows(st, keys, () => false, (t, id) => fetchRow(t, id) as Promise<Row | undefined>, '2026-12-16T09:00:00.000Z');
  ok(!!got.error && got.done.length === 0, 'without internet nothing is lost: the list waits for the next sync');
  server.offline = false;
  got = await refetchedRows(st, keys, () => false, (t, id) => fetchRow(t, id) as Promise<Row | undefined>, '2026-12-16T09:00:00.000Z');
  const rows = got.rows.flatMap(([, r]) => r);
  ok(rows.find((r) => r.id === 'dc1')?.name === 'Cloud name', 'the cloud copy replaces the refused one');
  ok(rows.find((r) => r.id === 'dc2')?.isDeleted === true, 'a record the cloud never had is dropped here too');
  const st2 = applyRows(st, got.rows, TODAY);
  ok(st2.data.customers.find((c) => c.id === 'dc1')?.name === 'Cloud name', 'applied on this PC');
  await refetchDone(got.done);
  ok((await rowsToRefetch()).length === 0, 'list cleared');

  const later = await refetchedRows(st, [['customers', 'dc1']], (k) => k === 'customers:dc1', async () => customer('dc1'), TODAY);
  ok(later.rows.length === 0 && later.done.length === 1, 'a record saved again here since is left alone');
}

// ---------------------------------------------------------------------------
step('restoring a backup never undoes later work');
{
  const data = emptyData() as unknown as Record<string, Row[]>;
  data.customers = [
    customer('r1', { name: 'Edited after backup', updatedAt: '2026-12-15T10:00:00.000Z' }),
    customer('r3', { name: 'Old here', updatedAt: '2026-12-01T10:00:00.000Z' }),
    customer('r4', { name: 'Same', updatedAt: '2026-12-10T10:00:00.000Z' }),
  ];
  const st = openStore(data as unknown as ShowroomData, TODAY);
  const backup = [
    customer('r1', { name: 'Backup copy', updatedAt: '2026-12-12T10:00:00.000000+00:00' }),
    customer('r2', { name: 'Lost here' }),
    customer('r3', { name: 'Newer in backup', updatedAt: '2026-12-05 10:00:00+00' }),
    customer('r4', { name: 'Same', updatedAt: '2026-12-10T10:00:00+00:00' }),
  ];
  const picked = await rowsToRestore(st, 'customers', backup, true);
  const ids = picked.rows.map((r) => r.id).sort();
  ok(ids.join() === 'r2,r3', `adds the missing one and the newer one (${ids.join()})`);
  ok(picked.kept === 2, 'keeps the one edited here since and the unchanged one');

  await localDb.table_('audit_log').bulkPut([{ id: 'al1', at: TODAY, createdAt: TODAY, updatedAt: '2026-12-15T10:00:00.000Z' }]);
  const disk = await rowsToRestore(st, 'audit_log', [{ id: 'al1', updatedAt: '2026-12-15T10:00:00.000Z' }, { id: 'al2', updatedAt: TODAY }], false);
  ok(disk.rows.length === 1 && disk.rows[0].id === 'al2' && disk.kept === 1, 'disk-only tables are checked on disk');
  await localDb.table_('audit_log').clear();
  ok(compareTimes('2026-12-15T10:00:00.5Z', '2026-12-15 10:00:00.4+00') === 1 && compareTimes('x', TODAY) === undefined, 'times compared as instants');
}

// ---------------------------------------------------------------------------
step('small guards: CSV, scanner, wrong passwords, unsaved sale');
{
  ok(csvField('=HYPERLINK("x")') === `"'=HYPERLINK(""x"")"`, 'a formula in a note is kept as text');
  ok(csvField('@SUM(A1)') === "'@SUM(A1)" && csvField('+923001234567') === "'+923001234567", '@ and + too');
  ok(csvField(-500) === '-500' && csvField(1200.5) === '1200.5', 'numbers stay numbers');
  ok(csvField('a, b') === '"a, b"' && csvField('plain') === 'plain', 'ordinary text as before');

  const scan = createScanGuard();
  let t = 1000;
  for (const _c of '8960000000035') scan.key((t += 8));
  ok(scan.enter(t + 10), 'a scanner (13 digits 8 ms apart, then Enter) is recognised');
  const person = createScanGuard();
  t = 1000;
  for (const _c of '145000') person.key((t += 140));
  ok(!person.enter(t + 300), 'a person typing a price is not');
  const short = createScanGuard();
  t = 1000;
  for (const _c of '12345') short.key((t += 5));
  ok(!short.enter(t + 5), 'a short fast burst is not a scan');

  clearLoginFailures();
  const now = 1_000_000;
  let pause = 0;
  for (let i = 0; i < 4; i++) pause = noteLoginFailure(now);
  ok(pause === 0 && loginPauseLeft(now) === 0, '4 wrong passwords: no pause yet');
  ok(noteLoginFailure(now) === 60 && loginPauseLeft(now + 1000) === 59, 'the 5th starts a 1 minute pause');
  for (let i = 0; i < 4; i++) noteLoginFailure(now + 61_000);
  ok(noteLoginFailure(now + 61_000) === 120, 'the next 5 pause for 2 minutes');
  clearLoginFailures();
  ok(loginPauseLeft(now + 61_000) === 0, 'a right password clears it');

  writeSaleDraft('u1', { customerId: 'c9', parts: [{ partId: 'p1', qty: 2 }] }, now);
  ok((readSaleDraft('u1', now + 60_000)?.customerId as string) === 'c9', 'the unsaved sale comes back');
  ok(readSaleDraft('u2', now + 60_000) === undefined, 'not for another user');
  ok(readSaleDraft('u1', now + 25 * 3600_000) === undefined, 'not after a day');
  clearSaleDraft();
  ok(readSaleDraft('u1', now) === undefined, 'cleared once saved');
}

// ---------------------------------------------------------------------------
step('quick-start copy: rows saved after it, a few or a whole restore, are all read back');
{
  for (const t of ['customers', 'branches']) await localDb.table_(t).clear();
  await localDb.journal.clear();
  await localDb.snapshot.clear();
  const at = (n: number) => `2026-12-0${n}T09:00:00.000Z`;
  const first = Array.from({ length: 300 }, (_, i) => customer(`qs${i}`));
  await localDb.table_('customers').bulkPut(first);
  await localDb.table_('branches').put({ id: 'qb1', name: 'Main', isActive: true, createdAt: at(1), updatedAt: at(1) });
  const noIdle = async () => {};
  const written = await loadData();
  await writeSnapshotIfDue(() => written, noIdle, () => false);
  ok((await getMeta('snapshot')) && (await localDb.journal.count()) === 0, 'copy written, journal emptied');

  // Saves after the copy, as commit() writes them: 250 customers (most of the table: read whole) and one branch (read by id).
  const changed = [
    ...Array.from({ length: 150 }, (_, i) => customer(`qs${i}`, { name: `Changed ${i}`, updatedAt: at(5) })),
    ...Array.from({ length: 100 }, (_, i) => customer(`qn${i}`, { updatedAt: at(5) })),
  ];
  const branch = { id: 'qb1', name: 'Head office', isActive: true, createdAt: at(1), updatedAt: at(5) };
  await localDb.transaction('rw', [localDb.table_('customers'), localDb.table_('branches'), localDb.journal], async () => {
    await localDb.table_('customers').bulkPut(changed);
    await localDb.table_('branches').put(branch);
    await journalRows([['customers', changed], ['branches', [branch]]]);
  });
  ok(wholeTableQuicker(250, 300) && !wholeTableQuicker(1, 1) && !wholeTableQuicker(250, 100_000), 'which tables are read whole');
  const back = await loadData();
  const byId = new Map(back.customers.map((c) => [c.id, c]));
  ok(back.customers.length === 400 && byId.size === 400, 'every customer once: 300 old + 100 new');
  ok(byId.get('qs0')?.name === 'Changed 0' && byId.get('qs149')?.name === 'Changed 149' && byId.get('qs150')?.name === 'Customer qs150', 'changed ones in their new version');
  ok(byId.has('qn99'), 'new ones there');
  ok(back.branches.length === 1 && back.branches[0].name === 'Head office', 'a table with one change read by id');

  // A restore lands while a copy is being written: once that copy is done, a new one is made.
  const save = async (rows: Row[]) =>
    localDb.transaction('rw', [localDb.table_('customers'), localDb.journal], async () => {
      await localDb.table_('customers').bulkPut(rows);
      await journalRows([['customers', rows]]);
    });
  const many = (prefix: string) => Array.from({ length: 3100 }, (_, i) => customer(`${prefix}${i}`, { updatedAt: at(6) }));
  await save(many('qm'));
  let mem = await loadData();
  const cur = () => mem;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let waiting = false;
  const idle = async () => {
    if (!waiting) {
      waiting = true;
      await gate;
    }
  };
  const writingNow = writeSnapshotIfDue(cur, idle, () => false);
  while (!waiting) await new Promise((r) => setTimeout(r, 1));
  const restored = many('qr');
  await save(restored);
  mem = { ...mem, customers: [...mem.customers, ...(restored as unknown as ShowroomData['customers'])] };
  await writeSnapshotIfDue(cur, idle, () => false); // asked while busy: returns at once
  ok((await localDb.journal.count()) > 3000, 'the busy copy has not cleared the restore yet');
  release();
  await writingNow;
  ok((await localDb.journal.count()) === 0, 'a second copy covered the restore');
  const after = await loadData();
  ok(after.customers.length === 400 + 3100 + 3100 && after.customers.some((c) => c.id === 'qr3099'), 'and it holds every row');

  // Two asks at the same moment write one copy, not two at once.
  await save([customer('qx1')]);
  const gen0 = ((await getMeta<{ gen: number }>('snapshot'))?.gen || 0);
  mem = await loadData();
  await save(many('qy'));
  mem = await loadData();
  await Promise.all([writeSnapshotIfDue(cur, async () => {}, () => false), writeSnapshotIfDue(cur, async () => {}, () => false)]);
  ok(((await getMeta<{ gen: number }>('snapshot'))?.gen || 0) === gen0 + 1, 'one new copy');
  for (const t of ['customers', 'branches']) await localDb.table_(t).clear();
  await localDb.journal.clear();
  await localDb.snapshot.clear();
}

console.log(`\nAll ${checks} checks passed.`);
