import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useShowroom } from '@/contexts/useShowroom';
import { AUTO_BACKUP, desktopBackup, saveBackupNow } from '@/lib/desktopBackup';
import { todayStr } from '@/lib/showroom/format';

const FIRST_CHECK_MS = 20_000;
const CHECK_EVERY_MS = 30 * 60_000;

/**
 * Desktop app on this computer only: writes today's backup file soon after the app opens (when
 * there is none for today yet), then again every half hour while work is being saved.
 * Renders nothing; it is its own component so data changes do not re-draw the layout.
 */
export function AutoBackup() {
  const { ready, data, backupChunks } = useShowroom();
  const changed = useRef(false);
  const seenData = useRef(data);

  // Any saved change (a new copy of the data) makes the next backup due.
  useEffect(() => {
    if (seenData.current !== data) {
      seenData.current = data;
      changed.current = true;
    }
  }, [data]);

  useEffect(() => {
    if (!AUTO_BACKUP || !ready || !desktopBackup) return;
    let warned = false;
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      try {
        if (!changed.current) {
          const status = await desktopBackup.status();
          if (status.backups.some((b) => b.day === todayStr() && !b.label)) return;
        }
        changed.current = false;
        await saveBackupNow(backupChunks);
      } catch (err) {
        changed.current = true;
        if (!warned) {
          warned = true;
          toast.warning(`The automatic backup could not be saved (${(err as Error).message}). See Settings > Backup.`, { duration: 10000 });
        }
      } finally {
        running = false;
      }
    };
    const first = window.setTimeout(() => void run(), FIRST_CHECK_MS);
    const every = window.setInterval(() => void run(), CHECK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [ready, backupChunks]);

  return null;
}
