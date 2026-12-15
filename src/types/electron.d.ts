export {};

declare global {
  interface Window {
    /** Present only inside the Electron desktop app: backup files on this computer (see electron/backup.cjs). */
    posBackup?: {
      status(): Promise<DesktopBackupStatus>;
      /** Starts today's file (or a labelled copy, e.g. "before-restore"); returns the number the pieces are sent with. */
      begin(day: string, label?: string): Promise<number>;
      append(id: number, text: string): Promise<void>;
      /** Puts the finished file in place of the day's file. */
      finish(id: number): Promise<DesktopBackupStatus>;
      cancel(id: number): Promise<void>;
      openFolder(): Promise<void>;
      /** Asks for a folder; null when the person cancels. */
      chooseFolder(): Promise<DesktopBackupStatus | null>;
    };
  }

  interface DesktopBackupFile {
    name: string;
    /** yyyy-mm-dd */
    day: string;
    /** Set on a copy taken for a reason, e.g. "before-restore". */
    label?: string;
    size: number;
    savedAt: string;
  }

  interface DesktopBackupStatus {
    folder: string;
    isDefault: boolean;
    /** Newest first. */
    backups: DesktopBackupFile[];
  }
}
