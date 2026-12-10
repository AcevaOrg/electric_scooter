import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, CalendarClock, CalendarDays, HandCoins, MessageCircle, MessageSquare, Printer, Wallet } from 'lucide-react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, Page, PageHeader, SaleStatusBadge, StatTile } from '@/components/showroom/common';
import { ReceivePaymentDialog } from '@/components/showroom/PaymentDialogs';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { type InstallmentFin, daysOf } from '@/lib/showroom/derive';
import { addPeriods } from '@/lib/showroom/installments';
import { cmpText, fmtDate, parseDay, rs, todayStr } from '@/lib/showroom/format';
import { fillTemplate, openWhatsApp } from '@/lib/showroom/messaging';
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

export default function Installments() {
  const { data, derived, settings, logMessage } = useShowroom();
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

  const dueToday = open.filter((r) => r.fin.state === 'due_today');
  const overdue = open.filter((r) => r.fin.state === 'overdue').sort((a, b) => b.fin.daysLate - a.fin.daysLate);
  // Collect now: the latest first, then those due today.
  const now = useMemo(() => [...overdue, ...dueToday], [overdue, dueToday]);
  const week = open.filter((r) => r.fin.state === 'overdue' || (r.inst.dueDate >= today && r.inst.dueDate <= weekEnd));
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

  const sendWhatsApp = (r: InstRow) => {
    if (!r.customer?.phone) {
      toast.error('This customer has no phone number.');
      return;
    }
    const template = r.fin.state === 'overdue' ? settings.messaging.overdueTemplate : settings.messaging.reminderTemplate;
    const text = fillTemplate(template, {
      name: r.customer.name,
      seq: r.inst.seq,
      amount: rs(r.fin.remaining),
      model: r.model,
      date: fmtDate(r.inst.dueDate),
      store: settings.storeName,
    });
    openWhatsApp(r.customer.phone, text);
    void logMessage({ channel: 'whatsapp', recipient: r.customer.phone, customerId: r.customer.id, text, status: 'opened', relatedType: 'installment', relatedId: r.inst.id });
  };

  const sendSms = (r: InstRow) => {
    if (!r.customer?.phone) {
      toast.error('This customer has no phone number.');
      return;
    }
    const template = r.fin.state === 'overdue' ? settings.messaging.overdueTemplate : settings.messaging.reminderTemplate;
    const text = fillTemplate(template, {
      name: r.customer.name,
      seq: r.inst.seq,
      amount: rs(r.fin.remaining),
      model: r.model,
      date: fmtDate(r.inst.dueDate),
      store: settings.storeName,
    });
    void logMessage({ channel: 'sms', recipient: r.customer.phone, customerId: r.customer.id, text, status: 'queued', relatedType: 'installment', relatedId: r.inst.id });
    toast.success('SMS reminder queued.');
  };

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

  const whenText = (r: InstRow) => {
    if (r.fin.state === 'overdue') return { text: `${r.fin.daysLate} day${r.fin.daysLate === 1 ? '' : 's'} late`, cls: 'text-destructive font-semibold' };
    if (r.fin.state === 'due_today') return { text: 'Due today', cls: 'text-warning font-semibold' };
    const n = daysBetween(today, r.inst.dueDate);
    return { text: n === 1 ? 'Tomorrow' : `In ${n} days`, cls: 'text-muted-foreground' };
  };

  const instTable = (rows: InstRow[], emptyTitle: string, emptyText?: string) =>
    rows.length === 0 ? (
      <EmptyState icon={<CalendarClock className="h-8 w-8" />} title={emptyTitle} text={emptyText} />
    ) : (
      <ShowMore rows={rows}>
        {(visible, more) => (
          <div className="overflow-x-auto rounded-lg border bg-card">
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
                        {r.customer ? (
                          <Link to={`/customers/${r.customer.id}`} className="font-semibold hover:underline">
                            {r.customer.name}
                          </Link>
                        ) : (
                          '-'
                        )}
                        <div className="text-sm text-muted-foreground">{r.customer?.phone}</div>
                      </TableCell>
                      <TableCell>
                        <div className="max-w-[240px] truncate">{r.model}</div>
                        <Link to={`/sales/${r.sale.id}`} className="text-sm text-muted-foreground hover:text-primary hover:underline">
                          Sale {r.sale.number}
                        </Link>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {r.inst.seq} of {r.sale.plan?.count}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <div>{fmtDate(r.inst.dueDate)}</div>
                        <div className={cn('text-sm', when.cls)}>{when.text}</div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <div className="text-base font-bold tabular-nums">{rs(r.fin.remaining)}</div>
                        {(r.inst.lateFee || 0) > 0 && <div className="text-sm text-destructive">incl. late fee {rs(r.inst.lateFee || 0)}</div>}
                        {r.fin.isPartial && <div className="text-sm text-muted-foreground">part paid</div>}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right">
                        <div className="flex justify-end gap-1.5">
                          {can.receivePayments && (
                            <Button onClick={() => setCollect({ customerId: r.sale.customerId, saleId: r.sale.id })}>
                              <HandCoins className="h-4 w-4" /> Collect
                            </Button>
                          )}
                          <Button variant="outline" title="Send a WhatsApp reminder" onClick={() => sendWhatsApp(r)} disabled={!r.customer?.phone}>
                            <MessageCircle className="h-4 w-4" /> Remind
                          </Button>
                          {settings.messaging.smsEnabled && (
                            <Button variant="ghost" size="icon" title="Queue an SMS reminder" onClick={() => sendSms(r)} disabled={!r.customer?.phone}>
                              <MessageSquare className="h-4 w-4" />
                            </Button>
                          )}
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

  const listHeader = (text: string, title: string, rows: InstRow[]) => (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
      <p className="text-[15px] text-muted-foreground">{text}</p>
      <Button variant="outline" size="sm" disabled={!rows.length} onClick={() => printList(title, rows)}>
        <Printer className="h-4 w-4" /> Print list
      </Button>
    </div>
  );

  return (
    <Page>
      <PageHeader title="Installments" icon={<CalendarClock className="h-5 w-5" />} />

      <div className="mb-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Late" value={rs(sum(overdue))} hint={`${overdue.length} installment${overdue.length === 1 ? '' : 's'}`} tone={overdue.length ? 'bad' : undefined} icon={<AlertTriangle className="h-4 w-4" />} onClick={() => setTab('now')} />
        <StatTile label="Due today" value={rs(sum(dueToday))} hint={`${dueToday.length} installment${dueToday.length === 1 ? '' : 's'}`} tone={dueToday.length ? 'warn' : undefined} icon={<CalendarDays className="h-4 w-4" />} onClick={() => setTab('now')} />
        <StatTile label="Collected this month" value={rs(collectedThisMonth)} tone="good" icon={<Wallet className="h-4 w-4" />} />
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4 flex h-auto flex-wrap">
          <TabsTrigger value="now">Collect now ({now.length})</TabsTrigger>
          <TabsTrigger value="week">This week ({week.length})</TabsTrigger>
          <TabsTrigger value="upcoming">Coming up ({upcoming.length})</TabsTrigger>
          {(promised.length > 0 || tab === 'promised') && <TabsTrigger value="promised">Promised to pay ({promised.length})</TabsTrigger>}
          <TabsTrigger value="plans">All plans ({plans.length})</TabsTrigger>
        </TabsList>

        <TabsContent value="now">
          {listHeader('Late ones first.', 'Installments to collect', now)}
          {instTable(now, 'Nothing to collect today', 'No installment is late or due today.')}
        </TabsContent>
        <TabsContent value="week">
          {listHeader(`Due up to ${fmtDate(weekEnd)}, late ones first.`, `Recovery list: late and due by ${fmtDate(weekEnd)}`, week)}
          {instTable(week, 'Nothing to collect this week')}
        </TabsContent>
        <TabsContent value="upcoming">
          {instTable(upcoming, 'No upcoming installments')}
        </TabsContent>

        <TabsContent value="promised">
          {promised.length === 0 ? (
            <EmptyState title="No promised payments" />
          ) : (
            <div className="overflow-x-auto rounded-lg border bg-card">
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
                  {promised.map((r) => {
                    const late = (r.sale.promisedDate || '') < today;
                    return (
                      <TableRow key={r.sale.id}>
                        <TableCell>
                          {r.customer ? (
                            <Link to={`/customers/${r.customer.id}`} className="font-semibold hover:underline">
                              {r.customer.name}
                            </Link>
                          ) : (
                            '-'
                          )}
                          <div className="text-sm text-muted-foreground">{r.customer?.phone}</div>
                        </TableCell>
                        <TableCell>
                          <div className="max-w-[240px] truncate">{r.model}</div>
                          <Link to={`/sales/${r.sale.id}`} className="text-sm text-muted-foreground hover:text-primary hover:underline">
                            Sale {r.sale.number}
                          </Link>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <div>{fmtDate(r.sale.promisedDate)}</div>
                          {late && <div className="text-sm font-semibold text-destructive">Date passed</div>}
                        </TableCell>
                        <TableCell className="text-right text-base font-bold tabular-nums">{rs(r.fin.balance)}</TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          <div className="flex justify-end gap-1.5">
                            {can.receivePayments && (
                              <Button onClick={() => setCollect({ customerId: r.sale.customerId, saleId: r.sale.id })}>
                                <HandCoins className="h-4 w-4" /> Collect
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              title="Send a WhatsApp reminder"
                              disabled={!r.customer?.phone}
                              onClick={() => {
                                if (!r.customer?.phone) return;
                                const text = `Dear ${r.customer.name}, the balance of ${rs(r.fin.balance)} for ${r.model} (${r.sale.number}) was promised for ${fmtDate(r.sale.promisedDate)}. Please clear it. - ${settings.storeName}`;
                                openWhatsApp(r.customer.phone, text);
                                void logMessage({ channel: 'whatsapp', recipient: r.customer.phone, customerId: r.customer.id, text, status: 'opened', relatedType: 'sale', relatedId: r.sale.id });
                              }}
                            >
                              <MessageCircle className="h-4 w-4" /> Remind
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>

        <TabsContent value="plans">
          {plans.length === 0 ? (
            <EmptyState title="No installment plans yet" />
          ) : (
            <div className="overflow-x-auto rounded-lg border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Customer</TableHead>
                    <TableHead>Scooter</TableHead>
                    <TableHead>Plan</TableHead>
                    <TableHead className="text-center">Paid</TableHead>
                    <TableHead className="text-right">Still to pay</TableHead>
                    <TableHead>Next due</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plans.map((p) => {
                    const plan = p.sale.plan!;
                    const lastDue = addPeriods(plan.firstDueDate, plan.count - 1, plan.frequency);
                    const owes = p.fin.balance > 0.5 && p.sale.status !== 'returned';
                    return (
                      <TableRow key={p.sale.id}>
                        <TableCell>
                          {p.customer ? (
                            <Link to={`/customers/${p.customer.id}`} className="font-semibold hover:underline">
                              {p.customer.name}
                            </Link>
                          ) : (
                            '-'
                          )}
                          <div>
                            <Link to={`/sales/${p.sale.id}`} className="text-sm text-muted-foreground hover:text-primary hover:underline">
                              Sale {p.sale.number}
                            </Link>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="max-w-[220px] truncate">{p.model}</div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {plan.count} × {rs(plan.installmentAmount)} {plan.frequency === 'weekly' ? 'weekly' : 'monthly'}
                          <div className="text-sm text-muted-foreground">
                            {fmtDate(plan.firstDueDate)} → {fmtDate(lastDue)}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-center tabular-nums">
                          {p.paidCount} of {p.count}
                        </TableCell>
                        <TableCell className={cn('text-right font-bold tabular-nums', owes && 'text-destructive')}>{rs(p.fin.balance)}</TableCell>
                        <TableCell className="whitespace-nowrap">
                          {p.next ? fmtDate(p.next.dueDate) : '-'}
                          {p.overdueCount > 0 && <div className="text-sm font-semibold text-destructive">{p.overdueCount} late</div>}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right">
                          {owes && can.receivePayments ? (
                            <Button size="sm" onClick={() => setCollect({ customerId: p.sale.customerId, saleId: p.sale.id })}>
                              <HandCoins className="h-4 w-4" /> Collect
                            </Button>
                          ) : (
                            <SaleStatusBadge status={p.fin.status} />
                          )}
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
          )}
        </TabsContent>
      </Tabs>

      {collect && (
        <ReceivePaymentDialog open={!!collect} onOpenChange={(o) => !o && setCollect(null)} customerId={collect.customerId} saleId={collect.saleId} />
      )}
    </Page>
  );
}
