/**
 * Screen lock: after some minutes without use the app covers itself and asks the signed-in
 * person's password again, so nobody can use a PC left signed in at the counter. It works without
 * internet: in cloud mode the password is checked against a hash kept on this PC from the last
 * sign-in (the password itself is never stored).
 */
import { findAccount, passwordMatches, readLocalAccounts, withPassword, type LocalAccount } from '@/contexts/localAccounts';

const MINUTES_KEY = 'showroom_lock_minutes';
const LOCKED_KEY = 'showroom_locked';
const UNLOCK_KEY = 'showroom_unlock';
export const DEFAULT_LOCK_MINUTES = 15;
/** Fired on window when the lock time changes, so the lock picks it up at once. */
export const LOCK_CHANGED_EVENT = 'showroom-lock-changed';

/** Minutes without use before the screen locks on this PC (0 = never). */
export function lockMinutes(): number {
  const v = localStorage.getItem(MINUTES_KEY);
  const n = v === null ? DEFAULT_LOCK_MINUTES : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DEFAULT_LOCK_MINUTES;
}

export function setLockMinutes(minutes: number): void {
  localStorage.setItem(MINUTES_KEY, String(Math.max(0, Math.floor(minutes || 0))));
  window.dispatchEvent(new Event(LOCK_CHANGED_EVENT));
}

/** The user the screen is locked for (kept across a reload, so reloading does not unlock it). */
export function lockedFor(): string | null {
  return localStorage.getItem(LOCKED_KEY);
}

export function setLockedFor(userId: string | null): void {
  if (userId) localStorage.setItem(LOCKED_KEY, userId);
  else localStorage.removeItem(LOCKED_KEY);
}

type Hashes = Record<string, Pick<LocalAccount, 'hash' | 'salt'>>;

function readHashes(): Hashes {
  try {
    return JSON.parse(localStorage.getItem(UNLOCK_KEY) || '{}') as Hashes;
  } catch {
    return {};
  }
}

/** Cloud mode: keeps a hash of the password just used to sign in, to unlock without internet. */
export async function rememberUnlock(userId: string, password: string): Promise<void> {
  const { hash, salt } = await withPassword({ email: '', fullName: '', role: 'salesperson' }, password);
  if (!hash || !salt) return;
  const all = readHashes();
  all[userId] = { hash, salt };
  localStorage.setItem(UNLOCK_KEY, JSON.stringify(all));
}

/**
 * Whether `password` is the signed-in person's. Local mode checks the account on this PC; cloud
 * mode the hash kept from the last sign-in. `undefined`: cannot be checked on this PC (cloud
 * account that has not signed in here since this feature came): the person signs in again.
 */
export async function unlockMatches(local: boolean, userId: string, email: string, password: string): Promise<boolean | undefined> {
  if (local) {
    const account = findAccount(readLocalAccounts(), email);
    return !!account && (await passwordMatches(account, password));
  }
  const saved = readHashes()[userId];
  if (!saved?.hash || !saved.salt) return undefined;
  return passwordMatches({ email, fullName: '', role: 'salesperson', ...saved }, password);
}
