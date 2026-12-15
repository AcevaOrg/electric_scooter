import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, Database, Download, FolderOpen, FolderSync, HardDrive, Loader2, Lock, RefreshCw, Save, ShieldCheck, Sparkles, Trash2, Upload } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom, useShowroomSync } from '@/contexts/useShowroom';
import { Field, NumberInput } from '@/components/showroom/common';
import { ROLE_LABEL } from '@/lib/showroom/permissions';
import { cmpText, fmtDateTime, todayStr } from '@/lib/showroom/format';
import type { OutboxItem } from '@/data/localDb';
import type { MessagingSettings } from '@/types/showroom';
import { BACKUP_SAVED_EVENT, desktopBackup, fileSize, saveBackupNow } from '@/lib/desktopBackup';
import { PC_CODE_RE, savePcCode, savedPcCode, usedPcCodes } from '@/data/pcCode';
import { databaseVersion } from '@/data/cloudSync';
import { SHOWROOM_SCHEMA_VERSION } from '@/data/schema';
import { lockMinutes, setLockMinutes } from '@/lib/screenLock';
import { ConfirmDialog } from './ConfirmDialog';

const PLACEHOLDERS = ['{name}', '{amount}', '{seq}', '{date}', '{model}', '{store}', '{receipt}', '{balance}'];

