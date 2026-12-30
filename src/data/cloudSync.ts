import { supabase } from '@/lib/supabase';
import { TABLE_BY_NAME, toColumn, MIN_SCHEMA_VERSION, PUSH_FUNCTION_VERSION } from './schema';
import { localDb, type OutboxItem } from './localDb';
import { checkAppSwitch } from '@/lib/appControl';
import { isAuthLockError, safeErrorText } from '@/lib/safeError';

/** The cloud database is used only when the Supabase URL is set in .env. */
export const CLOUD_ENABLED = !!import.meta.env.VITE_SUPABASE_URL && !!import.meta.env.VITE_SUPABASE_ANON_KEY;

type Row = Record<string, unknown>;

/** App row (camelCase) -> database row (snake_case), only the columns the table has. */
export function toDbRow(table: string, row: Row): Row {
  const def = TABLE_BY_NAME[table];
  const out: Row = {};
  for (const col of def.columns) {
    const v = row[col.field];
    const empty = v === undefined || (v === '' && col.type !== 'text');
    out[toColumn(col.field)] = empty ? null : v;
  }
  return out;
}

/** Database row (snake_case) -> app row (camelCase). Nulls are dropped so optional fields stay optional. */
export function fromDbRow(table: string, dbRow: Row): Row {
  const def = TABLE_BY_NAME[table];
  const out: Row = {};
  for (const col of def.columns) {
    let v = dbRow[toColumn(col.field)];
    if (v === null || v === undefined) continue;
    if ((col.type === 'numeric' || col.type === 'integer') && typeof v === 'string') v = Number(v);
    out[col.field] = v;
  }
  return out;
}

function rawErrorText(error: unknown): string {
  if (!error) return 'Unknown error';
  if (typeof error === 'string') return error;
  const e = error as { message?: string; details?: string; hint?: string; code?: string };
  return [e.message, e.details, e.hint].filter(Boolean).join(' ') || JSON.stringify(error);
}

/** The error as text that is safe to show (never names the cloud project). */
export function errorText(error: unknown): string {
  return safeErrorText(rawErrorText(error));
}

/** Network trouble (worth retrying) rather than the server refusing the change. */
export function isTransientError(error: unknown): boolean {
  const raw = rawErrorText(error);
  const text = raw.toLowerCase();
  const code = (error as { code?: string })?.code || '';
  return (
    /failed to fetch|network|timed out|timeout|abort|load failed|econn|socket|503|502|504|gateway/.test(text) ||
    code === 'PGRST301' || // JWT expired: the session refreshes and the retry succeeds
    // The sign-in lock was busy (another tab of the app): the request was never sent. Without
    // this, a busy lock made the app say "Setup needed" or mark changes as refused.
    isAuthLockError(raw)
  );
}

/**
 * Why the upload has to stop and keep the queue as it is, or null when the change was truly
 * refused: no internet, or the vendor has turned the system off (the database then refuses every
 * row; they go up as they are once it is on again, instead of being marked failed).
 */
async function waitReason(error: unknown): Promise<string | null> {
  if (isTransientError(error)) return errorText(error);
  if (/row-level security|permission denied/i.test(errorText(error))) {
    const control = await checkAppSwitch();
    if (!control.enabled) return control.message;
  }
  return null;
}

export type ServerState = 'ready' | 'needs-setup' | 'unreachable';

/** The database's version, as last read by checkServer (0 until then). */
let serverVersion = 0;
export const databaseVersion = () => serverVersion;

/** Is the database set up (SHOWROOM_SETUP.sql run) and reachable? */
export async function checkServer(): Promise<ServerState> {
  const { data, error } = await supabase.rpc('showroom_schema_version');
  if (error) {
    if (isTransientError(error)) return 'unreachable';
    return 'needs-setup';
  }
  serverVersion = Number(data) || 0;
  return serverVersion >= MIN_SCHEMA_VERSION ? 'ready' : 'needs-setup';
}

const PUSH_BATCH = 200;
/** Rows saved together up to this many are one document (a sale ...), uploaded whole or held back whole. */
const DOCUMENT_ROWS = 100;

export interface PushResult {
  pushed: number;
  failed: number;
  /** Stopped early because the network or server was unavailable. */
  offline: boolean;
  lastError?: string;
}

async function upsertRows(table: string, rows: Row[]) {
  const def = TABLE_BY_NAME[table];
  const dbRows = rows.map((r) => toDbRow(table, r));
  return supabase
    .from(table)
    .upsert(dbRows, def.insertOnly ? { onConflict: 'id', ignoreDuplicates: true } : { onConflict: 'id' });
}

