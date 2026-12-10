export {};

declare global {
  interface Window {
    /** Present only inside the Electron desktop app: backup files on this computer (see electron/backup.cjs). */
    posBackup?: {
      status(): Promise<DesktopBackupStatus>;
      save(day: string, text: string): Promise<DesktopBackupStatus>;
      openFolder(): Promise<void>;
      /** Asks for a folder; null when the person cancels. */
      chooseFolder(): Promise<DesktopBackupStatus | null>;
    };
  }

  interface DesktopBackupFile {
    name: string;
    /** yyyy-mm-dd */
    day: string;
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
