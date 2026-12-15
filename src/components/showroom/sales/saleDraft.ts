/**
 * The sale being entered, kept on this PC as it is typed: if the app is reloaded, crashes or the
 * PC restarts before Save, the sale comes back instead of having to be entered again. Kept for a
 * day, per user; cleared when the sale is saved or a new one is started.
 */
const KEY = 'showroom_sale_draft';
const KEEP_MS = 24 * 60 * 60 * 1000;

interface Stored {
  savedAt: number;
  userId: string;
  fields: Record<string, unknown>;
}

export function readSaleDraft(userId: string | undefined, now = Date.now()): Record<string, unknown> | undefined {
  try {
    const d = JSON.parse(localStorage.getItem(KEY) || 'null') as Stored | null;
    if (!d || d.userId !== (userId || '') || now - d.savedAt > KEEP_MS || typeof d.fields !== 'object') return undefined;
    return d.fields;
  } catch {
    return undefined;
  }
}

export function writeSaleDraft(userId: string | undefined, fields: Record<string, unknown>, now = Date.now()): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ savedAt: now, userId: userId || '', fields } satisfies Stored));
  } catch {
    /* storage full: the draft is a convenience only */
  }
}

export function clearSaleDraft(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}
