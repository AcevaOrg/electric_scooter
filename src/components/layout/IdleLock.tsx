import { useEffect, useState } from 'react';
import { Loader2, Lock, LogOut } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/useAuth';
import { CLOUD_ENABLED } from '@/data/cloudSync';
import { clearLoginFailures, loginPauseLeft, noteLoginFailure } from '@/lib/loginThrottle';
import { LOCK_CHANGED_EVENT, lockMinutes, lockedFor, setLockedFor, unlockMatches } from '@/lib/screenLock';

const ACTIVITY = ['pointerdown', 'keydown', 'wheel', 'mousemove', 'touchstart'] as const;

/**
 * Covers the app after some minutes without use (Settings > Backup > Screen lock) until the
 * signed-in person types their password again. Work on screen (a sale half entered) stays as it
 * was. Renders nothing while unlocked.
 */
export function IdleLock() {
  const { user, logout } = useAuth();
  const userId = user?.id;
  const [locked, setLocked] = useState(() => !!userId && lockedFor() === userId);
  const [minutes, setMinutes] = useState(lockMinutes);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const changed = () => setMinutes(lockMinutes());
    window.addEventListener(LOCK_CHANGED_EVENT, changed);
    return () => window.removeEventListener(LOCK_CHANGED_EVENT, changed);
  }, []);

  useEffect(() => {
    if (!userId || locked || !minutes) return;
    let last = Date.now();
    const seen = () => {
      last = Date.now();
    };
    for (const e of ACTIVITY) window.addEventListener(e, seen, { passive: true, capture: true });
    const timer = window.setInterval(() => {
      if (Date.now() - last >= minutes * 60_000) {
        setLockedFor(userId);
        setLocked(true);
      }
    }, 15_000);
    return () => {
      for (const e of ACTIVITY) window.removeEventListener(e, seen, { capture: true });
      window.clearInterval(timer);
    };
  }, [userId, locked, minutes]);

  if (!user || !locked) return null;

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const wait = loginPauseLeft();
    if (wait) return setError(`Too many wrong passwords. Try again in ${wait} seconds.`);
    setBusy(true);
    try {
      const ok = await unlockMatches(!CLOUD_ENABLED, user.id, user.email, password);
      if (ok === undefined) {
        setError('This PC cannot check your password yet. Sign out and sign in again once.');
        return;
      }
      if (!ok) {
        const pause = noteLoginFailure();
        setError(pause ? `Wrong password. Too many wrong tries: wait ${pause} seconds.` : 'Wrong password.');
        return;
      }
      clearLoginFailures();
      setLockedFor(null);
      setLocked(false);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-background/95 p-6" role="dialog" aria-modal="true" aria-label="Screen locked">
      <form onSubmit={unlock} className="w-full max-w-sm space-y-4 rounded-xl border bg-card p-6 shadow-lg">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-primary">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <div className="text-lg font-semibold">Screen locked</div>
            <div className="text-sm text-muted-foreground">{user.fullName || user.email}</div>
          </div>
        </div>
        <Input
          id="unlock-password"
          type="password"
          autoFocus
          autoComplete="current-password"
          placeholder="Your password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="h-11"
        />
        {error && <p className="text-sm text-destructive">{error}</p>}
        <Button type="submit" size="lg" className="w-full" disabled={busy || !password}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Unlock
        </Button>
        <Button type="button" variant="ghost" className="w-full" onClick={() => void logout()}>
          <LogOut className="h-4 w-4" /> Sign out (another person)
        </Button>
      </form>
    </div>
  );
}
