/**
 * The upload queue (cloud mode): rows saved on this device that the cloud database does not have
 * yet. Each row has at most one waiting copy: saving a row again replaces its waiting copy, so a
 * long time without internet grows the queue by the rows changed, not by the number of saves.
 * The queue is looked up through its indexes and never read whole.
 */
import { newId, nowIso } from '@/lib/showroom/format';
import { localDb, type OutboxItem } from './localDb';

type Row = { id: string } & Record<string, unknown>;

export const outboxKey = (table: string, rowId: string) => `${table}:${rowId}`;

/**
 * Queues rows for upload. Must run inside a write transaction that includes `localDb.outbox`.
 * `mayBeQueued` says which rows may already have a waiting copy; those copies are replaced.
 * Returns the keys (table:id) of the rows queued.
 */
export async function queueRows(changes: Iterable<[string, Row[]]>, mayBeQueued: (key: string) => boolean): Promise<string[]> {
  const createdAt = nowIso();
  const batch = newId();
  const replace: Array<[string, string]> = [];
  const items: OutboxItem[] = [];
  const keys: string[] = [];
  for (const [table, rows] of changes) {
    // A row saved twice in one go is queued once, as its last copy.
    const latest = new Map<string, Row>();
    for (const row of rows) latest.set(row.id, row);
    for (const [id, row] of latest) {
      const key = outboxKey(table, id);
      if (mayBeQueued(key)) replace.push([table, id]);
      items.push({ table, rowId: id, row, createdAt, batch, attempts: 0 });
      keys.push(key);
    }
  }
  if (replace.length) await localDb.outbox.where('[table+rowId]').anyOf(replace).delete();
  if (items.length) await localDb.outbox.bulkAdd(items);
  return keys;
}

export interface OutboxState {
  /** Rows with a waiting copy (table:id). */
  keys: Set<string>;
  pending: number;
  failed: number;
  /** Why the newest refused change was refused. */
  lastError?: string;
}

/** What is waiting, from the indexes only (the saved rows themselves are not read). */
export async function outboxState(): Promise<OutboxState> {
  const [keys, total, failed, lastFailed] = await localDb.transaction('r', localDb.outbox, () =>
    Promise.all([
      localDb.outbox.orderBy('[table+rowId]').uniqueKeys(),
      localDb.outbox.count(),
      localDb.outbox.where('failed').equals(1).count(),
      localDb.outbox.where('failed').equals(1).last(),
    ])
  );
  return {
    keys: new Set((keys as unknown as Array<[string, string]>).map(([table, id]) => outboxKey(table, id))),
    pending: total - failed,
    failed,
    lastError: lastFailed?.lastError,
  };
}

/** Changes the server refused, oldest first. */
export function failedItems(): Promise<OutboxItem[]> {
  return localDb.outbox.where('failed').equals(1).toArray();
}

/** Puts the refused changes back in the queue (after the cause was fixed on the server). */
export async function retryFailed(): Promise<void> {
  await localDb.outbox
    .where('failed')
    .equals(1)
    .modify((item) => {
      delete item.failed;
    });
}

const REFETCH_KEY = 'refetch';

/**
 * Drops a change the server will never accept. The row is listed to be read again from the cloud
 * (see `rowsToRefetch`): downloads only bring rows changed since the last one, so the cloud's copy
 * would otherwise never come back and this PC would keep the refused version for good.
 */
export async function discardOutboxItem(seq: number): Promise<void> {
  await localDb.transaction('rw', localDb.outbox, localDb.meta, async () => {
    const item = await localDb.outbox.get(seq);
    if (!item) return;
    await localDb.outbox.delete(seq);
    const list = ((await localDb.meta.get(REFETCH_KEY))?.value as string[] | undefined) || [];
    const key = outboxKey(item.table, item.rowId);
    if (!list.includes(key)) await localDb.meta.put({ key: REFETCH_KEY, value: [...list, key] });
  });
}

/** Rows whose refused change was dropped, still to be read again from the cloud: [table, id]. */
export async function rowsToRefetch(): Promise<Array<[string, string]>> {
  const list = ((await localDb.meta.get(REFETCH_KEY))?.value as string[] | undefined) || [];
  return list.map((key) => {
    const at = key.indexOf(':');
    return [key.slice(0, at), key.slice(at + 1)];
  });
}

/** Takes rows off the refetch list once they were read again. */
export async function refetchDone(done: Array<[string, string]>): Promise<void> {
  if (!done.length) return;
  const gone = new Set(done.map(([t, id]) => outboxKey(t, id)));
  await localDb.transaction('rw', localDb.meta, async () => {
    const list = ((await localDb.meta.get(REFETCH_KEY))?.value as string[] | undefined) || [];
    await localDb.meta.put({ key: REFETCH_KEY, value: list.filter((k) => !gone.has(k)) });
  });
}
