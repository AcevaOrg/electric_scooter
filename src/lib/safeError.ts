// ============================================================
// Error text that is safe to put on screen.
// Some Supabase messages carry the cloud project's ID (the sign-in lock is named
// "lock:sb-<project id>-auth-token"), and that ID must never show in the app or on a printout.
// ============================================================

const AUTH_LOCK_ERROR = /lock:sb-|navigatorlock|another request stole it|was not released within/i;

/**
 * The Supabase client's sign-in lock was busy or taken over (for example by another tab of the
 * app). The request was not sent, so trying again is safe.
 */
export function isAuthLockError(text: string): boolean {
  return AUTH_LOCK_ERROR.test(text);
}

export const AUTH_BUSY_TEXT = 'The app was busy signing in. Please try again.';

/** The message with anything that names the cloud project taken out. */
export function safeErrorText(text: string): string {
  if (!text) return text;
  if (isAuthLockError(text)) return AUTH_BUSY_TEXT;
  return text
    .replace(/https?:\/\/[a-z0-9-]+\.supabase\.(co|in)[^\s"')]*/gi, 'the cloud server')
    .replace(/\b[a-z0-9-]+\.supabase\.(co|in)\b/gi, 'the cloud server')
    .replace(/sb-[a-z0-9]+-auth-token/gi, 'the sign-in token');
}
