import React, { useState, useEffect, useMemo, useRef, ReactNode, useCallback } from 'react';
import type { Role, StaffUser } from '@/types/showroom';
import { permissionsFor, type Permissions } from '@/lib/showroom/permissions';
import { createClient, type User as SupabaseAuthUser } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { toast } from 'sonner';
import { AuthContext } from './AuthContextValue';
import { rememberUnlock, setLockedFor, unlockMatches } from '@/lib/screenLock';
import { checkAppSwitch, onAppSwitch, SWITCH_ENABLED } from '@/lib/appControl';
import { safeErrorText } from '@/lib/safeError';
import {
  findAccount,
  makeRecoveryKey,
  needsRehash,
  normalizeRole,
  passwordMatches,
  readLocalAccounts,
  recoveryKeyMatches,
  sameEmail,
  saveLocalAccounts,
  saveRecoveryKey,
  withPassword,
  type LocalAccount,
} from './localAccounts';

type User = StaffUser;
type UserRole = Role;

export interface UserCredentials {
  email: string;
  password: string;
  fullName: string;
  role: UserRole;
  branchId?: string;
}

export interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<boolean>;
  logout: () => void;
  isAdmin: boolean;
  /** What the signed-in user may do (see lib/showroom/permissions.ts). */
  can: Permissions;
  /** Changes the signed-in user's own name, email (local mode only) or password. */
  updateCredentials: (
    oldEmail: string,
    newCredentials: Partial<UserCredentials>,
    currentPassword?: string
  ) => Promise<boolean>;
  getUsers: () => ManagedUser[];
  createUser: (credentials: Omit<UserCredentials, 'role'> & { role?: UserRole }) => Promise<boolean>;
  deleteUser: (email: string) => Promise<boolean>;
  setUserRole: (email: string, role: UserRole) => Promise<boolean>;
  setUserPassword: (email: string, password: string) => Promise<boolean>;
  setUserBranch: (email: string, branchId: string) => Promise<boolean>;
  /** Email addresses can only be changed in local mode (in Supabase a change needs email confirmation). */
  canChangeEmail: boolean;
  resetPassword: (email: string) => Promise<boolean>;
  /** The app runs on this computer only (no cloud): sign-ins are kept here. */
  localMode: boolean;
  /** Local mode on a computer with no account yet: the owner's account has to be made first. */
  needsSetup: boolean;
  /** First start on this computer: makes the owner's (Admin) account. Returns the recovery key to write down. */
  setupOwner: (input: { fullName: string; email: string; password: string }) => Promise<string | null>;
  /** Local mode: sets a forgotten password with the recovery key made when the computer was set up. */
  recoverPassword: (email: string, recoveryKey: string, newPassword: string) => Promise<boolean>;
  /** Local mode, Admin only: replaces the recovery key (the old one stops working). */
  newRecoveryKey: () => Promise<string | null>;
  /** Set while the vendor has turned the system off: the text to show on the sign-in screen. */
  appBlockedMessage: string | null;
  /**
   * Reads the vendor's ON / OFF switch again (a reading younger than `maxAgeMs` is reused).
   * Returns true when the system may run.
   */
  refreshAppStatus: (maxAgeMs?: number) => Promise<boolean>;
}

export interface ManagedUser extends UserCredentials {
  /** Supabase auth user id (not set in local mode). */
  id?: string;
}

// Staff accounts are created, deleted and changed by the "manage-users" Edge Function, which holds
// the service-role key on the server and only acts for admins.
async function callManageUsers(body: Record<string, unknown>): Promise<{ ok: boolean; error?: string }> {
  const { error } = await supabase.functions.invoke('manage-users', { body });
  if (!error) return { ok: true };

  let message = error.message;
  const response = (error as { context?: Response }).context;
  if (response && typeof response.json === 'function') {
    if (response.status === 404) {
      return { ok: false, error: 'User management is not set up yet: deploy the "manage-users" Edge Function in Supabase.' };
    }
    try {
      const detail = await response.json();
      message = detail?.error || detail?.message || message;
    } catch {
      /* not JSON */
    }
  } else if (/failed to send|fetch|network|timed out|abort/i.test(message)) {
    message = 'No connection to the server. Adding or changing users needs internet.';
  }
  return { ok: false, error: safeErrorText(message) };
}

// ============================================================
// Local mode: the app runs on this computer only.
// On whenever VITE_SUPABASE_URL is not set; the Windows desktop build (vite --mode desktop) always
// is. The first start asks for the owner's account; accounts live in localAccounts.ts.
// ============================================================
const IS_LOCAL_MODE = !import.meta.env.VITE_SUPABASE_URL;
const LOCAL_SESSION_KEY = 'showroom_local_session';