/** Queue entries per table, then per row (oldest first). */
function byTableAndRow(items: OutboxItem[]): Map<string, Map<string, OutboxItem[]>> {
  const byTable = new Map<string, Map<string, OutboxItem[]>>();
  for (const item of items) {
    if (!byTable.has(item.table)) byTable.set(item.table, new Map());
    const rows = byTable.get(item.table)!;
    if (!rows.has(item.rowId)) rows.set(item.rowId, []);
    rows.get(item.rowId)!.push(item);
  }
  return byTable;
}

/** What another PC already used, by the database rule that refused the row. */
const CLASHES: Array<[RegExp, string]> = [
  [/units_chassis_no_uniq/, 'This chassis number is already saved on another PC.'],
  [/units_motor_no_uniq/, 'This motor number is already saved on another PC.'],
  [/parts_sku_uniq/, 'This SKU is already used by a part saved on another PC.'],
];

/**
 * The reason a change was refused, in words the shop understands, with what to do about it.
 * Unknown reasons are kept as the database gave them.
 */
export function refusalText(message: string): string {
  for (const [re, what] of CLASHES) {
    if (re.test(message)) return `${what} Correct it on this PC and press Retry all, or Discard to keep the other PC's record.`;
  }
  if (/row-level security|permission denied/i.test(message)) {
    return 'Your login is not allowed to make this change in the cloud (for example store settings are Admin only). Ask the Admin.';
  }
  return safeErrorText(message);
}

async function markFailed(items: OutboxItem[], rawMessage: string) {
  const message = refusalText(rawMessage);
  await localDb.outbox.bulkUpdate(items.map((i) => ({ key: i.seq!, changes: { failed: 1 as const, attempts: i.attempts + 1, lastError: message } })));
}

const rowCount = (items: OutboxItem[]) => new Set(items.map((i) => `${i.table}:${i.rowId}`)).size;

/** Sends entries through showroom_push: all of them in one transaction, newest copy of each row. */
function pushWhole(items: OutboxItem[]) {
  const changes = [...byTableAndRow(items)].map(([table, rows]) => ({
    table,
    rows: [...rows.values()].map((g) => toDbRow(table, g[g.length - 1].row)),
  }));
  return supabase.rpc('showroom_push', { changes });
}

/**
 * Uploads waiting changes, oldest first. Only the newest copy of each row is sent. A change the
 * server refuses (e.g. a chassis number another PC already used) is marked failed and kept, so
 * nothing is lost and the user can see why.
 *
 * On a database with showroom_push, the rows saved together (a sale with its scooter, payments
 * and installments) go in one transaction: another PC never sees half a sale, and a refused sale
 * is held back whole. Older databases get the rows table by table, as before.
 */
export async function pushOutbox(): Promise<PushResult> {
  const result: PushResult = { pushed: 0, failed: 0, offline: false };
  const whole = serverVersion >= PUSH_FUNCTION_VERSION;
  // Walks the queue in order, stepping over refused changes, so they never hold back the ones
  // saved after them.
  let after = 0;
  for (;;) {
    let items = await localDb.outbox
      .where('seq')
      .above(after)
      .filter((i) => !i.failed)
      .limit(PUSH_BATCH)
      .toArray();
    if (items.length === 0) break;
    // The last document read may go on past the page: its rows have the next numbers. A large one
    // (an import, a restore) is not a document and may be split.
    const tail = items[items.length - 1];
    if (whole && tail.batch) {
      const more = await localDb.outbox
        .where('seq')
        .above(tail.seq!)
        .until((i) => i.batch !== tail.batch)
        .filter((i) => !i.failed)
        .limit(DOCUMENT_ROWS + 1)
        .toArray();
      if (more.length <= DOCUMENT_ROWS) items = items.concat(more);
    }
    after = items[items.length - 1].seq!;
    const stop = whole ? await sendWhole(items, result) : await sendByTable(items, result);
    if (stop) return result;
  }
  return result;
}

