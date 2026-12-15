/**
 * The backup file: all data, the activity log and every photo, as one JSON text
 * `{"app":"scooter-showroom-pos","version":1,"exportedAt":…,"data":{…}}`.
 *
 * It is made in pieces, with a pause for the screen between them, and never as one string: years
 * of data with photos can be hundreds of megabytes, which froze the app while it was built and
 * can pass the largest string the browser allows. The text is the same as before, so old and new
 * backups restore the same way.
 */
import type { ShowroomData } from '@/types/showroom';
import { localDb } from './localDb';

type Row = { id: string } & Record<string, unknown>;

export const BACKUP_APP = 'scooter-showroom-pos';

/** Rows per piece for the tables held in memory. */
const ROWS_PER_PIECE = 2000;
/** Rows read from disk at a time (photos are large, the activity log is not). */
const DISK_PAGE: Record<string, number> = { attachments: 20, audit_log: 2000 };
/** Tables kept on disk only, written after the ones in memory. */
const DISK_TABLES = ['audit_log', 'attachments'] as const;

/**
 * The backup text in pieces. `data` is the in-memory data at the moment the backup starts (saves
 * made while it runs replace the tables, never change these arrays). `pause` is awaited between
 * pieces so the screen stays responsive.
 */
export async function* backupChunks(data: ShowroomData, pause: () => Promise<void> = async () => {}, exportedAt = new Date().toISOString()): AsyncGenerator<string> {
  yield `{"app":${JSON.stringify(BACKUP_APP)},"version":1,"exportedAt":${JSON.stringify(exportedAt)},"data":{`;
  let firstTable = true;
  const open = (table: string) => {
    const text = `${firstTable ? '' : ','}${JSON.stringify(table)}:[`;
    firstTable = false;
    return text;
  };

  const tables = data as unknown as Record<string, Row[]>;
  for (const table of Object.keys(tables)) {
    if ((DISK_TABLES as readonly string[]).includes(table)) continue;
    const rows = tables[table] || [];
    let text = open(table);
    for (let i = 0; i < rows.length; i += ROWS_PER_PIECE) {
      const part = rows.slice(i, i + ROWS_PER_PIECE).map((r) => JSON.stringify(r)).join(',');
      text += (i ? ',' : '') + part;
      yield text;
      text = '';
      await pause();
    }
    yield `${text}]`;
  }

  for (const table of DISK_TABLES) {
    yield open(table);
    const store = localDb.table_(table);
    let after: string | undefined;
    let first = true;
    for (;;) {
      const page = await (after === undefined ? store.orderBy(':id') : store.where(':id').above(after)).limit(DISK_PAGE[table]).toArray();
      if (!page.length) break;
      yield (first ? '' : ',') + page.map((r) => JSON.stringify(r)).join(',');
      first = false;
      after = page[page.length - 1].id;
      await pause();
    }
    yield ']';
  }
  yield '}}';
}

/** The whole backup as a file to download (built from the pieces, not one long string). */
export async function backupBlob(chunks: AsyncIterable<string>): Promise<Blob> {
  const parts: string[] = [];
  for await (const part of chunks) parts.push(part);
  return new Blob(parts, { type: 'application/json' });
}
