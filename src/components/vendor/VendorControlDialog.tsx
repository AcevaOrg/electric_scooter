import { useEffect, useState } from 'react';
import { KeyRound, Loader2, Power, PowerOff, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { SWITCH_ENABLED } from '@/lib/appControl';
import { AUTH_BUSY_TEXT, isAuthLockError, safeErrorText } from '@/lib/safeError';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

// ============================================================
// System ON / OFF panel for the vendor (hidden; see VendorControlHotkey).
// The password is checked in the database by vendor_set_app_enabled() and
// vendor_change_password() (supabase/APP_KILL_SWITCH.sql). The app never knows it, so finding
// this panel gives the client nothing.
// ============================================================

const MIN_PASSWORD_LENGTH = 6;

type Status = { isEnabled: boolean; message: string; updatedAt: string | null };
type Busy = null | 'check' | 'off' | 'on' | 'change';

type RpcFailure = { ok: false; error: string };
type SwitchResult = { ok: true; is_enabled: boolean; message: string | null; updated_at: string | null } | RpcFailure;
type ChangeResult = { ok: true } | RpcFailure;

const ERROR_TEXT: Record<string, string> = {
  wrong_password: 'Wrong password.',
  locked: 'Too many wrong tries. The panel is locked for 15 minutes. You can still turn the system on or off in the Supabase dashboard (Table Editor > app_control).',
  not_configured: 'No password is set yet. Set it once in the Supabase SQL Editor (see the top of APP_KILL_SWITCH.sql).',
  too_short: `The new password must be at least ${MIN_PASSWORD_LENGTH} characters.`,
};

function describeRequestError(err: { code?: string; message?: string } | null | undefined): string {
  const text = err?.message || String(err ?? '');
  if (isAuthLockError(text)) return AUTH_BUSY_TEXT;
  if (err?.code === 'PGRST202' || /could not find the function/i.test(text)) {
    return 'The ON / OFF system is not installed in this database. Run supabase/APP_KILL_SWITCH.sql in the Supabase SQL Editor first.';
  }
  if (/fetch|network|timed out|abort/i.test(text)) {
    return 'Cannot reach the server. Turning the system on or off needs internet.';
  }
  return safeErrorText(text) || 'Something went wrong. Please try again.';
}

/**
 * Calls a vendor function. When the sign-in lock was busy (another tab of the app was using it)
 * the request was never sent, so no password try was counted: it is tried once more.
 */
async function callVendorRpc(name: 'vendor_set_app_enabled' | 'vendor_change_password', args: Record<string, unknown>) {
  const pause = () => new Promise((resolve) => setTimeout(resolve, 600));
  try {
    const first = await supabase.rpc(name, args);
    if (!first.error || !isAuthLockError(first.error.message || '')) return first;
  } catch (err) {
    if (!isAuthLockError(err instanceof Error ? err.message : String(err))) throw err;
  }
  await pause();
  return supabase.rpc(name, args);
}

interface VendorControlDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called after the system was turned on or off, so the screen follows straight away. */
  onChanged?: () => void;
}