/** Returns true when the upload has to stop (no internet). */
async function sendWhole(items: OutboxItem[], result: PushResult): Promise<boolean> {
  const { error } = await pushWhole(items);
  if (!error) {
    await localDb.outbox.bulkDelete(items.map((i) => i.seq!));
    result.pushed += rowCount(items);
    return false;
  }
  const wait = await waitReason(error);
  if (wait) {
    result.offline = true;
    result.lastError = wait;
    return true;
  }
  // Something was refused: send each document on its own, so only the refused one is held back.
  const docs = new Map<string, OutboxItem[]>();
  for (const i of items) {
    const key = i.batch || `seq:${i.seq}`;
    if (!docs.has(key)) docs.set(key, []);
    docs.get(key)!.push(i);
  }
  for (const doc of docs.values()) {
    // Many rows saved in one go (an import) are not one document: find the refused row instead.
    if (rowCount(doc) > DOCUMENT_ROWS) {
      if (await sendByTable(doc, result)) return true;
      continue;
    }
    const single = await pushWhole(doc);
    const singleWait = single.error ? await waitReason(single.error) : null;
    if (!single.error) {
      await localDb.outbox.bulkDelete(doc.map((i) => i.seq!));
      result.pushed += rowCount(doc);
    } else if (singleWait) {
      result.offline = true;
      result.lastError = singleWait;
      return true;
    } else {
      const message = errorText(single.error);
      await markFailed(doc, message);
      result.failed += rowCount(doc);
      result.lastError = refusalText(message);
    }
  }
  return false;
}

/** Table by table (databases without showroom_push). Returns true when the upload has to stop. */
async function sendByTable(items: OutboxItem[], result: PushResult): Promise<boolean> {
  const byTable = byTableAndRow(items);
  for (const [table, rowsById] of byTable) {
    const groups = [...rowsById.values()];
    const latest = groups.map((g) => g[g.length - 1].row);
    const { error } = await upsertRows(table, latest);
    if (!error) {
      await localDb.outbox.bulkDelete(groups.flat().map((i) => i.seq!));
      result.pushed += groups.length;
      continue;
    }
    const wait = await waitReason(error);
    if (wait) {
      result.offline = true;
      result.lastError = wait;
      return true;
    }
    // The batch was refused: send rows one at a time so only the bad one is held back.
    for (const g of groups) {
      const row = g[g.length - 1].row;
      const single = await upsertRows(table, [row]);
      const singleWait = single.error ? await waitReason(single.error) : null;
      if (!single.error) {
        await localDb.outbox.bulkDelete(g.map((i) => i.seq!));
        result.pushed += 1;
      } else if (singleWait) {
        result.offline = true;
        result.lastError = singleWait;
        return true;
      } else {
        const message = errorText(single.error);
        await markFailed(g, message);
        result.failed += 1;
        result.lastError = refusalText(message);
      }
    }
  }
  return false;
}

/** One row as the cloud database has it now (undefined when it has none). */
export async function fetchRow(table: string, id: string): Promise<Row | undefined> {
  const { data, error } = await supabase.from(table).select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  return data ? fromDbRow(table, data as Row) : undefined;
}

export const PULL_PAGE = 1000;

/** A value inside a PostgREST filter, quoted so the dots, colons and plus signs of a timestamp stay part of it. */
const quoted = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Downloads rows changed since `since` (server time). Returns app rows and the newest updatedAt. */
export async function pullTable(table: string, since?: string): Promise<{ rows: Row[]; maxUpdatedAt?: string }> {
  const rows: Row[] = [];
  let maxUpdatedAt = since;
  // Look back a little: rows saved in the same second on another PC are not missed.
  const from = since ? new Date(new Date(since).getTime() - 5000).toISOString() : undefined;
  // Each page starts after the last row of the one before (its time, then its id), not after a
  // number of rows: a row saved on another PC while this runs moves to the end, where it is read,
  // instead of shifting every later row back by one so that one of them is skipped.
  let last: { at: string; id: string } | undefined;
  for (;;) {
    let query = supabase.from(table).select('*');
    if (from) query = query.gt('updated_at', from);
    if (last) {
      const at = quoted(last.at);
      query = query.or(`updated_at.gt.${at},and(updated_at.eq.${at},id.gt.${quoted(last.id)})`);
    }
    const { data, error } = await query.order('updated_at', { ascending: true }).order('id', { ascending: true }).limit(PULL_PAGE);
    if (error) throw error;
    const page = (data || []) as Row[];
    for (const dbRow of page) {
      const row = fromDbRow(table, dbRow);
      rows.push(row);
      const u = String(row.updatedAt || '');
      if (!maxUpdatedAt || u > maxUpdatedAt) maxUpdatedAt = u;
    }
    if (page.length < PULL_PAGE) break;
    const end = page[page.length - 1];
    last = { at: String(end.updated_at), id: String(end.id) };
  }
  return { rows, maxUpdatedAt };
}

/** Photos and documents of one record, from the cloud. */
export async function pullAttachments(ownerType: string, ownerId: string): Promise<Row[]> {
  const { data, error } = await supabase
    .from('attachments')
    .select('*')
    .eq('owner_type', ownerType)
    .eq('owner_id', ownerId);
  if (error) throw error;
  return (data || []).map((r) => fromDbRow('attachments', r as Row));
}
