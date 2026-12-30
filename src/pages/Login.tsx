import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Moon,
  Sun,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { useTheme } from '@/contexts/ThemeContext';
import appIcon from '@/assets/scooter-icon.svg';
import { RecoverWithKeyForm, RecoveryKeyNotice, SetupForm } from '@/components/auth/LocalAuthForms';
import { checkServer, type ServerState } from '@/data/cloudSync';
import { cn } from '@/lib/utils';
import { clearLoginFailures, loginPauseLeft, noteLoginFailure } from '@/lib/loginThrottle';

const LOCAL_MODE = !import.meta.env.VITE_SUPABASE_URL;

/** Shows, before signing in, whether the app reaches its Supabase project and the database is set up. */
function ConnectionStatus() {
  const [state, setState] = useState<ServerState | 'checking'>('checking');
  useEffect(() => {
    if (LOCAL_MODE) return;
    let alive = true;
    const run = () =>
      checkServer()
        .then((s) => alive && setState(s))
        .catch(() => alive && setState('unreachable'));
    void run();
    const t = window.setInterval(run, 15000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, []);
  if (LOCAL_MODE) return null;
  const view = {
    checking: { dot: 'bg-slate-400 animate-pulse', text: 'Checking the connection to Supabase...', tone: 'text-muted-foreground' },
    ready: { dot: 'bg-emerald-500', text: 'Connected to Supabase · database ready', tone: 'text-success' },
    'needs-setup': { dot: 'bg-amber-500', text: 'Supabase reached, but the database is not set up: run SHOWROOM_SETUP.sql', tone: 'text-warning' },
    unreachable: { dot: 'bg-red-500', text: 'Cannot reach Supabase: check the internet and the URL in .env', tone: 'text-destructive' },
  }[state];
  return (
    <div className="mt-6 rounded-lg border bg-card px-3 py-2.5 text-center shadow-card">
      <p className={cn('flex items-center justify-center gap-2 text-[12.5px] font-medium', view.tone)}>
        <span className={cn('h-2 w-2 rounded-full', view.dot)} /> {view.text}
      </p>
    </div>
  );
}

export default function Login() {
  const { settings } = useShowroom();
  const { login, needsSetup, isLoading, appBlockedMessage, refreshAppStatus } = useAuth();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  /** Local mode, right after setup: the recovery key to write down, and the new owner's sign-in. */
  const [setupDone, setSetupDone] = useState<{ recoveryKey: string; email: string; password: string } | null>(null);
  const storeName = settings.storeName?.trim() || 'E-Scooter Showroom';

  // Shows straight away when the vendor has turned the system off.
  useEffect(() => {
    if (!LOCAL_MODE) void refreshAppStatus();
  }, [refreshAppStatus]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (forgot) return;
    const wait = loginPauseLeft();
    if (wait) {
      setError(`Too many wrong passwords. Try again in ${wait} seconds.`);
      return;
    }
    setBusy(true);
    const ok = await login(email, password);
    setBusy(false);
    if (ok) {
      clearLoginFailures();
      toast.success('Welcome back');
      navigate('/dashboard');
    } else if (!LOCAL_MODE && !(await refreshAppStatus(10000))) {
      // Turned off by the vendor, not a wrong password: the notice above the form says so.
      setError('');
    } else {
      const pause = noteLoginFailure();
      setError(pause ? `Email or password is not correct. Too many wrong tries: wait ${pause} seconds.` : 'Email or password is not correct.');
    }
  };

  return (
    <div className="grid min-h-screen bg-background lg:grid-cols-[1.05fr_1fr]">
      {/* Brand panel */}
      <aside className="hidden bg-sidebar text-white lg:flex lg:flex-col">
        <div className="flex flex-1 flex-col items-center justify-center px-12 text-center">
          <div className="flex h-24 w-24 items-center justify-center overflow-hidden rounded-2xl bg-white/10 ring-1 ring-white/15">
            <img src={settings.logo || appIcon} alt="" className="h-full w-full object-contain" />
          </div>
          <p className="mt-6 text-[30px] font-semibold tracking-tight">{storeName}</p>
          <p className="mt-1 text-[15px] text-white/55">Showroom POS</p>
        </div>

        <p className="px-12 pb-8 text-center text-[12px] text-white/35">
          © {new Date().getFullYear()} {storeName}
        </p>
      </aside>

      {/* Form */}
      <main className="relative flex flex-col">
        <div className="flex items-center justify-between p-5 lg:justify-end">
          <div className="flex items-center gap-2.5 lg:hidden">
            <img src={settings.logo || appIcon} alt="" className="h-9 w-9 rounded-lg" />
            <span className="text-[15px] font-semibold">{storeName}</span>
          </div>
          <Button variant="ghost" size="icon" onClick={toggle} title={theme === 'dark' ? 'Light mode' : 'Dark mode'}>
            {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
          </Button>
        </div>

        <div className="flex flex-1 items-center justify-center px-5 pb-8">
          {LOCAL_MODE && isLoading ? null : setupDone ? (
            <div className="w-full max-w-[440px]">
              <RecoveryKeyNotice
                recoveryKey={setupDone.recoveryKey}
                onContinue={async () => {
                  if (await login(setupDone.email, setupDone.password)) {
                    toast.success('Welcome. Your showroom is ready.');
                    navigate('/dashboard');
                  }
                }}
              />
            </div>
          ) : LOCAL_MODE && needsSetup ? (
            <div className="w-full max-w-[400px]">
              <SetupForm onDone={(recoveryKey, ownerEmail, ownerPassword) => setSetupDone({ recoveryKey, email: ownerEmail, password: ownerPassword })} />
            </div>
          ) : LOCAL_MODE && forgot ? (
            <div className="w-full max-w-[400px]">
              <RecoverWithKeyForm
                initialEmail={email}
                onBack={() => {
                  setForgot(false);
                  setError('');
                }}
                onDone={(recoveredEmail) => {
                  setEmail(recoveredEmail);
                  setPassword('');
                  setForgot(false);
                  setError('');
                }}
              />
            </div>
          ) : (
          <div className="w-full max-w-[400px]">
            <div className="mb-8">
              {forgot && (
                <button
                  type="button"
                  onClick={() => {
                    setForgot(false);
                    setError('');
                  }}
                  className="mb-4 inline-flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground hover:text-foreground"
                >
                  <ArrowLeft className="h-4 w-4" /> Back to sign in
                </button>
              )}
              <h2 className="text-[26px] font-semibold tracking-tight">{forgot ? 'Reset your password' : 'Sign in'}</h2>
              <p className="mt-1.5 text-[14px] text-muted-foreground">
                {forgot
                  ? 'Passwords are set by the Admin. Ask the Admin to give you a new one in Settings > Users. If you are the Admin, set a new password in the Supabase dashboard (Authentication > Users).'
                  : 'Enter your email and password.'}
              </p>
            </div>

            {!forgot && (
            <form onSubmit={submit} className="space-y-4">
              {appBlockedMessage && (
                <div role="alert" className="flex items-start gap-2.5 rounded-lg border border-destructive/30 bg-destructive/10 px-3.5 py-3 text-destructive">
                  <Lock className="mt-0.5 h-5 w-5 shrink-0" />
                  <div>
                    <p className="text-[14px] font-semibold">System turned off</p>
                    <p className="mt-0.5 text-[13.5px]">{appBlockedMessage}</p>
                  </div>
                </div>
              )}
              {error && !appBlockedMessage && (
                <div className="flex items-center gap-2 rounded-lg border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-[13px] font-medium text-destructive">
                  <AlertCircle className="h-4 w-4 shrink-0" /> {error}
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="email" className="text-[13px]">
                  Email
                </Label>
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id="email"
                    type="email"
                    autoComplete="email"
                    autoFocus
                    required
                    placeholder="you@showroom.pk"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="h-11 pl-9"
                  />
                </div>
              </div>
              {!forgot && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password" className="text-[13px]">
                      Password
                    </Label>
                    <button
                      type="button"
                      onClick={() => {
                        setForgot(true);
                        setError('');
                      }}
                      className="text-[12.5px] font-medium text-primary hover:underline"
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Lock className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="current-password"
                      required
                      placeholder="Your password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="h-11 pl-9 pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>
              )}
              <Button type="submit" size="lg" className="w-full" disabled={busy}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                Sign in
                {!busy && <ArrowRight className="h-4 w-4" />}
              </Button>
            </form>
            )}

            {!forgot && !LOCAL_MODE && <ConnectionStatus />}
          </div>
          )}
        </div>
      </main>
    </div>
  );
}