export default function VendorControlDialog({ open, onOpenChange, onChanged }: VendorControlDialogProps) {
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<Busy>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [changing, setChanging] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  // Everything typed here is forgotten as soon as the panel closes.
  useEffect(() => {
    if (!open) {
      setPassword('');
      setMessage('');
      setStatus(null);
      setError('');
      setNotice('');
      setBusy(null);
      setChanging(false);
      setNewPassword('');
      setConfirmPassword('');
    }
  }, [open]);

  const runSwitch = async (action: 'check' | 'off' | 'on') => {
    if (!password) {
      setError('Enter the password.');
      return;
    }
    setBusy(action);
    setError('');
    setNotice('');
    try {
      const { data, error: rpcError } = await callVendorRpc('vendor_set_app_enabled', {
        p_password: password,
        p_enabled: action === 'check' ? null : action === 'on',
        p_message: action === 'off' && message.trim() ? message.trim() : null,
      });
      if (rpcError) {
        setError(describeRequestError(rpcError));
        return;
      }
      const result = data as SwitchResult | null;
      if (!result?.ok) {
        const code = (result as RpcFailure | null)?.error || 'unknown';
        setError(ERROR_TEXT[code] || `Could not change the system (${code}).`);
        return;
      }
      setStatus({ isEnabled: result.is_enabled, message: result.message || '', updatedAt: result.updated_at });
      if (action !== 'check') onChanged?.();
    } catch (err) {
      setError(describeRequestError(err as { message?: string }));
    } finally {
      setBusy(null);
    }
  };

  const changePassword = async () => {
    setError('');
    setNotice('');
    if (!password) {
      setError('Enter your current password in the Password box first.');
      return;
    }
    if (newPassword.length < MIN_PASSWORD_LENGTH) {
      setError(ERROR_TEXT.too_short);
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The two new passwords do not match.');
      return;
    }
    setBusy('change');
    try {
      const { data, error: rpcError } = await callVendorRpc('vendor_change_password', {
        p_password: password,
        p_new_password: newPassword,
      });
      if (rpcError) {
        setError(describeRequestError(rpcError));
        return;
      }
      const result = data as ChangeResult | null;
      if (!result?.ok) {
        const code = (result as RpcFailure | null)?.error || 'unknown';
        setError(ERROR_TEXT[code] || `Could not change the password (${code}).`);
        return;
      }
      setPassword(newPassword);
      setNewPassword('');
      setConfirmPassword('');
      setChanging(false);
      setNotice('Password changed. Use the new password from now on.');
    } catch (err) {
      setError(describeRequestError(err as { message?: string }));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>System ON / OFF</DialogTitle>
          <DialogDescription>
            Turn the system off or on for every user on every PC. Turning it off keeps all data safe; turning it on brings
            everything back as it was.
          </DialogDescription>
        </DialogHeader>

        {!SWITCH_ENABLED ? (
          <p className="text-sm text-muted-foreground">
            This copy runs on this computer only (no Supabase settings were built in), so there is no ON / OFF system.
          </p>
        ) : (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              void runSwitch('check');
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="vendor-password">Password</Label>
              <Input
                id="vendor-password"
                type="password"
                autoComplete="off"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </div>

            {!changing && (
              <div className="space-y-2">
                <Label htmlFor="vendor-message">Message shown while OFF (optional)</Label>
                <Textarea
                  id="vendor-message"
                  rows={2}
                  maxLength={500}
                  placeholder="Leave empty to keep the current message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                />
              </div>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}
            {notice && <p className="text-sm text-success">{notice}</p>}

            {status && !changing && (
              <div
                className={`rounded-md border p-3 text-sm ${
                  status.isEnabled ? 'border-success/40 bg-success/10 text-success' : 'border-destructive/40 bg-destructive/10 text-destructive'
                }`}
              >
                <div className="font-semibold">
                  {status.isEnabled ? 'System is ON: users can sign in.' : 'System is OFF: nobody can sign in.'}
                </div>
                {!status.isEnabled && status.message && <div className="mt-1">Message: {status.message}</div>}
                {status.updatedAt && <div className="mt-1 opacity-70">Last changed: {new Date(status.updatedAt).toLocaleString()}</div>}
              </div>
            )}

            {changing ? (
              <div className="space-y-3 rounded-md border p-3">
                <div className="space-y-2">
                  <Label htmlFor="vendor-new-password">New password</Label>
                  <Input
                    id="vendor-new-password"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="vendor-confirm-password">Type the new password again</Label>
                  <Input
                    id="vendor-confirm-password"
                    type="password"
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={busy !== null} onClick={() => void changePassword()}>
                    {busy === 'change' && <Loader2 className="animate-spin" />}
                    Save new password
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => {
                      setChanging(false);
                      setNewPassword('');
                      setConfirmPassword('');
                      setError('');
                    }}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void runSwitch('off')}>
                    {busy === 'off' ? <Loader2 className="animate-spin" /> : <PowerOff />}
                    Turn OFF
                  </Button>
                  <Button
                    type="button"
                    className="bg-success text-success-foreground hover:bg-success/90"
                    disabled={busy !== null}
                    onClick={() => void runSwitch('on')}
                  >
                    {busy === 'on' ? <Loader2 className="animate-spin" /> : <Power />}
                    Turn ON
                  </Button>
                  <Button type="submit" variant="outline" disabled={busy !== null}>
                    {busy === 'check' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                    Check status
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-muted-foreground">People already signed in are signed out within about a minute.</p>
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto shrink-0 p-0 text-xs"
                    disabled={busy !== null}
                    onClick={() => {
                      setChanging(true);
                      setError('');
                      setNotice('');
                    }}
                  >
                    <KeyRound className="h-3 w-3" />
                    Change password
                  </Button>
                </div>
              </>
            )}
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
