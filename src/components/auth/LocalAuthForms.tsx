import { useState, type FormEvent, type ReactNode } from 'react';
import { AlertCircle, ArrowLeft, Check, Copy, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/useAuth';

/*
 * Sign-in screens of the desktop app when it runs on this computer only:
 * the first start (owner's account), the recovery key, and a forgotten password.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function FormError({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-[14px] font-medium text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0" /> {text}
    </div>
  );
}

function TextField({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-[14px]">
        {label}
      </Label>
      {children}
      {hint && <p className="text-[13px] text-muted-foreground">{hint}</p>}
    </div>
  );
}

function Heading({ title, text }: { title: string; text: ReactNode }) {
  return (
    <div className="mb-6">
      <h2 className="text-[26px] font-semibold tracking-tight">{title}</h2>
      <p className="mt-1.5 text-[15px] leading-relaxed text-muted-foreground">{text}</p>
    </div>
  );
}

/** First start on this computer: the owner makes their (Admin) account. */
export function SetupForm({ onDone }: { onDone: (recoveryKey: string, email: string, password: string) => void }) {
  const { setupOwner } = useAuth();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!fullName.trim()) return setError('Enter your name.');
    if (!EMAIL_RE.test(email.trim())) return setError('Enter an email, for example owner@showroom.pk');
    if (password.length < 6) return setError('The password must be at least 6 characters.');
    if (password !== again) return setError('The two passwords are not the same.');
    setBusy(true);
    try {
      const key = await setupOwner({ fullName, email, password });
      if (key) onDone(key, email.trim().toLowerCase(), password);
    } catch (err) {
      setError((err as Error).message || 'Could not save the account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Heading title="Set up this computer" text="Create the owner's Admin account." />
      <form onSubmit={submit} className="space-y-4">
        <FormError text={error} />
        <TextField id="setup-name" label="Your name">
          <Input id="setup-name" autoFocus value={fullName} onChange={(e) => setFullName(e.target.value)} className="h-11" />
        </TextField>
        <TextField id="setup-email" label="Email" hint="e.g. owner@showroom.pk">
          <Input id="setup-email" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
        </TextField>
        <TextField id="setup-password" label="Password" hint="At least 6 characters">
          <Input id="setup-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" />
        </TextField>
        <TextField id="setup-again" label="Password again">
          <Input id="setup-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} className="h-11" />
        </TextField>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Create account
        </Button>
      </form>
    </>
  );
}

/** The big recovery key with a Copy button. */
export function RecoveryKeyBox({ recoveryKey }: { recoveryKey: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error('Could not copy. Write the key down instead.');
    }
  };
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-2 border-dashed border-primary/40 bg-primary/5 px-4 py-4">
      <span id="recovery-key" className="select-all font-mono text-[22px] font-semibold tracking-[0.08em]">
        {recoveryKey}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
        {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />} {copied ? 'Copied' : 'Copy'}
      </Button>
    </div>
  );
}

/** Shown once, right after setup: the owner writes the recovery key down before going on. */
export function RecoveryKeyNotice({ recoveryKey, onContinue }: { recoveryKey: string; onContinue: () => Promise<void> | void }) {
  const [written, setWritten] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Heading
        title="Write down your recovery key"
        text="You need it if the owner's password is forgotten. Keep it in a safe place."
      />
      <RecoveryKeyBox recoveryKey={recoveryKey} />
      <label className="mt-5 flex cursor-pointer items-center gap-3 rounded-lg border bg-card px-3.5 py-3 text-[15px] font-medium">
        <input
          id="recovery-written"
          type="checkbox"
          className="h-5 w-5 accent-[hsl(var(--primary))]"
          checked={written}
          onChange={(e) => setWritten(e.target.checked)}
        />
        I have written down the key
      </label>
      <Button
        type="button"
        size="lg"
        className="mt-4 w-full"
        disabled={!written || busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onContinue();
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy && <Loader2 className="h-4 w-4 animate-spin" />} Continue
      </Button>
    </>
  );
}

/** Forgotten password on this computer: staff ask the Admin; the Admin uses the recovery key. */
export function RecoverWithKeyForm({ initialEmail, onBack, onDone }: { initialEmail: string; onBack: () => void; onDone: (email: string) => void }) {
  const { recoverPassword } = useAuth();
  const [email, setEmail] = useState(initialEmail);
  const [key, setKey] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim()) return setError('Enter the email you sign in with.');
    if (key.replace(/[^a-z0-9]/gi, '').length < 16) return setError('Enter the whole recovery key (16 letters and numbers).');
    if (password.length < 6) return setError('The new password must be at least 6 characters.');
    setBusy(true);
    try {
      if (await recoverPassword(email, key, password)) {
        toast.dismiss();
        toast.success('Password changed. Sign in with the new password.');
        onDone(email.trim().toLowerCase());
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={onBack} className="mb-4 inline-flex items-center gap-1.5 text-[14px] font-medium text-muted-foreground hover:text-foreground">
        <ArrowLeft className="h-4 w-4" /> Back to sign in
      </button>
      <Heading title="Forgot your password?" text="Staff: ask the Admin for a new password. Admin: enter your recovery key." />
      <form onSubmit={submit} className="space-y-4">
        <FormError text={error} />
        <TextField id="recover-email" label="Email">
          <Input id="recover-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} className="h-11" />
        </TextField>
        <TextField id="recover-key" label="Recovery key">
          <Input
            id="recover-key"
            value={key}
            onChange={(e) => setKey(e.target.value.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            className="h-11 font-mono tracking-wider"
          />
        </TextField>
        <TextField id="recover-password" label="New password" hint="At least 6 characters">
          <Input id="recover-password" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="h-11" />
        </TextField>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy && <Loader2 className="h-4 w-4 animate-spin" />} Set new password
        </Button>
      </form>
    </>
  );
}
