/**
 * Wrong passwords on this PC: after 5 in a row, sign-in pauses for a minute (then 2, 4 ... up to
 * 15 minutes), so a password cannot be guessed at the counter by trying one after another.
 */
const KEY = 'showroom_login_failures';
const FREE_TRIES = 5;
const FIRST_PAUSE_MS = 60_000;
const MAX_PAUSE_MS = 15 * 60_000;

interface Failures {
  count: number;
  until: number;
}

function read(): Failures {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || '{}') as Partial<Failures>;
    return { count: Number(v.count) || 0, until: Number(v.until) || 0 };
  } catch {
    return { count: 0, until: 0 };
  }
}

/** Seconds left before the next try is allowed (0 = allowed now). */
export function loginPauseLeft(now = Date.now()): number {
  return Math.max(0, Math.ceil((read().until - now) / 1000));
}

/** Notes a wrong password; returns the pause (seconds) that starts now, 0 if none. */
export function noteLoginFailure(now = Date.now()): number {
  const f = read();
  const count = f.count + 1;
  let until = f.until;
  if (count >= FREE_TRIES && count % FREE_TRIES === 0) {
    const pause = Math.min(MAX_PAUSE_MS, FIRST_PAUSE_MS * 2 ** (count / FREE_TRIES - 1));
    until = now + pause;
  }
  localStorage.setItem(KEY, JSON.stringify({ count, until }));
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function clearLoginFailures(): void {
  localStorage.removeItem(KEY);
}
