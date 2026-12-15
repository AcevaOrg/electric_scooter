/**
 * Each PC's letter in document numbers (cloud mode only): one PC numbers its sales S-A00001,
 * S-A00002 ..., another S-B00001 .... Numbers are the highest one this PC knows plus one, so two
 * PCs saving between syncs would otherwise give two documents the same number. Local mode (one
 * PC) keeps the plain numbers (S-00001).
 *
 * The letter is kept on this PC. A new PC picks one no other PC's documents use yet; the Admin
 * can change it in Settings.
 */

const KEY = 'showroom_pc_code';

/** One or two capital letters (no digits: the number after it is read up to the first letter). */
export const PC_CODE_RE = /^[A-Z]{1,2}$/;

export function savedPcCode(): string | undefined {
  try {
    const v = localStorage.getItem(KEY) || '';
    return PC_CODE_RE.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function savePcCode(code: string): void {
  if (!PC_CODE_RE.test(code)) throw new Error('The PC letter must be one or two letters, A to Z.');
  localStorage.setItem(KEY, code);
}

/**
 * Letters other PCs already use, read from the highest numbers known per prefix
 * (keys like "sales:S-B" in the derived numbers map).
 */
export function usedPcCodes(docMax: Map<string, number>): Set<string> {
  const used = new Set<string>();
  for (const key of docMax.keys()) {
    const m = /^[a-z_]+:[A-Z]+-([A-Z]{1,2})$/.exec(key);
    if (m) used.add(m[1]);
  }
  return used;
}

const CANDIDATES: string[] = (() => {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  return [...letters, ...letters.flatMap((a) => letters.map((b) => a + b))];
})();

/**
 * A letter no other PC uses. `beforeFirstSync`: this PC has not seen the others' documents yet, so
 * a random free letter is taken (two new PCs then rarely pick the same one); otherwise the first
 * free letter (A, B, C ...).
 */
export function pickPcCode(used: Set<string>, beforeFirstSync: boolean, random: () => number = Math.random): string {
  const free = CANDIDATES.filter((c) => !used.has(c));
  if (!beforeFirstSync) return free[0];
  const single = free.filter((c) => c.length === 1);
  const pool = single.length ? single : free;
  return pool[Math.floor(random() * pool.length)];
}
