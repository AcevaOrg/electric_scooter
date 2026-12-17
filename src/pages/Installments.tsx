import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarClock, CalendarDays, HandCoins, Printer, Wallet } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Avatar, EmptyState, Page, PageHeader, SaleStatusBadge, StatTile } from '@/components/showroom/common';
import { ReceivePaymentDialog } from '@/components/showroom/PaymentDialogs';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { type InstallmentFin, daysOf } from '@/lib/showroom/derive';
import { addPeriods } from '@/lib/showroom/installments';
import { cmpText, fmtDate, parseDay, rs, todayStr } from '@/lib/showroom/format';
import { printReport, type ReportColumn } from '@/lib/reportExport';
import { cn } from '@/lib/utils';
import type { Customer, Installment, Sale } from '@/types/showroom';
import { ShowMore } from '@/components/showroom/showMore';

interface InstRow {
  inst: Installment;
  sale: Sale;
  customer?: Customer;
  scooter: string;
  model: string;
  chassis: string;
  fin: InstallmentFin;
}

type Tab = 'now' | 'week' | 'upcoming' | 'promised' | 'plans';

function addDays(day: string, n: number): string {
  const d = parseDay(day);
  d.setDate(d.getDate() + n);
  return todayStr(d);
}

function daysBetween(from: string, to: string): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / 86400000);
}

/** Old links (?tab=overdue / ?tab=today) open the "Collect now" list. */
function tabFromUrl(v: string | null): Tab {
  if (v === 'week' || v === 'upcoming' || v === 'promised' || v === 'plans') return v;
  return 'now';
}

type PillTone = 'bad' | 'warn' | 'muted';
const PILL: Record<PillTone, string> = {
  bad: 'bg-destructive/10 text-destructive',
  warn: 'bg-warning/10 text-warning',
  muted: 'bg-muted text-muted-foreground',
};

/** Small rounded status (5 days late, Due today, In 3 days). */
function DuePill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[12.5px] font-semibold', PILL[tone])}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-80" />
      {children}
    </span>
  );
}

/** Avatar, name (opens the customer) and one line under it. */
function CustomerCell({ customer, sub }: { customer?: Customer; sub?: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <Avatar name={customer?.name || '-'} className="h-10 w-10" />
      <div className="min-w-0">
        {customer ? (
          <Link to={`/customers/${customer.id}`} className="font-semibold leading-snug hover:text-primary">
            {customer.name}
          </Link>
        ) : (
          '-'
        )}
        {sub && <div className="whitespace-nowrap text-[13px] text-muted-foreground">{sub}</div>}
      </div>
    </div>
  );
}

/** Collect is soft blue, so a long list stays calm; it fills in on hover. */
function CollectButton({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" onClick={onClick} className="gap-1.5 bg-primary/10 px-3.5 text-primary shadow-none hover:bg-primary hover:text-primary-foreground">
      <HandCoins className="h-4 w-4" /> Collect
    </Button>
  );
}

