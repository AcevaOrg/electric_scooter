/**
 * Rows downloaded from the cloud (a pull or a live update): which of them this device has to apply.
 *
 * The server stamps `updated_at` on every save, so a row this device already holds with the same
 * stamp is unchanged and is skipped. Every pull looks back a few seconds and live updates repeat
 * what a pull brings, so most downloaded rows are ones the device already has; applying them
 * anyway would redraw every screen and rewrite them on disk each time.
 */
import { localDb } from './localDb';
import { outboxKey } from './outbox';
import { rowOf, type Store } from './store';

type Row = { id: string } & Record<string, unknown>;

const TIME_RE = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6})\d*)?(Z|[+-]\d{2}(?::?\d{2})?)?$/;

/** A timestamp as "seconds.microseconds" since 1970, whichever way it was written. */
function timeKey(text: string): string | undefined {
  const m = TIME_RE.exec(text.trim());
  if (!m) return undefined;
  let zone = m[4] || 'Z';
  if (/^[+-]\d{2}$/.test(zone)) zone += ':00';
  else if (/^[+-]\d{4}$/.test(zone)) zone = `${zone.slice(0, 3)}:${zone.slice(3)}`;
  const ms = Date.parse(`${m[1]}T${m[2]}${zone}`);
  if (Number.isNaN(ms)) return undefined;
  return `${ms / 1000}.${(m[3] || '').padEnd(6, '0')}`;
}

/** Which timestamp is later: -1, 0 or 1; undefined when either cannot be read. */
export function compareTimes(a: unknown, b: unknown): -1 | 0 | 1 | undefined {
  if (typeof a !== 'string' || typeof b !== 'string') return undefined;
  const x = timeKey(a);
  const y = timeKey(b);
  if (x === undefined || y === undefined) return undefined;
  const [xs, xu] = x.split('.').map(Number);
  const [ys, yu] = y.split('.').map(Number);
  return xs !== ys ? (xs < ys ? -1 : 1) : xu !== yu ? (xu < yu ? -1 : 1) : 0;
}

/**
 * Whether two timestamps are the same instant. The database API and live updates write them
 * differently (e.g. "2026-12-15T10:00:00.1234+00:00" and "2026-12-15 10:00:00.1234+00").
 */
export function sameTime(a: unknown, b: unknown): boolean {
  if (a === b) return typeof a === 'string' && a !== '';
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = timeKey(a);
  return x !== undefined && x === timeKey(b);
}

/**
 * The downloaded rows of one table to apply: not those this device has its own unsent change to,
 * not those it holds in memory unchanged. A row listed more than once keeps its last copy.
 * Tables kept on disk only are checked by `dropStoredOnDisk` instead.
 */
export function freshRows(store: Store, table: string, rows: Row[], pending: (key: string) => boolean, diskOnly = false): Row[] {
  const latest = new Map<string, Row>();
  for (const r of rows) if (r && r.id && !pending(outboxKey(table, r.id))) latest.set(r.id, r);
  const list = [...latest.values()];
  if (diskOnly) return list;
  return list.filter((r) => !sameTime(rowOf(store, table, r.id)?.updatedAt, r.updatedAt));
}

/**
 * Rows whose refused change was dropped, read again from the cloud: the cloud's copy, or, when the
 * cloud never had the row, this PC's copy marked deleted (it exists nowhere else). Rows saved again
 * on this PC since are left alone (that newer save goes up instead). Stops at the first read that
 * fails (no internet); `done` lists the rows dealt with.
 */
export async function refetchedRows(
  store: Store,
  keys: Array<[string, string]>,
  pending: (key: string) => boolean,
  fetchRow: (table: string, id: string) => Promise<Row | undefined>,
  now: string
): Promise<{ rows: Array<[string, Row[]]>; done: Array<[string, string]>; error?: unknown }> {
  const byTable = new Map<string, Row[]>();
  const done: Array<[string, string]> = [];
  for (const [table, id] of keys) {
    if (!pending(outboxKey(table, id))) {
      let row: Row | undefined;
      try {
        row = await fetchRow(table, id);
      } catch (error) {
        return { rows: [...byTable], done, error };
      }
      if (!row) {
        const local = rowOf(store, table, id) || ((await localDb.table_(table).get(id)) as Row | undefined);
        row = local && !local.isDeleted ? { ...local, isDeleted: true, updatedAt: now } : undefined;
      }
      if (row) {
        if (!byTable.has(table)) byTable.set(table, []);
        byTable.get(table)!.push(row);
      }
    }
    done.push([table, id]);
  }
  return { rows: [...byTable], done };
}

/**
 * The rows of a backup to restore: those this PC does not have, and those the backup has in a
 * newer version. A record changed here after the backup was made keeps its newer version, so a
 * restore never undoes later work (a scooter sold since does not go back into stock).
 * `kept` counts the rows left as they are here.
 */
export async function rowsToRestore(store: Store, table: string, rows: Row[], inMemory: boolean): Promise<{ rows: Row[]; kept: number }> {
  const list = rows.filter((r) => r && typeof r.id === 'string' && r.id);
  const here = inMemory ? list.map((r) => rowOf(store, table, r.id)) : ((await localDb.table_(table).bulkGet(list.map((r) => r.id))) as Array<Row | undefined>);
  const out: Row[] = [];
  let kept = 0;
  list.forEach((r, i) => {
    const local = here[i];
    if (!local) return void out.push(r);
    if (compareTimes(r.updatedAt, local.updatedAt) === 1) out.push(r);
    else kept++;
  });
  return { rows: out, kept };
}

/** Drops rows a disk-only table (the activity log) already has unchanged. */
export async function dropStoredOnDisk(table: string, rows: Row[]): Promise<Row[]> {
  if (!rows.length) return rows;
  const have = await localDb.table_(table).bulkGet(rows.map((r) => r.id));
  return rows.filter((r, i) => !sameTime(have[i]?.updatedAt, r.updatedAt));
}
