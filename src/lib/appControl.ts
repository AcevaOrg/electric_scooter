import { supabase } from '@/lib/supabase';

// ============================================================
// Vendor ON / OFF switch (supabase/APP_KILL_SWITCH.sql)
// The vendor can turn the whole system off: app_control.is_enabled = false. The database (a
// restrictive RLS policy on every showroom table) is what truly blocks the data; this check only
// gives a clear message and a sign-out instead of empty screens.
// When the switch cannot be read (no internet, a timeout, or a database where APP_KILL_SWITCH.sql
// has not been run) the system counts as ON, so an outage never locks anyone out by mistake.
// ============================================================

export const DEFAULT_OFF_MESSAGE = 'This system is turned off. Please contact the vendor.';

/** The switch exists only in cloud mode; a local-only build has nothing to switch. */
export const SWITCH_ENABLED = !!import.meta.env.VITE_SUPABASE_URL && !!import.meta.env.VITE_SUPABASE_ANON_KEY;

const READ_TIMEOUT_MS = 8000;

export interface AppSwitch {
  enabled: boolean;
  /** The text to show while the system is off. */
  message: string;
}

const ON: AppSwitch = { enabled: true, message: DEFAULT_OFF_MESSAGE };

let last: { at: number; state: AppSwitch } | null = null;
let reading: Promise<AppSwitch | null> | null = null;
const listeners = new Set<(state: AppSwitch) => void>();

/** Called with the switch every time it is read from the server (not when it could not be read). */
export function onAppSwitch(listener: (state: AppSwitch) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The switch as the server has it, or null when it cannot be told. */
async function readSwitch(): Promise<AppSwitch | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const query = supabase.from('app_control').select('is_enabled, message').eq('id', 1).maybeSingle();
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Switch check timed out')), READ_TIMEOUT_MS);
    });
    const { data, error } = await Promise.race([Promise.resolve(query), timeout]);
    if (error) return null;
    const row = data as { is_enabled?: boolean | null; message?: string | null } | null;
    if (!row) return null;
    return { enabled: row.is_enabled !== false, message: row.message?.trim() || DEFAULT_OFF_MESSAGE };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** One reading, remembered and passed to the listeners once, however many callers wait for it. */
async function readAndRemember(): Promise<AppSwitch | null> {
  const state = await readSwitch();
  if (state) {
    last = { at: Date.now(), state };
    for (const listener of listeners) {
      try {
        listener(state);
      } catch (err) {
        console.error('Switch listener failed', err);
      }
    }
  }
  return state;
}

/**
 * Reads the switch. A reading younger than `maxAgeMs` is reused, and calls made while one is on
 * its way share it. Never throws.
 */
export async function checkAppSwitch(maxAgeMs = 0): Promise<AppSwitch> {
  if (!SWITCH_ENABLED) return ON;
  if (last && Date.now() - last.at < maxAgeMs) return last.state;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return ON;
  if (!reading) reading = readAndRemember().finally(() => (reading = null));
  return (await reading) ?? ON;
}