/** WhatsApp / SMS settings. Sending is switched on later; the screens and buttons work now. */
export function MessagingTab() {
  const { settings, updateSettings, data, derived } = useShowroom();
  const [m, setM] = useState<MessagingSettings>({ ...settings.messaging });
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<MessagingSettings>) => setM((x) => ({ ...x, ...patch }));
  const save = async () => {
    setBusy(true);
    try {
      await updateSettings({ messaging: { ...m, daysBefore: Math.max(0, Math.floor(m.daysBefore || 0)) } });
      toast.success('Messaging settings saved');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const log = [...data.messages].filter((x) => !x.isDeleted).sort((a, b) => cmpText(b.createdAt, a.createdAt)).slice(0, 200);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2 text-lg">
            WhatsApp and SMS reminders
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-6">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={m.whatsappEnabled} onCheckedChange={(v) => set({ whatsappEnabled: v })} /> WhatsApp reminders
            </label>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={m.smsEnabled} onCheckedChange={(v) => set({ smsEnabled: v })} /> SMS reminders
            </label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Provider">
              <Input value={m.provider} onChange={(e) => set({ provider: e.target.value })} />
            </Field>
            <Field label="Sender ID / number">
              <Input value={m.senderId} onChange={(e) => set({ senderId: e.target.value })} />
            </Field>
            <Field label="API key">
              <Input type="password" value={m.apiKey} onChange={(e) => set({ apiKey: e.target.value })} autoComplete="off" />
            </Field>
            <Field label="Remind days before due date">
              <NumberInput value={m.daysBefore} onChange={(n) => set({ daysBefore: n })} min={0} step={1} />
            </Field>
          </div>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <Field label="Reminder before due date">
              <Textarea rows={4} value={m.reminderTemplate} onChange={(e) => set({ reminderTemplate: e.target.value })} />
            </Field>
            <Field label="Overdue reminder">
              <Textarea rows={4} value={m.overdueTemplate} onChange={(e) => set({ overdueTemplate: e.target.value })} />
            </Field>
            <Field label="Payment receipt">
              <Textarea rows={4} value={m.receiptTemplate} onChange={(e) => set({ receiptTemplate: e.target.value })} />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">
            Filled in automatically: {PLACEHOLDERS.join(' ')}
          </p>
          <div className="flex justify-end">
            <Button onClick={() => void save()} disabled={busy}>
              <Save className="mr-1.5 h-4 w-4" /> Save
            </Button>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Message log</CardTitle>
        </CardHeader>
        <CardContent>
          {log.length === 0 ? (
            <p className="text-sm text-muted-foreground">No messages yet.</p>
          ) : (
            <div className="max-h-96 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Time</TableHead>
                    <TableHead>Channel</TableHead>
                    <TableHead>To</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Message</TableHead>
                    <TableHead>By</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {log.map((x) => (
                    <TableRow key={x.id}>
                      <TableCell className="whitespace-nowrap text-sm">{fmtDateTime(x.createdAt)}</TableCell>
                      <TableCell className="capitalize">{x.channel === 'sms' ? 'SMS' : 'WhatsApp'}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {x.customerId ? derived.customerById.get(x.customerId)?.name || x.recipient : x.recipient}
                        <div className="text-xs text-muted-foreground">{x.recipient}</div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize">
                          {x.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="max-w-md truncate text-sm text-muted-foreground" title={x.text}>
                        {x.text}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-muted-foreground">{x.userName}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function downloadText(fileName: string, content: string | Blob, type = 'application/json') {
  const url = URL.createObjectURL(typeof content === 'string' ? new Blob([content], { type }) : content);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** How long this PC may stand unused before the screen locks (see layout/IdleLock.tsx). */
function ScreenLockCard() {
  const [minutes, setMinutes] = useState(lockMinutes);
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Lock className="h-4 w-4" /> Screen lock
        </CardTitle>
        <CardDescription>
          When this PC is not used for a while, the app locks and asks for the password again, so nobody can use a PC left signed in. Work on screen
          stays as it was.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-2">
        <Field label="Lock after (minutes, 0 = never)">
          <NumberInput value={minutes} min={0} step={1} onChange={(n) => setMinutes(Math.max(0, Math.floor(n)))} className="w-32" />
        </Field>
        <Button
          variant="outline"
          disabled={minutes === lockMinutes()}
          onClick={() => {
            setLockMinutes(minutes);
            toast.success(minutes ? `This PC locks after ${minutes} minutes without use` : 'Screen lock turned off on this PC');
          }}
        >
          Save
        </Button>
      </CardContent>
    </Card>
  );
}

/** Cloud mode: this PC's letter in document numbers, so two PCs never make the same number. */
function PcCodeCard() {
  const { fresh } = useShowroom();
  const [code, setCode] = useState(() => savedPcCode() || '');
  const [draft, setDraft] = useState(code);
  const others = usedPcCodes(fresh().derived.docMax);
  others.delete(code);
  const next = draft.trim().toUpperCase();
  const save = () => {
    if (!PC_CODE_RE.test(next)) return toast.error('Use one or two letters, A to Z.');
    if (others.has(next)) return toast.error(`Letter ${next} is already used by another PC's documents. Choose another.`);
    savePcCode(next);
    setCode(next);
    toast.success(`New documents on this PC are numbered S-${next}00001, R-${next}00001 ...`);
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">This PC's letter in bill numbers</CardTitle>
        <CardDescription>
          Each PC puts its own letter in the numbers it gives (S-{code || 'A'}00012), so two PCs working at the same time never give two bills the same
          number. {code ? '' : 'A letter is chosen with the first document saved here.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-2">
        <Field label="Letter">
          <Input value={draft} maxLength={2} onChange={(e) => setDraft(e.target.value.replace(/[^a-z]/gi, '').toUpperCase())} className="w-24 font-mono uppercase" />
        </Field>
        <Button variant="outline" disabled={!next || next === code} onClick={save}>
          Save letter
        </Button>
        {others.size > 0 && <p className="w-full text-[13px] text-muted-foreground">Used by other PCs: {[...others].sort().join(', ')}</p>}
      </CardContent>
    </Card>
  );
}

/** Desktop app on this computer only: where the daily backup files go, and the latest one. */
function AutoBackupCard() {
  const { backupChunks } = useShowroom();
  const [status, setStatus] = useState<DesktopBackupStatus | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const load = () =>
      desktopBackup
        ?.status()
        .then((s) => alive && setStatus(s))
        .catch(() => undefined);
    void load();
    // The automatic backup may write a file while this screen is open.
    window.addEventListener(BACKUP_SAVED_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(BACKUP_SAVED_EVENT, load);
    };
  }, []);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const last = status?.backups[0];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <ShieldCheck className="h-4 w-4 text-success" /> Automatic backup
        </CardTitle>
        <CardDescription>Saved here every day. The last 10 days are kept.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="rounded-lg border bg-muted/40 px-3 py-2.5">
          <div className="text-xs text-muted-foreground">Folder</div>
          <div className="break-all font-mono text-[13px]">{status?.folder || '...'}</div>
        </div>
        <p className="text-sm">
          {last ? (
            <>
              Last backup: <span className="font-medium">{fmtDateTime(last.savedAt)}</span>{' '}
              <span className="text-muted-foreground">({fileSize(last.size)})</span>
            </>
          ) : (
            <span className="text-muted-foreground">No backup yet.</span>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={!!busy}
            onClick={() =>
              void run('now', async () => {
                setStatus(await saveBackupNow(backupChunks));
                toast.success('Backup saved');
              })
            }
          >
            {busy === 'now' ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-1.5 h-4 w-4" />} Back up now
          </Button>
          <Button variant="outline" disabled={!!busy} onClick={() => void run('open', async () => desktopBackup?.openFolder())}>
            <FolderOpen className="mr-1.5 h-4 w-4" /> Open folder
          </Button>
          <Button
            variant="outline"
            disabled={!!busy}
            onClick={() =>
              void run('choose', async () => {
                const next = await desktopBackup?.chooseFolder();
                if (!next) return;
                setStatus(await saveBackupNow(backupChunks));
                toast.success('Backups now go to the new folder');
              })
            }
          >
            <FolderSync className="mr-1.5 h-4 w-4" /> Change folder
          </Button>
        </div>
        <p className="text-[13px] text-muted-foreground">
          Copy this folder to a USB drive now and then.
        </p>
      </CardContent>
    </Card>
  );
}

/** Cloud sync, failed changes, backup and restore, sample data. */
export function DataTab() {
  const { sync, syncNow } = useShowroomSync();
  const { failedChanges, retryFailedChanges, discardFailedChange, exportBackup, backupChunks, restoreBackup, loadDemoData, eraseLocalData, data } = useShowroom();
  const [failed, setFailed] = useState<OutboxItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [discard, setDiscard] = useState<OutboxItem | null>(null);
  const [restoreFile, setRestoreFile] = useState<File | null>(null);
  const [demoOpen, setDemoOpen] = useState(false);
  const [eraseOpen, setEraseOpen] = useState(false);
  const [eraseText, setEraseText] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const loadFailed = useCallback(async () => setFailed(await failedChanges()), [failedChanges]);
  useEffect(() => {
    void loadFailed();
  }, [loadFailed, sync.failed]);

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try {
      await fn();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const counts: Array<[string, number]> = [
    ['Scooters', data.units.filter((u) => !u.isDeleted).length],
    ['Models', data.models.filter((m) => !m.isDeleted).length],
    ['Sales', data.sales.filter((s) => !s.isDeleted).length],
    ['Receipts', data.payments.length],
    ['Customers', data.customers.filter((c) => !c.isDeleted).length],
    ['Expenses', data.expenses.filter((e) => !e.isDeleted).length],
  ];

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            {sync.mode === 'cloud' ? <Cloud className="h-5 w-5 text-primary" /> : <HardDrive className="h-5 w-5 text-muted-foreground" />}
            {sync.mode === 'cloud' ? 'Cloud database (Supabase)' : 'Saved on this computer'}
          </CardTitle>
          <CardDescription>
            {sync.mode === 'cloud'
              ? 'Every change is saved on this device first and uploaded automatically, so the app keeps working without internet. Other PCs, tablets and phones get the changes live.'
              : 'All data is kept on this computer.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {sync.mode === 'cloud' && (
            <div className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Database</div>
                <div className="font-medium">
                  {sync.server === 'ready' ? 'Ready' : sync.server === 'needs-setup' ? 'Run SHOWROOM_SETUP.sql' : sync.server === 'checking' ? 'Checking...' : 'Not reachable'}
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Connection</div>
                <div className="font-medium">{!sync.online ? 'Offline' : sync.live ? 'Live with other devices' : 'Online'}</div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Waiting to upload</div>
                <div className="font-medium">
                  {sync.pending} change{sync.pending === 1 ? '' : 's'}
                  {sync.failed ? `, ${sync.failed} refused` : ''}
                </div>
              </div>
              <div className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground">Last sync</div>
                <div className="font-medium">{sync.lastSyncedAt ? formatDistanceToNow(new Date(sync.lastSyncedAt), { addSuffix: true }) : 'Not yet'}</div>
              </div>
            </div>
          )}
          {sync.lastError && <p className="text-sm text-destructive">Last error: {sync.lastError}</p>}
          {sync.mode === 'cloud' && sync.server === 'ready' && databaseVersion() > 0 && databaseVersion() < SHOWROOM_SCHEMA_VERSION && (
            <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
              Database update available: run <span className="font-mono">supabase/SHOWROOM_SETUP.sql</span> again in the Supabase SQL Editor. Until then
              the parts of one sale are uploaded one after the other instead of together.
            </p>
          )}
          <div className="flex flex-wrap gap-2 text-xs text-muted-foreground">
            {counts.map(([k, v]) => (
              <Badge key={k} variant="secondary" className="font-normal">
                {k}: {v}
              </Badge>
            ))}
          </div>
          {sync.mode === 'cloud' && (
            <Button variant="outline" onClick={() => void run('sync', syncNow)} disabled={!!busy}>
              {busy === 'sync' || sync.syncing ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />} Sync now
            </Button>
          )}
        </CardContent>
      </Card>

      {sync.mode === 'cloud' && failed.length > 0 && (
        <Card className="border-destructive/40">
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0">
            <div>
              <CardTitle className="text-base text-destructive">Changes the cloud refused</CardTitle>
            </div>
            <Button variant="outline" size="sm" onClick={() => void run('retry', async () => { await retryFailedChanges(); await loadFailed(); })} disabled={!!busy}>
              <RefreshCw className="mr-1.5 h-4 w-4" /> Retry all
            </Button>
          </CardHeader>
          <CardContent>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Saved</TableHead>
                    <TableHead>Table</TableHead>
                    <TableHead>Record</TableHead>
                    <TableHead>Error</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {failed.map((f) => (
                    <TableRow key={f.seq}>
                      <TableCell className="whitespace-nowrap text-sm">{fmtDateTime(f.createdAt)}</TableCell>
                      <TableCell>{f.table}</TableCell>
                      <TableCell className="max-w-[220px] truncate font-mono text-xs">
                        {String(f.row.number || f.row.receiptNo || f.row.chassisNo || f.row.name || f.rowId)}
                      </TableCell>
                      <TableCell className="max-w-md text-sm text-destructive">{f.lastError}</TableCell>
                      <TableCell>
                        <Button variant="ghost" size="sm" className="text-destructive" onClick={() => setDiscard(f)}>
                          Discard
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
      )}

      {sync.mode === 'cloud' && <PcCodeCard />}

      {desktopBackup && <AutoBackupCard />}

      <ScreenLockCard />

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Database className="h-4 w-4" /> Backup and restore
          </CardTitle>
          <CardDescription>
            {sync.mode === 'cloud'
              ? 'All data and photos. Supabase keeps daily backups only on paid plans, so keep your own copy too.'
              : 'Save a backup file (e.g. on a USB drive), or bring data back from one.'}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          <Button
            variant="outline"
            disabled={!!busy}
            onClick={() =>
              void run('backup', async () => {
                downloadText(`showroom-backup-${todayStr()}.json`, await exportBackup());
                toast.success('Backup downloaded');
              })
            }
          >
            {busy === 'backup' ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Download className="mr-1.5 h-4 w-4" />} Download backup
          </Button>
          <Button variant="outline" disabled={!!busy} onClick={() => fileRef.current?.click()}>
            <Upload className="mr-1.5 h-4 w-4" /> Restore backup
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              setRestoreFile(e.target.files?.[0] || null);
              e.target.value = '';
            }}
          />
        </CardContent>
      </Card>

      {/* Sample data is for trying the app in development only, never in a showroom's real data. */}
      {(import.meta.env.DEV || sync.mode === 'local') && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              {import.meta.env.DEV ? <Sparkles className="h-4 w-4" /> : <Trash2 className="h-4 w-4" />}
              {import.meta.env.DEV ? 'Sample data' : 'Erase data'}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {import.meta.env.DEV && (
              <Button variant="outline" disabled={!!busy} onClick={() => setDemoOpen(true)}>
                {busy === 'demo' ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Sparkles className="mr-1.5 h-4 w-4" />} Load sample data
              </Button>
            )}
            {sync.mode === 'local' && (
              <Button variant="outline" className="text-destructive" disabled={!!busy} onClick={() => { setEraseText(''); setEraseOpen(true); }}>
                <Trash2 className="mr-1.5 h-4 w-4" /> Erase all data on this computer
              </Button>
            )}
          </CardContent>
        </Card>
      )}

      <ConfirmDialog
        open={!!discard}
        onOpenChange={(o) => !o && setDiscard(null)}
        title="Discard this change?"
        description="It will not reach the cloud. This PC goes back to the cloud's copy of the record at the next sync (or drops it, if the cloud never had it)."
        confirmText="Discard"
        destructive
        onConfirm={() =>
          run('discard', async () => {
            if (discard?.seq !== undefined) await discardFailedChange(discard.seq);
            await loadFailed();
            await syncNow();
          })
        }
      />
      <ConfirmDialog
        open={!!restoreFile}
        onOpenChange={(o) => !o && setRestoreFile(null)}
        title="Restore this backup?"
        description={`${restoreFile?.name || ''}: records missing here are added back${sync.mode === 'cloud' ? ' (and in the cloud)' : ''}. Records changed here after the backup keep their newer version. A copy of the data as it is now is saved first${desktopBackup ? ' in the backup folder' : ' (downloaded)'}, so the restore can be undone.`}
        confirmText="Restore"
        onConfirm={() =>
          run('restore', async () => {
            if (!restoreFile) return;
            const text = await restoreFile.text();
            if (!text.slice(0, 300).includes('"scooter-showroom-pos"')) throw new Error('This file is not a showroom backup.');
            // The data as it is now, first: a restore can always be undone.
            if (desktopBackup) await saveBackupNow(backupChunks, 'before-restore');
            else downloadText(`showroom-before-restore-${todayStr()}.json`, await exportBackup());
            const r = await restoreBackup(text);
            toast.success(`Restored ${r.restored} records.${r.kept ? ` ${r.kept} records already here (the same or newer) were left as they are.` : ''}`);
          })
        }
      />
      <ConfirmDialog
        open={demoOpen}
        onOpenChange={setDemoOpen}
        title="Load sample data?"
        description="Adds DemoRide practice stock, customers, sales and expenses. Do not load it into your real showroom data."
        confirmText="Load sample data"
        onConfirm={() =>
          run('demo', async () => {
            await loadDemoData();
            toast.success('Sample data loaded');
          })
        }
      />
      <ConfirmDialog
        open={eraseOpen}
        onOpenChange={setEraseOpen}
        title="Erase all data on this computer?"
        description="Every scooter, sale, receipt, customer and expense saved on this computer is deleted. This cannot be undone. Download a backup first."
        confirmText="Erase everything"
        destructive
        disabled={eraseText !== 'ERASE'}
        onConfirm={() =>
          run('erase', async () => {
            await eraseLocalData();
            toast.success('All data on this computer erased');
          })
        }
      >
        <Field label='Type ERASE to confirm'>
          <Input value={eraseText} onChange={(e) => setEraseText(e.target.value)} />
        </Field>
      </ConfirmDialog>
    </div>
  );
}

/** Own name and password (every role). */
export function MyAccountTab() {
  const { user, updateCredentials } = useAuth();
  const [fullName, setFullName] = useState(user?.fullName || '');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  if (!user) return null;

  const saveName = async () => {
    if (!fullName.trim()) return toast.error('Enter your name.');
    setBusy(true);
    try {
      if (await updateCredentials(user.email, { fullName: fullName.trim() })) {
        toast.success('Name saved');
      }
    } finally {
      setBusy(false);
    }
  };

  const savePassword = async () => {
    if (next.length < 6) return toast.error('The new password must be at least 6 characters.');
    if (next !== confirm) return toast.error('The two new passwords do not match.');
    setBusy(true);
    try {
      if (await updateCredentials(user.email, { password: next }, current)) {
        toast.success('Password changed');
        setCurrent('');
        setNext('');
        setConfirm('');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">My account</CardTitle>
          <CardDescription>
            {user.email} · {ROLE_LABEL[user.role]}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field label="Full name">
            <Input value={fullName} onChange={(e) => setFullName(e.target.value)} />
          </Field>
          <Button onClick={() => void saveName()} disabled={busy || fullName.trim() === user.fullName}>
            <Save className="mr-1.5 h-4 w-4" /> Save name
          </Button>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Change password</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Field label="Current password">
            <Input type="password" value={current} onChange={(e) => setCurrent(e.target.value)} autoComplete="current-password" />
          </Field>
          <Field label="New password" hint="At least 6 characters">
            <Input type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
          </Field>
          <Field label="New password again">
            <Input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </Field>
          <Button onClick={() => void savePassword()} disabled={busy || !current || !next}>
            Change password
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
