import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, FileText, Inbox, Pencil, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Avatar, EmptyState, Field, Page, PageHeader, Pill, REGISTRATION_LABEL, RegistrationBadge, StatTile } from '@/components/showroom/common';
import { daysSince } from '@/components/showroom/parties/partyUtils';
import { useShowroom } from '@/contexts/useShowroom';
import { revenueDate } from '@/lib/showroom/derive';
import { cmpText, dayOf, fmtDate, rs, todayStr } from '@/lib/showroom/format';
import { REGISTRATION_RULE, registrationGaps } from '@/lib/showroom/validation';
import { cn } from '@/lib/utils';
import type { Registration, RegistrationStatus } from '@/types/showroom';
import { useShowMore } from '@/components/showroom/showMore';

const STATUSES: RegistrationStatus[] = ['pending', 'applied', 'received', 'handed'];
const REG_ICON: Record<RegistrationStatus, JSX.Element> = { pending: <Clock />, applied: <FileText />, received: <Inbox />, handed: <CheckCircle2 /> };
const NEXT: Partial<Record<RegistrationStatus, RegistrationStatus>> = { pending: 'applied', applied: 'received', received: 'handed' };
const NEXT_LABEL: Partial<Record<RegistrationStatus, string>> = { pending: 'Mark applied', applied: 'Mark received', received: 'Mark handed over' };