export default function Installments() {
  const { data, derived, settings } = useShowroom();
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const [collect, setCollect] = useState<{ customerId: string; saleId: string } | null>(null);
  const [tab, setTabState] = useState<Tab>(() => tabFromUrl(params.get('tab')));
  useEffect(() => setTabState(tabFromUrl(params.get('tab'))), [params]);
  const setTab = (t: string) => {
    setTabState(t as Tab);
    const next = new URLSearchParams(params);
    next.set('tab', t);
    setParams(next, { replace: true });
  };
  const today = derived.today;
  const weekEnd = addDays(today, 7);

  const scooterOf = (sale: Sale) => {
    const line = sale.lines.find((l) => l.kind === 'unit');
    const u = line?.unitId ? derived.unitById.get(line.unitId) : undefined;
    const m = derived.modelById.get(line?.modelId || u?.modelId || '');
    const model = m ? `${m.brand} ${m.name}` : line?.description || 'scooter';
    return { scooter: `${m ? `${m.brand} ${m.name}` : line?.description || '-'}${u ? ` · ${u.chassisNo}` : ''}`, model, chassis: u?.chassisNo || '' };
  };

  const open = useMemo<InstRow[]>(() => {
    const rows: InstRow[] = [];
    // Only installments still to be paid, not every installment ever made.
    for (const inst of derived.openInstallments.values()) {
      const fin = derived.instFin.get(inst.id);
      const sale = derived.saleById.get(inst.saleId);
      if (!fin || !sale || sale.status === 'returned' || sale.status === 'cancelled' || fin.remaining <= 0.5) continue;
      rows.push({ inst, sale, customer: derived.customerById.get(sale.customerId), fin, ...scooterOf(sale) });
    }
    return rows.sort((a, b) => cmpText(a.inst.dueDate, b.inst.dueDate) || a.inst.seq - b.inst.seq || cmpText(a.sale.number, b.sale.number));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived]);

  const dueToday = useMemo(() => open.filter((r) => r.fin.state === 'due_today'), [open]);
  const overdue = useMemo(() => open.filter((r) => r.fin.state === 'overdue').sort((a, b) => b.fin.daysLate - a.fin.daysLate), [open]);
  // Collect now: the latest first, then those due today.
  const now = useMemo(() => [...overdue, ...dueToday], [overdue, dueToday]);
  const week = useMemo(
    () => open.filter((r) => r.fin.state === 'overdue' || (r.inst.dueDate >= today && r.inst.dueDate <= weekEnd)),
    [open, today, weekEnd]
  );
  const upcoming = useMemo(() => {
    // The next unpaid installment of each plan that is not yet due.
    const seen = new Set<string>();
    const out: InstRow[] = [];
    for (const r of open) {
      if (r.fin.state !== 'upcoming' || seen.has(r.sale.id)) continue;
      seen.add(r.sale.id);
      out.push(r);
    }
    return out;
  }, [open]);

  const promised = useMemo(
    () =>
      data.sales
        .filter((s) => !s.isDeleted && !s.plan && s.promisedDate && (s.status === 'open' || s.status === 'paid'))
        .map((s) => ({ sale: s, fin: derived.saleFin.get(s.id)!, customer: derived.customerById.get(s.customerId), ...scooterOf(s) }))
        .filter((r) => r.fin && r.fin.balance > 0.5)
        .sort((a, b) => cmpText(a.sale.promisedDate, b.sale.promisedDate)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.sales, derived]
  );

  const plans = useMemo(
    () =>
      data.sales
        .filter((s) => !s.isDeleted && s.plan && s.status !== 'cancelled')
        .map((s) => {
          const insts = derived.installmentsBySale.get(s.id) || [];
          const next = insts.find((i) => (derived.instFin.get(i.id)?.remaining || 0) > 0.5);
          const overdueCount = insts.filter((i) => derived.instFin.get(i.id)?.state === 'overdue').length;
          const paidCount = insts.filter((i) => derived.instFin.get(i.id)?.state === 'paid').length;
          return { sale: s, fin: derived.saleFin.get(s.id)!, customer: derived.customerById.get(s.customerId), next, overdueCount, paidCount, count: insts.length, ...scooterOf(s) };
        })
        .sort((a, b) => b.overdueCount - a.overdueCount || cmpText(a.next?.dueDate || '9', b.next?.dueDate || '9')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.sales, derived]
  );

  const collectedThisMonth = useMemo(() => {
    const month = today.slice(0, 7);
    let t = 0;
    // Only this month's receipts, from the by-day index.
    for (const list of daysOf(derived.paymentsByDay, `${month}-01`, `${month}-31`)) {
      for (const p of list) {
        if (p.reversalOfId || derived.reversedIds.has(p.id) || p.direction !== 'in' || p.partyType !== 'customer') continue;
        for (const a of p.allocations || []) if (a.installmentId) t += a.amount;
      }
    }
    return t;
  }, [derived, today]);

  const sum = (rows: InstRow[]) => rows.reduce((t, r) => t + r.fin.remaining, 0);

  const printList = (title: string, rows: InstRow[]) => {
    const columns: ReportColumn<InstRow>[] = [
      { header: 'Customer', value: (r) => r.customer?.name || '-' },
      { header: 'Phone', value: (r) => r.customer?.phone || '' },
      { header: 'Sale', value: (r) => r.sale.number },
      { header: 'Scooter', value: (r) => r.scooter },
      { header: 'No.', value: (r) => r.inst.seq, format: 'number' },
      { header: 'Due date', value: (r) => r.inst.dueDate, format: 'date' },
      { header: 'Late fee', value: (r) => r.inst.lateFee || null, format: 'money' },
      { header: 'Remaining', value: (r) => r.fin.remaining, format: 'money' },
      { header: 'Days late', value: (r) => r.fin.daysLate || null, format: 'number' },
      { header: 'Remarks', value: () => '' },
    ];
    printReport({
      title,
      storeName: settings.storeName,
      subtitle: `As of ${fmtDate(today)}`,
      summary: [
        ['Installments', String(rows.length)],
        ['Amount to recover', rs(sum(rows))],
      ],
      columns,
      rows,
      footer: ['', '', '', '', '', '', '', sum(rows), '', ''],
    });
  };

  const whenText = (r: InstRow): { text: string; tone: PillTone } => {
    if (r.fin.state === 'overdue') return { text: `${r.fin.daysLate} day${r.fin.daysLate === 1 ? '' : 's'} late`, tone: 'bad' };
    if (r.fin.state === 'due_today') return { text: 'Due today', tone: 'warn' };
    const n = daysBetween(today, r.inst.dueDate);
    return { text: n === 1 ? 'Tomorrow' : `In ${n} days`, tone: 'muted' };
  };

  const instTable = (rows: InstRow[], emptyTitle: string, emptyText?: string) =>
    rows.length === 0 ? (
      <EmptyState icon={<CalendarClock className="h-8 w-8" />} title={emptyTitle} text={emptyText} />
    ) : (
      <ShowMore rows={rows}>
        {(visible, more) => (
          <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Customer</TableHead>
                  <TableHead>Scooter</TableHead>
                  <TableHead>Installment</TableHead>
                  <TableHead>Due date</TableHead>
                  <TableHead className="text-right">To collect</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((r) => {
                  const when = whenText(r);
                  return (
                    <TableRow key={r.inst.id}>
                      <TableCell>
                        <CustomerCell customer={r.customer} sub={r.customer?.phone} />
                      </TableCell>
                      <TableCell>
                        <div className="max-w-[240px] truncate font-medium">{r.model}</div>
                        <Link to={`/sales/${r.sale.id}`} className="text-[13px] text-muted-foreground hover:text-primary">
                          Sale {r.sale.number}
                        </Link>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <span className="font-semibold tabular-nums">{r.inst.seq}</span>
                        <span className="text-muted-foreground"> of {r.sale.plan?.count}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <DuePill tone={when.tone}>{when.text}</DuePill>
                        <div className="mt-1 text-[13px] text-muted-foreground">{fmtDate(r.inst.dueDate)}</div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <div className="text-[16px] font-bold tabular-nums">{rs(r.fin.remaining)}</div>
                        {r.fin.isPartial && <div className="text-[13px] text-muted-foreground">part paid</div>}
                        {(r.inst.lateFee || 0) > 0 && <div className="text-[13px] text-muted-foreground">incl. {rs(r.inst.lateFee || 0)} late fee</div>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <div className="flex items-center justify-end gap-1">
                          {can.receivePayments && <CollectButton onClick={() => setCollect({ customerId: r.sale.customerId, saleId: r.sale.id })} />}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
            {more}
          </div>
        )}
      </ShowMore>
    );

  // The two collection lists can be printed; the button sits beside the tabs.
  const printable =
    tab === 'now'
      ? { title: 'Installments to collect', rows: now, note: '' }
      : tab === 'week'
        ? { title: `Recovery list: late and due by ${fmtDate(weekEnd)}`, rows: week, note: `Due up to ${fmtDate(weekEnd)}` }
        : null;

  return (
    <Page>
      <PageHeader title="Installments" icon={<CalendarClock className="h-5 w-5" />} />

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Late" value={rs(sum(overdue))} hint={`${overdue.length} installment${overdue.length === 1 ? '' : 's'}`} tone={overdue.length ? 'bad' : undefined} icon={<AlertTriangle className="h-4 w-4" />} onClick={() => setTab('now')} />
        <StatTile label="Due today" value={rs(sum(dueToday))} hint={`${dueToday.length} installment${dueToday.length === 1 ? '' : 's'}`} tone={dueToday.length ? 'warn' : undefined} icon={<CalendarDays className="h-4 w-4" />} onClick={() => setTab('now')} />
        <StatTile label="Collected this month" value={rs(collectedThisMonth)} tone="good" icon={<Wallet className="h-4 w-4" />} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <div className="mb-4 flex flex-wrap items-center gap-3">
        <TabsList className="h-auto max-w-full flex-wrap">
          <TabsTrigger value="now">Collect now ({now.length})</TabsTrigger>
          <TabsTrigger value="week">This week ({week.length})</TabsTrigger>
          <TabsTrigger value="upcoming">Coming up ({upcoming.length})</TabsTrigger>
          {(promised.length > 0 || tab === 'promised') && <TabsTrigger value="promised">Promised to pay ({promised.length})</TabsTrigger>}
          <TabsTrigger value="plans">All plans ({plans.length})</TabsTrigger>
        </TabsList>
          {printable && (
            <div className="ml-auto flex items-center gap-3">
              {printable.note && <span className="text-[14px] text-muted-foreground">{printable.note}</span>}
              <Button variant="outline" size="sm" disabled={!printable.rows.length} onClick={() => printList(printable.title, printable.rows)}>
                <Printer className="h-4 w-4" /> Print list
              </Button>
            </div>
          )}
        </div>

        <TabsContent value="now">
          {instTable(now, 'Nothing to collect today', 'No installment is late or due today.')}
        </TabsContent>
        <TabsContent value="week">
          {instTable(week, 'Nothing to collect this week')}
        </TabsContent>
        <TabsContent value="upcoming">
          {instTable(upcoming, 'No upcoming installments')}
        </TabsContent>

        <TabsContent value="promised">
          {promised.length === 0 ? (
            <EmptyState title="No promised payments" />
          ) : (
            <ShowMore rows={promised}>
              {(visiblePromised, more) => (
                <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Customer</TableHead>
                        <TableHead>Scooter</TableHead>
                        <TableHead>Promised date</TableHead>
                        <TableHead className="text-right">To collect</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visiblePromised.map((r) => {
                        const late = (r.sale.promisedDate || '') < today;
                        const gap = r.sale.promisedDate ? daysBetween(today, r.sale.promisedDate) : 0;
                        const pill = late
                          ? `${-gap} day${gap === -1 ? '' : 's'} late`
                          : gap === 0
                            ? 'Today'
                            : gap === 1
                              ? 'Tomorrow'
                              : `In ${gap} days`;
                        return (
                          <TableRow key={r.sale.id}>
                            <TableCell>
                              <CustomerCell customer={r.customer} sub={r.customer?.phone} />
                            </TableCell>
                            <TableCell>
                              <div className="max-w-[240px] truncate font-medium">{r.model}</div>
                              <Link to={`/sales/${r.sale.id}`} className="text-[13px] text-muted-foreground hover:text-primary">
                                Sale {r.sale.number}
                              </Link>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <DuePill tone={late ? 'bad' : gap === 0 ? 'warn' : 'muted'}>{pill}</DuePill>
                              <div className="mt-1 text-[13px] text-muted-foreground">{fmtDate(r.sale.promisedDate)}</div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right text-[16px] font-bold tabular-nums">{rs(r.fin.balance)}</TableCell>
                            <TableCell className="whitespace-nowrap text-right">
                              <div className="flex items-center justify-end gap-1">
                                {can.receivePayments && <CollectButton onClick={() => setCollect({ customerId: r.sale.customerId, saleId: r.sale.id })} />}
                              </div>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  {more}
                </div>
              )}
            </ShowMore>
          )}
        </TabsContent>

        <TabsContent value="plans">
          {plans.length === 0 ? (
            <EmptyState title="No installment plans yet" />
          ) : (
            <ShowMore rows={plans}>
              {(visiblePlans, more) => (
                <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Customer</TableHead>
                        <TableHead>Scooter</TableHead>
                        <TableHead>Plan</TableHead>
                        <TableHead>Paid</TableHead>
                        <TableHead className="text-right">Still to pay</TableHead>
                        <TableHead>Next due</TableHead>
                        <TableHead />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {visiblePlans.map((p) => {
                        const plan = p.sale.plan!;
                        const lastDue = addPeriods(plan.firstDueDate, plan.count - 1, plan.frequency);
                        const owes = p.fin.balance > 0.5 && p.sale.status !== 'returned';
                        return (
                          <TableRow key={p.sale.id}>
                            <TableCell>
                              <CustomerCell
                                customer={p.customer}
                                sub={
                                  <Link to={`/sales/${p.sale.id}`} className="hover:text-primary">
                                    Sale {p.sale.number}
                                  </Link>
                                }
                              />
                            </TableCell>
                            <TableCell>
                              <div className="max-w-[220px] truncate font-medium">{p.model}</div>
                            </TableCell>
                            <TableCell className="min-w-[180px]">
                              {plan.count} × {rs(plan.installmentAmount)} {plan.frequency === 'weekly' ? 'weekly' : 'monthly'}
                              <div className="text-[13px] text-muted-foreground">
                                {fmtDate(plan.firstDueDate)} → {fmtDate(lastDue)}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              {/* How much of the plan is paid: a short bar and the count. */}
                              <div className="flex items-center gap-2.5">
                                <span className="block h-1.5 w-12 overflow-hidden rounded-full bg-muted">
                                  <span className="block h-full rounded-full bg-success" style={{ width: `${p.count ? Math.round((p.paidCount / p.count) * 100) : 0}%` }} />
                                </span>
                                <span className="text-[13.5px] tabular-nums">
                                  <span className="font-semibold">{p.paidCount}</span>
                                  <span className="text-muted-foreground"> of {p.count}</span>
                                </span>
                              </div>
                            </TableCell>
                            <TableCell className={cn('text-right font-bold tabular-nums', owes && 'text-destructive')}>{rs(p.fin.balance)}</TableCell>
                            <TableCell className="whitespace-nowrap">
                              {p.next ? fmtDate(p.next.dueDate) : '-'}
                              {p.overdueCount > 0 && (
                                <div className="mt-1">
                                  <DuePill tone="bad">{p.overdueCount} late</DuePill>
                                </div>
                              )}
                            </TableCell>
                            <TableCell className="whitespace-nowrap text-right">
                              {owes && can.receivePayments ? (
                                <CollectButton onClick={() => setCollect({ customerId: p.sale.customerId, saleId: p.sale.id })} />
                              ) : (
                                <SaleStatusBadge status={p.fin.status} />
                              )}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                  {more}
                </div>
              )}
            </ShowMore>
          )}
        </TabsContent>
      </Tabs>

      {collect && (
        <ReceivePaymentDialog open={!!collect} onOpenChange={(o) => !o && setCollect(null)} customerId={collect.customerId} saleId={collect.saleId} />
      )}
    </Page>
  );
}
