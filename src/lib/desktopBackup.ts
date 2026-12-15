import { todayStr } from '@/lib/showroom/format';

/**
 * Backups made by the desktop app, in local and in cloud mode. The files are written by the
 * Electron side (electron/backup.cjs): one per day, the last 10 files kept.
 */
export const desktopBackup = typeof window !== 'undefined' ? window.posBackup : undefined;

/** The desktop app keeps its own daily backups, with the cloud too (Supabase backs up only on paid plans). */
export const AUTO_BACKUP = !!desktopBackup;

/** Fired on window after a backup file is written, so an open Settings screen shows it. */
export const BACKUP_SAVED_EVENT = 'showroom-backup-saved';

/** Pieces are gathered up to about this many characters before each one is sent to the file. */
const SEND_CHARS = 4_000_000;

/**
 * Writes today's backup file now (replacing an earlier one from today). The backup is sent to the
 * file a piece at a time as it is made, so it is never held as one large text.
 */
export async function saveBackupNow(backupChunks: () => AsyncIterable<string>, label?: string): Promise<DesktopBackupStatus> {
  if (!desktopBackup) throw new Error('Automatic backups work in the desktop app only.');
  const job = await desktopBackup.begin(todayStr(), label);
  let status: DesktopBackupStatus;
  try {
    let buffer: string[] = [];
    let size = 0;
    for await (const piece of backupChunks()) {
      buffer.push(piece);
      size += piece.length;
      if (size >= SEND_CHARS) {
        await desktopBackup.append(job, buffer.join(''));
        buffer = [];
        size = 0;
      }
    }
    if (buffer.length) await desktopBackup.append(job, buffer.join(''));
    status = await desktopBackup.finish(job);
  } catch (err) {
    await desktopBackup.cancel(job).catch(() => undefined);
    throw err;
  }
  window.dispatchEvent(new Event(BACKUP_SAVED_EVENT));
  return status;
}

export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