/** What screens see of a local account (never its password hash). */
function toManagedUser(account: LocalAccount): ManagedUser {
  return { email: account.email, password: '', fullName: account.fullName, role: account.role, branchId: account.branchId };
}

function localUserFrom(account: LocalAccount): User {
  return { id: `local-${account.email}`, email: account.email, fullName: account.fullName, role: account.role, branchId: account.branchId };
}

function localAccountsAsUsers(): ManagedUser[] {
  return readLocalAccounts().map(toManagedUser);
}

// ============================================================
// A sign-in lasts one run of the app
// Every start of the app opens on the sign-in screen, whoever used it last. Who signed in is
// noted in sessionStorage: the window keeps it through a reload (Ctrl+R, the reload after a page
// error) but it is empty again once the app is closed or the PC restarts.
// ============================================================
const RUN_KEY = 'showroom_signed_in_run';

function signedInThisRun(): string | null {
  try {
    return sessionStorage.getItem(RUN_KEY);
  } catch {
    return null;
  }
}

function markSignedInThisRun(userId: string | null) {
  try {
    if (userId) sessionStorage.setItem(RUN_KEY, userId);
    else sessionStorage.removeItem(RUN_KEY);
  } catch { /* blocked: a reload asks to sign in again */ }
}

function saveLocalSession(user: User) {
  try {
    sessionStorage.setItem(LOCAL_SESSION_KEY, JSON.stringify(user));
  } catch { /* blocked: a reload asks to sign in again */ }
}

function readLocalSession(): User | null {
  try {
    const raw = sessionStorage.getItem(LOCAL_SESSION_KEY);
    return raw ? (JSON.parse(raw) as User) : null;
  } catch {
    return null;
  }
}

function clearLocalSession() {
  try {
    sessionStorage.removeItem(LOCAL_SESSION_KEY);
    // Older builds kept it in localStorage, so the app reopened signed in after a restart.
    localStorage.removeItem(LOCAL_SESSION_KEY);
  } catch { /* ignore */ }
}

// ============================================================
// Saved profile
// The last person who signed in (and did not sign out) is remembered on this PC, so they can sign
// in again with their password when there is no internet. It never opens the app by itself.
// ============================================================
const CACHED_PROFILE_KEY = 'showroom_cached_profile_v1';

function readCachedProfile(): User | null {
  try {
    const raw = localStorage.getItem(CACHED_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.id && parsed.email && parsed.role ? (parsed as User) : null;
  } catch {
    return null;
  }
}

function writeCachedProfile(user: User) {
  try {
    localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(user));
  } catch { /* storage full or blocked: the app still works for this run */ }
}

function clearCachedProfile() {
  try {
    localStorage.removeItem(CACHED_PROFILE_KEY);
  } catch { /* ignore */ }
}

function cachedRoleFor(userId: string): UserRole | null {
  const cached = readCachedProfile();
  return cached && cached.id === userId ? cached.role : null;
}

/** The user whose Supabase session is saved on this PC, read straight from storage (works offline). */
function storedSessionUserId(): string | null {
  try {
    const key = Object.keys(localStorage).find((k) => k.startsWith('sb-') && k.endsWith('-auth-token'));
    if (!key) return null;
    const saved = JSON.parse(localStorage.getItem(key) || 'null');
    return typeof saved?.user?.id === 'string' ? saved.user.id : null;
  } catch {
    return null;
  }
}

/** Removes the Supabase session from this PC (signOut cannot do it while offline). */
function clearStoredSupabaseSession() {
  try {
    Object.keys(localStorage)
      .filter((key) => key.startsWith('sb-') && key.endsWith('-auth-token'))
      .forEach((key) => localStorage.removeItem(key));
  } catch { /* ignore */ }
}

function isNetworkLikeError(err: unknown): boolean {
  const name = (err as { name?: string } | null)?.name ?? '';
  const status = (err as { status?: number } | null)?.status;
  const message = (err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err ?? '')).toLowerCase();
  return (
    name === 'AuthRetryableFetchError' ||
    status === 0 ||
    message.includes('failed to fetch') ||
    message.includes('networkerror') ||
    message.includes('network request failed') ||
    message.includes('load failed') ||
    message.includes('timed out') ||
    message.includes('name_not_resolved') ||
    message.includes('err_internet_disconnected')
  );
}

// ============================================================
// Supabase helpers (used only when Supabase is configured)
// ============================================================

/** The vendor's switch, read again. What it says is acted on by the switch listener in AuthProvider. */
async function refreshAppStatus(maxAgeMs = 0): Promise<boolean> {
  return (await checkAppSwitch(maxAgeMs)).enabled;
}

function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number, timeoutMessage: string): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
    }),
  ]);
}

