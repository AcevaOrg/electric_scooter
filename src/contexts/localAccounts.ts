import type { Role } from '@/types/showroom';

/**
 * Sign-ins of the desktop app when it runs on this computer only (no cloud). They are kept in this
 * computer's storage; passwords and the owner's recovery key are saved as salted PBKDF2 hashes,
 * never as text.
 */
export interface LocalAccount {
  email: string;
  fullName: string;
  role: Role;
  branchId?: string;
  /** PBKDF2-SHA256 of the password, and its salt (both base64). */
  hash?: string;
  salt?: string;
  /** Older builds kept the password itself. It is replaced by a hash at the next sign-in. */
  password?: string;
}

const ACCOUNTS_KEY = 'showroom_local_users';
const RECOVERY_KEY = 'showroom_local_recovery';
const ROUNDS = 150_000;

export function normalizeRole(role: string | null | undefined): Role {
  const normalized = (role || '').trim().toLowerCase();
  if (normalized === 'admin') return 'admin';
  if (normalized === 'manager') return 'manager';
  return 'salesperson';
}

export const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function readLocalAccounts(): LocalAccount[] {
  try {
    const raw = localStorage.getItem(ACCOUNTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw) as LocalAccount[];
    if (!Array.isArray(list)) return [];
    return list.filter((a) => a && typeof a.email === 'string').map((a) => ({ ...a, role: normalizeRole(a.role) }));
  } catch {
    return [];
  }
}

export function saveLocalAccounts(list: LocalAccount[]) {
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(list));
}

export function findAccount(list: LocalAccount[], email: string): LocalAccount | undefined {
  return list.find((a) => sameEmail(a.email, email));
}

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** Web Crypto is there in the desktop app and on localhost; a plain http:// address on another device has none. */
const canHash = () => typeof crypto !== 'undefined' && !!crypto.subtle;

async function pbkdf2(secret: string, salt: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: enc.encode(salt), iterations: ROUNDS }, key, 256);
  return toBase64(new Uint8Array(bits));
}

/** The account with a new password (hashed whenever this device can). */
export async function withPassword(account: LocalAccount, password: string): Promise<LocalAccount> {
  const { password: _oldPassword, hash: _oldHash, salt: _oldSalt, ...rest } = account;
  if (!canHash()) return { ...rest, password };
  const salt = toBase64(randomBytes(16));
  return { ...rest, salt, hash: await pbkdf2(password, salt) };
}

export async function passwordMatches(account: LocalAccount, password: string): Promise<boolean> {
  if (account.hash && account.salt) return canHash() && (await pbkdf2(password, account.salt)) === account.hash;
  return typeof account.password === 'string' && account.password === password;
}

/** An account saved by an older build, whose password should now be stored as a hash. */
export const needsRehash = (account: LocalAccount) => !account.hash && canHash();

// ------------------------------------------------------------------
// Recovery key: lets the owner set a new password when it is forgotten.
// ------------------------------------------------------------------

/** No I, O, 0 or 1, so the key cannot be misread when it is copied by hand. */
const KEY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** 16 characters (80 random bits) shown as XXXX-XXXX-XXXX-XXXX. */
export function makeRecoveryKey(): string {
  const chars = Array.from(randomBytes(16), (b) => KEY_ALPHABET[b % KEY_ALPHABET.length]);
  return [0, 4, 8, 12].map((i) => chars.slice(i, i + 4).join('')).join('-');
}

const normalizeKey = (key: string) => key.toUpperCase().replace(/[^A-Z0-9]/g, '');

export async function saveRecoveryKey(key: string): Promise<void> {
  if (!canHash()) {
    localStorage.setItem(RECOVERY_KEY, JSON.stringify({ key: normalizeKey(key) }));
    return;
  }
  const salt = toBase64(randomBytes(16));
  localStorage.setItem(RECOVERY_KEY, JSON.stringify({ salt, hash: await pbkdf2(normalizeKey(key), salt) }));
}

export async function recoveryKeyMatches(key: string): Promise<boolean> {
  try {
    const saved = JSON.parse(localStorage.getItem(RECOVERY_KEY) || 'null') as { salt?: string; hash?: string; key?: string } | null;
    if (!saved) return false;
    if (saved.hash && saved.salt) return canHash() && (await pbkdf2(normalizeKey(key), saved.salt)) === saved.hash;
    return typeof saved.key === 'string' && saved.key === normalizeKey(key);
  } catch {
    return false;
  }
}