export default function Registrations() {
  const { data, derived, updateRegistration } = useShowroom();
  const [view, setView] = useState<'pending' | 'all'>('pending');
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Registration | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const rows = useMemo(
    () =>
      data.registrations
        .filter((r) => !r.isDeleted)
        .map((r) => {
          const sale = derived.saleById.get(r.saleId);
          const customer = derived.customerById.get(r.customerId || sale?.customerId || '');
          const unit = r.unitId ? derived.unitById.get(r.unitId) : undefined;
          const model = derived.modelById.get(unit?.modelId || '');
          return { r, sale, customer, unit, model, returned: sale?.status === 'returned' || sale?.status === 'cancelled' };
        })
        .sort((a, b) => cmpText(a.sale ? revenueDate(a.sale) : '', b.sale ? revenueDate(b.sale) : '')),
    [data.registrations, derived]
  );

  const counts = useMemo(() => {
    const c: Record<RegistrationStatus, number> = { pending: 0, applied: 0, received: 0, handed: 0 };
    for (const x of rows) if (!x.returned) c[x.r.status]++;
    return c;
  }, [rows]);

  const shown = rows.filter((x) => {
    if (view === 'pending' && (x.r.status === 'handed' || x.returned)) return false;
    const t = q.trim().toLowerCase();
    if (!t) return true;
    return [x.sale?.number, x.customer?.name, x.customer?.phone, x.unit?.chassisNo, x.unit?.motorNo, x.r.registrationNo, x.r.plateNo]
      .filter(Boolean)
      .some((v) => String(v).toLowerCase().includes(t));
  });

  const advance = async (r: Registration) => {
    const next = NEXT[r.status];
    if (!next) return;
    // Received and handed over need the numbers: open the form to type them in.
    if ((next === 'received' || next === 'handed') && (!r.registrationNo?.trim() || !r.plateNo?.trim())) {
      setEditing({ ...r, status: next });
      toast.info('Enter the registration number and the number plate, then save.');
      return;
    }
    setBusyId(r.id);
    try {
      await updateRegistration(r.id, { status: next });
      toast.success(`Registration: ${REGISTRATION_LABEL[next]}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusyId(null);
    }
  };

  const { visible, more } = useShowMore(shown);
  return (
    <Page>
      <PageHeader
        title="Registration & number plates"
        icon={<FileText className="h-5 w-5" />}
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {STATUSES.map((s) => (
          <StatTile key={s} label={REGISTRATION_LABEL[s]} icon={REG_ICON[s]} value={counts[s]} tone={s === 'pending' && counts[s] ? 'bad' : s === 'applied' && counts[s] ? 'warn' : undefined} />
        ))}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <ToggleGroup type="single" value={view} onValueChange={(v) => v && setView(v as 'pending' | 'all')} variant="outline" size="sm">
          <ToggleGroupItem value="pending">Pending</ToggleGroupItem>
          <ToggleGroupItem value="all">All</ToggleGroupItem>
        </ToggleGroup>
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Sale, customer, chassis, registration or plate no." className="pl-9" />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={<FileText className="h-8 w-8" />}
          title={view === 'pending' ? 'No pending registrations' : 'No registrations yet'}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Sale</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Scooter</TableHead>
                <TableHead className="text-right">Fee / plate</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Reg. no / plate</TableHead>
                <TableHead className="text-right">Days</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map(({ r, sale, customer, unit, model, returned }) => {
                const saleDay = sale ? dayOf(revenueDate(sale)) : '';
                const age = r.status === 'handed' ? daysSince(saleDay, r.handedDate || todayStr()) : daysSince(saleDay);
                return (
                  <TableRow key={r.id} className={cn(returned && 'text-muted-foreground')}>
                    <TableCell className="whitespace-nowrap">
                      {sale ? (
                        <Link to={`/sales/${sale.id}`} className="font-mono text-xs font-medium hover:text-primary">
                          {sale.number}
                        </Link>
                      ) : (
                        '-'
                      )}
                      <div className="text-[13px] text-muted-foreground">{fmtDate(saleDay)}</div>
                      {returned && <div className="text-xs">(sale {sale?.status})</div>}
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Avatar name={customer?.name || '-'} />
                        <div className="min-w-0">
                          {customer ? (
                            <Link to={`/customers/${customer.id}`} className="font-semibold hover:text-primary">
                              {customer.name}
                            </Link>
                          ) : (
                            '-'
                          )}
                          <div className="whitespace-nowrap text-[13px] text-muted-foreground">{customer?.phone}</div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="text-[13.5px]">
                      <div className="font-medium">{model ? `${model.brand} ${model.name}` : '-'}</div>
                      {unit && (
                        <div className="font-mono text-xs text-muted-foreground">
                          <Link to={`/stock/units/${unit.id}`} className="hover:text-primary">
                            {unit.chassisNo}
                          </Link>
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right text-xs tabular-nums">
                      {rs(r.registrationFee)}
                      <div className="text-muted-foreground">{rs(r.plateCharge)}</div>
                    </TableCell>
                    <TableCell>
                      <RegistrationBadge status={r.status} />
                      {(() => {
                        const gaps = registrationGaps(r, derived);
                        return gaps.length ? <div className="mt-1 text-xs font-medium text-destructive">Wrong: {gaps.join(', ')}</div> : null;
                      })()}
                      {/* When each step happened, under the status it led to. */}
                      <div className="mt-1 whitespace-nowrap text-xs text-muted-foreground">
                        {r.appliedDate && <div>Applied {fmtDate(r.appliedDate)}</div>}
                        {r.receivedDate && <div>Received {fmtDate(r.receivedDate)}</div>}
                        {r.handedDate && <div>Handed {fmtDate(r.handedDate)}</div>}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs">
                      {r.registrationNo || '-'}
                      <div className="text-muted-foreground">{r.plateNo || '-'}</div>
                    </TableCell>
                    <TableCell className="text-right">
                      <Pill tone={r.status !== 'handed' && age > 30 ? 'bad' : 'muted'}>{age} days</Pill>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right">
                      {NEXT[r.status] && !returned && !unit && <span className="mr-2 text-xs text-muted-foreground">Deliver the scooter first</span>}
                      {NEXT[r.status] && !returned && unit && (
                        <Button size="sm" className="mr-1 bg-primary/10 text-primary shadow-none hover:bg-primary hover:text-primary-foreground" disabled={busyId === r.id} onClick={() => void advance(r)}>
                          {NEXT_LABEL[r.status]} <ArrowRight className="ml-1 h-3.5 w-3.5" />
                        </Button>
                      )}
                      <Button variant="ghost" size="icon" title="Edit" onClick={() => setEditing(r)}>
                        <Pencil className="h-4 w-4" />
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {more}
        </div>
      )}

      <RegistrationDialog registration={editing} onOpenChange={(o) => !o && setEditing(null)} />
    </Page>
  );
}

function RegistrationDialog({ registration, onOpenChange }: { registration: Registration | null; onOpenChange: (o: boolean) => void }) {
  const { updateRegistration, derived } = useShowroom();
  const [form, setForm] = useState<Partial<Registration>>({});
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);
  if ((registration?.id || null) !== lastId) {
    setLastId(registration?.id || null);
    if (registration) setForm({ ...registration });
  }
  const set = (patch: Partial<Registration>) => setForm((f) => ({ ...f, ...patch }));
  const sale = registration ? derived.saleById.get(registration.saleId) : undefined;

  const submit = async () => {
    if (!registration) return;
    setBusy(true);
    try {
      await updateRegistration(registration.id, {
        status: form.status,
        registrationNo: form.registrationNo?.trim() || undefined,
        plateNo: form.plateNo?.trim() || undefined,
        appliedDate: form.appliedDate || undefined,
        receivedDate: form.receivedDate || undefined,
        handedDate: form.handedDate || undefined,
        notes: form.notes?.trim() || undefined,
      });
      toast.success('Registration updated');
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!registration} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Registration {sale ? `· ${sale.number}` : ''}</DialogTitle>
          <DialogDescription>
            Fee {rs(registration?.registrationFee || 0)} · plate {rs(registration?.plateCharge || 0)}.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Status" className="sm:col-span-2" hint={REGISTRATION_RULE}>
            <Select value={form.status} onValueChange={(v) => set({ status: v as RegistrationStatus })}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {REGISTRATION_LABEL[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Registration no." required={form.status === 'received' || form.status === 'handed'}>
            <Input value={form.registrationNo || ''} onChange={(e) => set({ registrationNo: e.target.value })} />
          </Field>
          <Field label="Number plate" required={form.status === 'received' || form.status === 'handed'}>
            <Input value={form.plateNo || ''} onChange={(e) => set({ plateNo: e.target.value.toUpperCase() })} placeholder="e.g. LEB-26-1234" />
          </Field>
          <Field label="Applied on">
            <Input type="date" value={form.appliedDate || ''} onChange={(e) => set({ appliedDate: e.target.value })} />
          </Field>
          <Field label="Received on">
            <Input type="date" value={form.receivedDate || ''} onChange={(e) => set({ receivedDate: e.target.value })} />
          </Field>
          <Field label="Handed to customer on">
            <Input type="date" value={form.handedDate || ''} onChange={(e) => set({ handedDate: e.target.value })} />
          </Field>
          <Field label="Notes" className="sm:col-span-2">
            <Textarea value={form.notes || ''} onChange={(e) => set({ notes: e.target.value })} rows={2} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy}>
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