const SESSION_REQUEST_TIMEOUT_MS = 8000;
const PROFILE_REQUEST_TIMEOUT_MS = 10000;

type UserRoleRow = {
  role?: string | null;
  branch_id?: string | null;
  full_name?: string | null;
  fullName?: string | null;
  name?: string | null;
  email?: string | null;
  user_id?: string | null;
  userId?: string | null;
};

const normalizeUserRole = normalizeRole;

function resolveDisplayName(row: UserRoleRow | null, fallbackEmail: string): string {
  return row?.full_name || row?.fullName || row?.name || fallbackEmail.split('@')[0];
}

function resolveDisplayNameFromAuthUser(authUser: SupabaseAuthUser | null, fallbackEmail: string): string {
  const metadata = authUser?.user_metadata || {};
  return (
    metadata.full_name ||
    metadata.fullName ||
    metadata.name ||
    metadata.display_name ||
    fallbackEmail.split('@')[0]
  );
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [dbUsers, setDbUsers] = useState<ManagedUser[]>([]);
  const hasLoggedProfileTimeout = useRef(false);
  const currentUserRef = useRef<User | null>(null);
  const [appBlockedMessage, setAppBlockedMessage] = useState<string | null>(null);

  // ----------------------------------------------------------
  // LOCAL MODE: simple credential check against localStorage
  // ----------------------------------------------------------
  useEffect(() => {
    currentUserRef.current = user;
  }, [user]);

  const fetchAllUsers = useCallback(async () => {
    if (IS_LOCAL_MODE) return;
    try {
      const { data } = await supabase.from('user_roles').select('user_id, email, role, full_name, branch_id');
      if (data) {
        const next: ManagedUser[] = data.map((d) => ({
          id: d.user_id,
          email: d.email,
          password: '***',
          fullName: d.full_name,
          role: normalizeUserRole(d.role),
          branchId: d.branch_id || undefined,
        }));
        // The list is re-read on every token refresh: keep the same one when nothing changed, so the app is not re-drawn.
        setDbUsers((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      }
    } catch (err) {
      console.error('Failed to fetch all users:', err);
    }
  }, []);

  const applyUser = useCallback((next: User) => {
    // The profile is re-read on every token refresh and tab focus. When nothing changed the same
    // object is kept, so the app is not re-drawn and cloud sync is not restarted.
    setUser((prev) =>
      prev &&
      prev.id === next.id &&
      prev.email === next.email &&
      prev.fullName === next.fullName &&
      prev.role === next.role &&
      prev.branchId === next.branchId
        ? prev
        : next
    );
    writeCachedProfile(next);
  }, []);

  /**
   * The vendor has turned the system off: ends this PC's session and says why. The saved profile
   * goes too, so the app cannot reopen signed in without internet. Data on this PC, including
   * changes still waiting to upload, is kept for when the system is turned on again.
   */
  const blockSession = useCallback((message: string) => {
    setAppBlockedMessage(message);
    toast.error(message, { id: 'app-blocked', duration: 10000 });
    setLockedFor(null);
    markSignedInThisRun(null);
    clearCachedProfile();
    currentUserRef.current = null;
    setUser(null);
    setIsLoading(false);
    // Deferred: signing out from inside an onAuthStateChange callback can deadlock the Supabase client.
    window.setTimeout(() => {
      supabase.auth
        .signOut()
        .catch(() => undefined)
        .finally(() => clearStoredSupabaseSession());
    }, 0);
  }, []);

  /**
   * Loads the role of a signed-in login. Returns false when the login is not showroom staff, or
   * when the vendor has turned the system off (then it signs out again).
   */
  const loadUserProfile = useCallback(async (userId: string, email: string, authUser: SupabaseAuthUser | null = null): Promise<boolean> => {
    // Every way in (sign-in, reopening the app, token refresh) comes through here, and the switch
    // is read before the user is set, so a blocked login never gets into the app even briefly.
    const control = await checkAppSwitch(5000);
    if (!control.enabled) {
      blockSession(control.message);
      return false;
    }
    setAppBlockedMessage(null);

    let isStaff = true;
    try {
      // Falls back to the role saved at the last successful sign-in, so an admin who is offline
      // is not demoted to salesperson just because the role lookup could not reach the server.
      const lastKnownRoleForThisUser: UserRole | null =
        currentUserRef.current?.id === userId ? currentUserRef.current.role : cachedRoleFor(userId);

      // Primary lookup by authenticated user id
      const { data: roleByUserId, error: byUserIdError } = await withTimeout(
        supabase.from('user_roles').select('*').eq('user_id', userId).maybeSingle(),
        PROFILE_REQUEST_TIMEOUT_MS,
        'User role query by user_id timed out'
      );

      if (byUserIdError) {
        const message = (byUserIdError.message || '').toLowerCase();
        const isSchemaOrServerIssue =
          message.includes('schema cache') ||
          message.includes('could not find the table') ||
          message.includes('relation') ||
          !!byUserIdError.code?.startsWith('5');

        if (isSchemaOrServerIssue) {
          console.warn('User roles table is unavailable. Falling back to salesperson role.');
          toast.warning('User roles table not found. Defaulting to Salesperson. Run SHOWROOM_SETUP.sql in Supabase.');
        } else {
          console.error('Failed to fetch user role by user_id:', byUserIdError);
          toast.warning('Could not load your role. Defaulting to Salesperson. Check the user_roles row for this login.');
        }

        applyUser({
          id: userId,
          email,
          fullName: resolveDisplayNameFromAuthUser(authUser, email),
          role: lastKnownRoleForThisUser ?? 'salesperson',
        });
        return true;
      }

      let resolvedRoleRow: UserRoleRow | null = (roleByUserId as UserRoleRow | null) || null;

      if (!resolvedRoleRow) {
        const { data: roleByEmail, error: byEmailError } = await withTimeout(
          supabase.from('user_roles').select('*').eq('email', email).maybeSingle(),
          PROFILE_REQUEST_TIMEOUT_MS,
          'User role query by email timed out'
        );

        if (byEmailError) {
          const message = (byEmailError.message || '').toLowerCase();
          const isSchemaOrServerIssue =
            message.includes('schema cache') ||
            message.includes('could not find the table') ||
            message.includes('relation') ||
            !!byEmailError.code?.startsWith('5');

          if (isSchemaOrServerIssue) {
            console.warn('User roles table is unavailable. Falling back to salesperson role.');
            toast.warning('User roles table not found. Defaulting to Salesperson. Run SHOWROOM_SETUP.sql in Supabase.');
          } else {
            console.error('Failed to fetch user role by email fallback:', byEmailError);
            toast.warning('Could not load your role. Defaulting to Salesperson. Check the user_roles row for this login.');
          }

          applyUser({
            id: userId,
            email,
            fullName: resolveDisplayNameFromAuthUser(authUser, email),
            role: lastKnownRoleForThisUser ?? 'salesperson',
          });
          return true;
        }

        resolvedRoleRow = (roleByEmail as UserRoleRow | null) || null;
      }


      if (resolvedRoleRow) {
        const resolvedRole = normalizeUserRole(resolvedRoleRow.role);
        applyUser({
          id: userId,
          email,
          fullName: resolveDisplayName(resolvedRoleRow, email),
          role: resolvedRole,
          branchId: resolvedRoleRow.branch_id || undefined,
        });
        // Every role needs the staff list (salesperson names on sales and reports).
        void fetchAllUsers();
      } else {
        // A login without a role is not showroom staff (e.g. someone who signed up on their own).
        // The database would show them nothing anyway; keep them out of the app with a clear message.
        console.warn('No role row found in user_roles for this login.');
        isStaff = false;
        toast.error(`${email} has no role in this showroom. Ask the Admin to add you in Settings > Users.`, { duration: 8000 });
        markSignedInThisRun(null);
        clearCachedProfile();
        clearStoredSupabaseSession();
        setUser(null);
        void supabase.auth.signOut();
      }
    } catch (err) {
      const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
      if (message.includes('timed out')) {
        if (!hasLoggedProfileTimeout.current) {
          console.warn('User profile fetch timed out. Using fallback role.');
          hasLoggedProfileTimeout.current = true;
        }
      } else {
        console.error("Failed to load user profile:", err);
      }
      // Fallback if request fails (e.g., DNS error after successfully caching session)
      applyUser({
        id: userId,
        email: email,
        fullName: resolveDisplayNameFromAuthUser(authUser, email),
        role: (currentUserRef.current?.id === userId ? currentUserRef.current.role : cachedRoleFor(userId)) ?? 'salesperson',
      });
    } finally {
      setIsLoading(false);
    }
    return isStaff;
  }, [fetchAllUsers, applyUser, blockSession]);

  // ----------------------------------------------------------
  // Vendor ON / OFF switch: read again while the app is open, so people already signed in are
  // signed out about a minute after the vendor turns the system off, and the sign-in screen's
  // notice goes away once it is turned on again. Any reading (also the one cloud sync makes)
  // is acted on here.
  // ----------------------------------------------------------
  useEffect(() => {
    if (!SWITCH_ENABLED) return;
    const stop = onAppSwitch((state) => {
      if (state.enabled) setAppBlockedMessage(null);
      else if (currentUserRef.current) blockSession(state.message);
      else setAppBlockedMessage(state.message);
    });
    // Focus and visibility come in bursts (every switch between windows): they share recent readings.
    const onFocus = () => void checkAppSwitch(15000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    const interval = window.setInterval(() => void checkAppSwitch(), 60000);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stop();
      window.clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [blockSession]);

  useEffect(() => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      setDbUsers(accounts.map(toManagedUser));

      // A start of the app opens on the sign-in screen. A reload during this run goes back in as
      // the person who signed in, as long as their account still exists (with its current name,
      // role and branch).
      try {
        localStorage.removeItem(LOCAL_SESSION_KEY); // left by an older build
      } catch { /* ignore */ }
      const saved = readLocalSession();
      const account = saved ? findAccount(accounts, saved.email || '') : undefined;
      if (account) setUser(localUserFrom(account));
      else if (saved) clearLocalSession();

      setIsLoading(false);
      return;
    }

    // A start of the app opens on the sign-in screen: a session saved from an earlier run stays on
    // this PC (so its owner can sign in again without internet, see login) but lets nobody in by
    // itself. Only a reload during this run goes straight back in, from the saved profile (works
    // offline); the checks below confirm it.
    const cached = readCachedProfile();
    const resuming = !!cached && cached.id === signedInThisRun();
    if (!resuming) markSignedInThisRun(null);
    if (cached && resuming) setUser(cached);
    setIsLoading(false);

    const endSession = () => {
      markSignedInThisRun(null);
      clearCachedProfile();
      clearStoredSupabaseSession();
      setUser(null);
      setIsLoading(false);
    };

    const checkSession = async () => {
      try {
        const { data: { session }, error } = await withTimeout(
          supabase.auth.getSession(),
          SESSION_REQUEST_TIMEOUT_MS,
          'Auth session request timed out'
        );

        if (error) {
          if (isNetworkLikeError(error) || !navigator.onLine) {
            // Can't reach the server: stay signed in from the saved profile.
            setIsLoading(false);
            return;
          }
          // The server rejected the stored session (e.g. revoked): sign out for real.
          console.error('Auth session error:', error);
          endSession();
          return;
        }

        if (session?.user && session.user.id !== cached?.id) {
          // The saved session belongs to someone else now (signed in from another window).
          markSignedInThisRun(null);
          setUser(null);
          setIsLoading(false);
        } else if (session?.user) {
          await loadUserProfile(session.user.id, session.user.email!, session.user);
        } else if (cached && !navigator.onLine) {
          setIsLoading(false);
        } else {
          endSession();
        }
      } catch (err) {
        // Timeout or no connection: keep working from the saved profile.
        const message = err instanceof Error ? err.message : String(err);
        console.warn('Could not verify the session (offline?):', message);
        setIsLoading(false);
      }
    };

    if (resuming) void checkSession();

    // Never wait for a Supabase call inside this callback. The client runs it while it holds its
    // sign-in lock (on start-up and at every token refresh), and every query asks for that same
    // lock first: awaiting one here stalled sign-in until the query timed out (8-28 s), and another
    // tab of the app then broke the lock, so whatever was running failed with "Lock ... was
    // released because another request stole it" (and the cloud check read as "Setup needed").
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') return;

      if (session?.user) {
        // A session saved from an earlier run (the client refreshes it at start-up) signs nobody
        // in: only signing in on this run does, and login() loads that profile itself.
        const runUser = signedInThisRun();
        if (!runUser) return;
        if (runUser !== session.user.id) {
          // Someone else signed in from another window of the app: this one goes back to sign-in.
          markSignedInThisRun(null);
          setUser(null);
          setIsLoading(false);
          return;
        }

        const existingUser = currentUserRef.current;

        // Only trigger global loading if we don't have a user yet, or if the user changed.
        // This prevents the "blank screen" blink on tab focus/background refresh.
        const isNewUserOrLogin = !existingUser || existingUser.id !== session.user.id;

        if (isNewUserOrLogin) {
          setIsLoading(true);
        }

        const authUser = session.user;
        // Runs once the callback has returned and the lock is free.
        window.setTimeout(() => void loadUserProfile(authUser.id, authUser.email!, authUser), 0);
      } else {
        markSignedInThisRun(null);
        clearCachedProfile();
        setUser(null);
        setIsLoading(false);
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, [loadUserProfile]);

  // ----------------------------------------------------------
  // Login
  // ----------------------------------------------------------
  const login = async (email: string, password: string): Promise<boolean> => {
    // LOCAL MODE: checked on this computer in a moment, so the screen is not switched to "loading".
    // (The sign-in screen shows the "not correct" message itself.)
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      const account = findAccount(accounts, email);
      if (!account || !(await passwordMatches(account, password))) return false;
      if (needsRehash(account)) {
        // Saved by an older build with the password as text: keep only a hash from now on.
        const upgraded = await withPassword(account, password);
        saveLocalAccounts(accounts.map((a) => (a === account ? upgraded : a)));
      }
      const localUser = localUserFrom(account);
      // The password was just typed: a screen lock left over from an earlier run goes.
      setLockedFor(null);
      setUser(localUser);
      saveLocalSession(localUser);
      return true;
    }

    // SUPABASE MODE
    setIsLoading(true);
    try {
      // Signing in needs internet, except for the case in resumeOffline. (Auto refresh is stopped after an offline sign-out.)
      void supabase.auth.startAutoRefresh();
      const { data, error } = await supabase.auth.signInWithPassword({ email, password });

      if (error) {
        if (isNetworkLikeError(error)) return await resumeOffline(email, password);
        toast.error(safeErrorText(error.message));
        return false;
      }

      if (data?.user) {
        // Marked before the profile loads, so the token refreshes that follow are accepted.
        markSignedInThisRun(data.user.id);
        setLockedFor(null);
        const isStaff = await loadUserProfile(data.user.id, data.user.email || email, data.user);
        if (!isStaff) {
          markSignedInThisRun(null);
          return false;
        }
        // Lets the screen lock check this password later without internet (a hash, see screenLock.ts).
        void rememberUnlock(data.user.id, password).catch(() => undefined);
      } else {
        toast.error('Login succeeded but no user session was returned.');
        return false;
      }

      return true;
    } catch (err) {
      const rawMessage =
        err instanceof Error ? err.message : typeof err === 'string' ? err : JSON.stringify(err);
      const message = rawMessage.toLowerCase();
      const isNetworkError =
        message.includes('failed to fetch') ||
        message.includes('networkerror') ||
        message.includes('err_name_not_resolved') ||
        message.includes('name_not_resolved');

      if (isNetworkError) return await resumeOffline(email, password);
      toast.error('Login failed. Please try again.');
      return false;
    } finally {
      setIsLoading(false);
    }
  };

  /**
   * Sign-in without internet. Only the person whose session is still saved on this PC (the last one
   * who signed in and did not sign out) can come back in: their password is checked against the
   * hash kept from their last online sign-in, and their changes upload once the internet is back.
   * Anyone else has to wait for the internet.
   */
  const resumeOffline = async (email: string, password: string): Promise<boolean> => {
    const cached = readCachedProfile();
    if (cached && sameEmail(cached.email, email) && storedSessionUserId() === cached.id) {
      const matches = await unlockMatches(false, cached.id, cached.email, password);
      if (matches) {
        markSignedInThisRun(cached.id);
        setLockedFor(null);
        applyUser(cached);
        // Once the internet is back the client refreshes the session, which re-reads the role
        // and the vendor's switch (onAuthStateChange -> loadUserProfile).
        void supabase.auth.startAutoRefresh();
        return true;
      }
      if (matches === false) return false; // wrong password: the sign-in screen says so
    }
    // Say which problem it is.
    toast.error(
      typeof navigator !== 'undefined' && !navigator.onLine
        ? 'No internet connection. You need to be online to sign in.'
        : 'Cannot reach the server. Check the internet connection and that the Supabase project is running.'
    );
    return false;
  };

  // ----------------------------------------------------------
  // Logout
  // ----------------------------------------------------------
  const logout = async () => {
    // Clear any on-screen messages (e.g. a sync in progress) so none are left over on the login screen.
    toast.dismiss();
    setLockedFor(null);
    markSignedInThisRun(null);
    // Forget the saved profile first so the app can never reopen as this user after sign-out.
    clearCachedProfile();
    setUser(null);

    if (IS_LOCAL_MODE) {
      clearLocalSession();
      return;
    }

    let revokedOnServer = true;
    try {
      const { error } = await supabase.auth.signOut();
      revokedOnServer = !error;
    } catch {
      revokedOnServer = false;
    }

    if (!revokedOnServer) {
      // Offline: signOut leaves the session on this PC, so remove it ourselves and stop the
      // client from refreshing (and re-saving) it if the connection comes back.
      await supabase.auth.stopAutoRefresh();
      clearStoredSupabaseSession();
    }
  };

  // ----------------------------------------------------------
  // Reset Password
  // ----------------------------------------------------------
  const resetPassword = async (email: string): Promise<boolean> => {
    setIsLoading(true);

    // No email links: in the desktop app a link would open a file:// address that does not exist,
    // and the app has no screen for one anyway. The Admin sets new passwords (Settings > Users, or
    // the recovery key on a local PC); an Admin of the cloud database uses the Supabase dashboard.
    void email;
    toast.info('Ask the Admin to set a new password in Settings > Users.');
    setIsLoading(false);
    return false;
  };

  // ----------------------------------------------------------
  // User management
  // ----------------------------------------------------------
  const findDbUser = (email: string) => dbUsers.find((u) => u.email.toLowerCase() === email.toLowerCase());

  const updateCredentials = async (
    oldEmail: string,
    newCredentials: Partial<UserCredentials>,
    currentPassword?: string
  ): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      const idx = accounts.findIndex((a) => sameEmail(a.email, oldEmail));
      if (idx === -1) { toast.error('User not found'); return false; }
      const newEmail = newCredentials.email?.trim().toLowerCase();
      if (newEmail && !sameEmail(newEmail, oldEmail) && findAccount(accounts, newEmail)) {
        toast.error('A user with this email already exists');
        return false;
      }
      let next: LocalAccount = { ...accounts[idx] };
      if (newCredentials.password) {
        if (!(await passwordMatches(next, currentPassword || ''))) {
          toast.error('Current password is incorrect');
          return false;
        }
        next = await withPassword(next, newCredentials.password);
      }
      if (newCredentials.fullName !== undefined) next.fullName = newCredentials.fullName;
      if (newEmail) next.email = newEmail;
      accounts[idx] = next;
      saveLocalAccounts(accounts);
      setDbUsers(accounts.map(toManagedUser));
      // Changing your own name (or email) shows straight away, without signing in again.
      if (user && sameEmail(user.email, oldEmail)) {
        const signedIn = localUserFrom(next);
        setUser(signedIn);
        saveLocalSession(signedIn);
      }
      return true;
    }

    if (newCredentials.email && newCredentials.email.toLowerCase() !== oldEmail.toLowerCase()) {
      toast.error('Email addresses cannot be changed here. Create a new user instead.');
      return false;
    }

    if (newCredentials.password) {
      // Check the current password with a separate client, so this session is left untouched.
      const checker = createClient(import.meta.env.VITE_SUPABASE_URL, import.meta.env.VITE_SUPABASE_ANON_KEY, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      });
      const { error: checkError } = await checker.auth.signInWithPassword({ email: oldEmail, password: currentPassword || '' });
      if (checkError) {
        toast.error(/invalid/i.test(checkError.message) ? 'Current password is incorrect' : safeErrorText(checkError.message));
        return false;
      }
      void checker.auth.signOut({ scope: 'local' });
      const { error } = await supabase.auth.updateUser({ password: newCredentials.password });
      if (error) {
        toast.error(safeErrorText(error.message));
        return false;
      }
    }

    if (newCredentials.fullName !== undefined) {
      const result = await callManageUsers({ action: 'update_own_name', fullName: newCredentials.fullName });
      if (!result.ok) {
        toast.error(result.error);
        return false;
      }
      if (user) applyUser({ ...user, fullName: newCredentials.fullName });
      await fetchAllUsers();
    }
    return true;
  };

  const getUsers = (): ManagedUser[] => {
    if (IS_LOCAL_MODE) return localAccountsAsUsers();
    return dbUsers;
  };

  /** Local mode: saves the accounts and refreshes the lists on screen. */
  const storeLocalAccounts = (accounts: LocalAccount[]) => {
    saveLocalAccounts(accounts);
    setDbUsers(accounts.map(toManagedUser));
  };

  const createUser = async (credentials: Omit<UserCredentials, 'role'> & { role?: UserRole }): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      if (findAccount(accounts, credentials.email)) {
        toast.error('A user with this email already exists');
        return false;
      }
      const account = await withPassword(
        {
          email: credentials.email.trim().toLowerCase(),
          fullName: credentials.fullName,
          role: credentials.role || 'salesperson',
          branchId: credentials.branchId,
        },
        credentials.password
      );
      storeLocalAccounts([...accounts, account]);
      return true;
    }
    const result = await callManageUsers({
      action: 'create',
      email: credentials.email,
      password: credentials.password,
      fullName: credentials.fullName,
      role: credentials.role || 'salesperson',
      branchId: credentials.branchId,
    });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const deleteUser = async (email: string): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      const remaining = accounts.filter((a) => !sameEmail(a.email, email));
      if (!remaining.some((a) => a.role === 'admin')) {
        toast.error('Keep at least one Admin.');
        return false;
      }
      storeLocalAccounts(remaining);
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'delete', userId: target.id });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const setUserRole = async (email: string, role: UserRole): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts().map((a) => (sameEmail(a.email, email) ? { ...a, role } : a));
      if (!accounts.some((a) => a.role === 'admin')) {
        toast.error('Keep at least one Admin.');
        return false;
      }
      storeLocalAccounts(accounts);
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'set_role', userId: target.id, role });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    return true;
  };

  const setUserPassword = async (email: string, password: string): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      const accounts = readLocalAccounts();
      const account = findAccount(accounts, email);
      if (!account) {
        toast.error('User not found');
        return false;
      }
      const updated = await withPassword(account, password);
      storeLocalAccounts(accounts.map((a) => (a === account ? updated : a)));
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'set_password', userId: target.id, password });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    return true;
  };

  const setUserBranch = async (email: string, branchId: string): Promise<boolean> => {
    if (IS_LOCAL_MODE) {
      storeLocalAccounts(readLocalAccounts().map((a) => (sameEmail(a.email, email) ? { ...a, branchId } : a)));
      if (user && sameEmail(user.email, email)) {
        const next = { ...user, branchId };
        setUser(next);
        saveLocalSession(next);
      }
      return true;
    }
    const target = findDbUser(email);
    if (!target?.id) {
      toast.error('User not found');
      return false;
    }
    const result = await callManageUsers({ action: 'set_branch', userId: target.id, branchId });
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    await fetchAllUsers();
    if (user && user.id === target.id) applyUser({ ...user, branchId });
    return true;
  };

  // ----------------------------------------------------------
  // Local mode: first start, forgotten passwords
  // ----------------------------------------------------------
  const setupOwner = async (input: { fullName: string; email: string; password: string }): Promise<string | null> => {
    if (!IS_LOCAL_MODE) return null;
    if (readLocalAccounts().length > 0) {
      toast.error('This computer is already set up. Sign in instead.');
      setDbUsers(localAccountsAsUsers());
      return null;
    }
    const owner = await withPassword(
      { email: input.email.trim().toLowerCase(), fullName: input.fullName.trim(), role: 'admin' },
      input.password
    );
    const recoveryKey = makeRecoveryKey();
    await saveRecoveryKey(recoveryKey);
    // Saved last: until the account exists the setup screen stays, so a half-done setup can be repeated.
    storeLocalAccounts([owner]);
    return recoveryKey;
  };

  const recoverPassword = async (email: string, recoveryKey: string, newPassword: string): Promise<boolean> => {
    if (!IS_LOCAL_MODE) return false;
    if (!(await recoveryKeyMatches(recoveryKey))) {
      toast.error('This recovery key is not correct.');
      return false;
    }
    const accounts = readLocalAccounts();
    const account = findAccount(accounts, email);
    if (!account) {
      toast.error('No user with this email on this computer.');
      return false;
    }
    const updated = await withPassword(account, newPassword);
    storeLocalAccounts(accounts.map((a) => (a === account ? updated : a)));
    return true;
  };

  const newRecoveryKey = async (): Promise<string | null> => {
    if (!IS_LOCAL_MODE || user?.role !== 'admin') return null;
    const key = makeRecoveryKey();
    await saveRecoveryKey(key);
    return key;
  };

  // The functions above are re-made on every render; readers get stable wrappers that call the
  // latest ones, so the context value only changes when the user, loading state or staff list does.
  const fns = {
    login,
    logout,
    updateCredentials,
    getUsers,
    createUser,
    deleteUser,
    setUserRole,
    setUserPassword,
    setUserBranch,
    resetPassword,
    setupOwner,
    recoverPassword,
    newRecoveryKey,
  };
  const fnsRef = useRef(fns);
  fnsRef.current = fns;
  const role = user?.role;
  const value = useMemo<AuthContextType>(
    () => ({
      user,
      isLoading,
      isAdmin: role === 'admin',
      can: permissionsFor(role),
      canChangeEmail: IS_LOCAL_MODE,
      localMode: IS_LOCAL_MODE,
      needsSetup: IS_LOCAL_MODE && !isLoading && dbUsers.length === 0,
      setupOwner: (...a) => fnsRef.current.setupOwner(...a),
      recoverPassword: (...a) => fnsRef.current.recoverPassword(...a),
      newRecoveryKey: () => fnsRef.current.newRecoveryKey(),
      login: (...a) => fnsRef.current.login(...a),
      logout: () => fnsRef.current.logout(),
      updateCredentials: (...a) => fnsRef.current.updateCredentials(...a),
      getUsers: () => fnsRef.current.getUsers(),
      createUser: (...a) => fnsRef.current.createUser(...a),
      deleteUser: (...a) => fnsRef.current.deleteUser(...a),
      setUserRole: (...a) => fnsRef.current.setUserRole(...a),
      setUserPassword: (...a) => fnsRef.current.setUserPassword(...a),
      setUserBranch: (...a) => fnsRef.current.setUserBranch(...a),
      resetPassword: (...a) => fnsRef.current.resetPassword(...a),
      appBlockedMessage,
      refreshAppStatus,
    }),
    // dbUsers: screens that list staff (getUsers) re-draw when the list changes; it also decides needsSetup.
    [user, isLoading, role, dbUsers, appBlockedMessage]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}


