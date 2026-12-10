import { CLOUD_ENABLED } from '@/data/cloudSync';
import { todayStr } from '@/lib/showroom/format';

/**
 * Backups made by the desktop app when it runs on this computer only (no cloud). The files are
 * written by the Electron side (electron/backup.cjs): one per day, the last 10 days kept.
 */
export const desktopBackup = typeof window !== 'undefined' ? window.posBackup : undefined;

/** The desktop app without the cloud keeps its own daily backups. */
export const AUTO_BACKUP = !CLOUD_ENABLED && !!desktopBackup;

/** Fired on window after a backup file is written, so an open Settings screen shows it. */
export const BACKUP_SAVED_EVENT = 'showroom-backup-saved';

/** Writes today's backup file now (replacing an earlier one from today). */
export async function saveBackupNow(exportBackup: () => Promise<string>): Promise<DesktopBackupStatus> {
  if (!desktopBackup) throw new Error('Automatic backups work in the desktop app only.');
  const status = await desktopBackup.save(todayStr(), await exportBackup());
  window.dispatchEvent(new Event(BACKUP_SAVED_EVENT));
  return status;
}

export function fileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
