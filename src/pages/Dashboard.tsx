import { useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { format } from 'date-fns';
import {
  AlertTriangle,
  Banknote,
  Bike,
  CalendarClock,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileText,
  HandCoins,
  Package,
  PackagePlus,
  ReceiptText,
  ShieldCheck,
  ShoppingCart,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { ALL_BRANCHES, BranchSelect, Page, SaleStatusBadge } from '@/components/showroom/common';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { fmtDate, num, rs } from '@/lib/showroom/format';
import { dashboardStats, profitAndLoss } from '@/lib/showroom/reports';
import { presetRange } from '@/components/showroom/reports/range';
import { cn } from '@/lib/utils';

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}

/**
 * Home screen: what to do (one row of buttons), how today is going (four numbers), what needs
 * doing, the latest sales and where the money is. Plain cards, no animation or decoration.
 */
export default function Dashboard() {
  const { user, can } = useAuth();
  const { data, derived, branchId, branches } = useShowroom();
  const navigate = useNavigate();
  // Admins see every branch by default; other staff start on their own branch.
  const [branch, setBranch] = useState<string>(can.manageBranches || branches.length <= 1 ? ALL_BRANCHES : branchId);
  const today = derived.today;

  const s = useMemo(() => dashboardStats(data, derived, { branch, today }), [data, derived, branch, today]);
  const monthProfit = useMemo(
    () => (can.seeProfit ? profitAndLoss(data, derived, { range: presetRange('month', new Date(`${today}T12:00:00`)), branch }).total : undefined),
    [can.seeProfit, data, derived, branch, today]
  );
  const openClaims = useMemo(() => data.warranty_claims.filter((c) => !c.isDeleted && c.status !== 'closed').length, [data.warranty_claims]);
  const toCollect = s.overdue.amount + s.dueToday.amount;
  const bookedCount = s.stockByModel.reduce((t, m) => t + m.booked, 0);
  const firstName = user?.fullName?.split(' ')[0] || '';
  const moneyCount = 4 + (can.purchase ? 1 : 0) + (monthProfit ? 1 : 0);

  // Everyday jobs, one click each. New sale is the main one, so it is the only coloured button.
  const actions = [
    can.sell && { key: 'sale', title: 'New sale', text: 'Sell a scooter or parts', icon: ShoppingCart, to: '/sale', main: true },
    can.receivePayments && { key: 'collect', title: 'Collect payment', text: 'Installment or balance', icon: HandCoins, to: '/installments' },
    can.sell && { key: 'booking', title: 'New booking', text: 'Take an advance', icon: CalendarDays, to: '/sale?mode=booking' },
    can.purchase && { key: 'stock', title: 'Add stock', text: 'Scooters from supplier', icon: PackagePlus, to: '/purchases/new' },
    can.addExpense && { key: 'expense', title: 'Add expense', text: 'Rent, salary, bills', icon: Wallet, to: '/expenses?add=1' },
  ].filter(Boolean) as Array<{ key: string; title: string; text: string; icon: LucideIcon; to: string; main?: boolean }>;

  // Only what needs doing is listed.
  const attention: Array<{ key: string; icon: LucideIcon; label: string; value?: string; to: string; tone: 'bad' | 'warn' }> = [];
  if (s.overdue.count)
    attention.push({ key: 'late', icon: AlertTriangle, label: `${num(s.overdue.count)} late installment${s.overdue.count === 1 ? '' : 's'}`, value: rs(s.overdue.amount), to: '/installments?tab=overdue', tone: 'bad' });
  if (s.dueToday.count)
    attention.push({ key: 'today', icon: CalendarClock, label: `${num(s.dueToday.count)} installment${s.dueToday.count === 1 ? '' : 's'} due today`, value: rs(s.dueToday.amount), to: '/installments?tab=today', tone: 'warn' });
  if (s.openBookings.length)
    attention.push({ key: 'bookings', icon: ClipboardList, label: `${num(s.openBookings.length)} booking${s.openBookings.length === 1 ? '' : 's'} waiting for delivery`, to: '/sales?tab=booked', tone: 'warn' });
  if (s.pendingRegistrations)
    attention.push({ key: 'regs', icon: FileText, label: `${num(s.pendingRegistrations)} registration${s.pendingRegistrations === 1 ? '' : 's'} not handed over`, to: '/registrations', tone: 'warn' });
  if (openClaims)
    attention.push({ key: 'claims', icon: ShieldCheck, label: `${num(openClaims)} open warranty claim${openClaims === 1 ? '' : 's'}`, to: '/warranty', tone: 'warn' });
  if (s.lowStockParts.length)
    attention.push({ key: 'parts', icon: Package, label: `${num(s.lowStockParts.length)} part${s.lowStockParts.length === 1 ? '' : 's'} running low`, to: '/stock?tab=parts', tone: 'warn' });
  for (const r of s.recurringDue.filter((x) => x.overdue))
    attention.push({ key: `rec-${r.item.id}`, icon: Banknote, label: `${r.item.category} to pay`, value: rs(r.item.amount), to: '/expenses', tone: 'warn' });

  return (
    <Page>
      {/* Greeting */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {greeting()}
            {firstName ? `, ${firstName}` : ''}
          </h1>
          <p className="mt-0.5 text-[15px] text-muted-foreground">{format(new Date(`${today}T12:00:00`), 'EEEE, d MMMM yyyy')}</p>
        </div>
        <BranchSelect value={branch} onChange={setBranch} />
      </div>

      {/* What do you want to do? */}
      <div className={cn('grid grid-cols-2 gap-3 lg:grid-cols-3', actions.length >= 5 ? 'xl:grid-cols-5' : 'xl:grid-cols-4')}>
        {actions.map((a) => (
          <button
            key={a.key}
            type="button"
            onClick={() => navigate(a.to)}
            className={cn(
              'flex flex-col items-start gap-3 rounded-xl border p-4 text-left shadow-card transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25',
              a.main ? 'col-span-2 border-primary bg-primary text-primary-foreground hover:bg-primary/90 lg:col-span-1' : 'bg-card hover:border-primary/40 hover:bg-muted/50'
            )}
          >
            <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-lg', a.main ? 'bg-white/15' : 'bg-muted text-foreground/80')}>
              <a.icon className="h-5 w-5" />
            </span>
            <span className="min-w-0">
              <span className="block text-[16px] font-semibold leading-tight">{a.title}</span>
              <span className={cn('mt-0.5 block text-[13.5px]', a.main ? 'text-white/85' : 'text-muted-foreground')}>{a.text}</span>
            </span>
          </button>
        ))}
      </div>

      {/* Today */}
      <h2 className="mb-3 mt-8 text-lg font-semibold">Today</h2>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat
          icon={ReceiptText}
          label="Sales today"
          value={rs(s.todaySales.value)}
          hint={`${num(s.todaySales.scooters)} scooter${s.todaySales.scooters === 1 ? '' : 's'} sold${s.todayBookings.count ? ` · ${num(s.todayBookings.count)} booking${s.todayBookings.count === 1 ? '' : 's'}` : ''}`}
          onClick={() => navigate('/sales')}
        />
        <Stat
          icon={Wallet}
          label="Money received today"
          value={rs(s.cashToday)}
          hint="Cash, bank and wallets"
          tone="good"
          onClick={can.viewReports ? () => navigate('/reports?r=cashbook') : undefined}
        />
        <Stat
          icon={CalendarClock}
          label="Installments to collect"
          value={rs(toCollect)}
          hint={s.overdue.count || s.dueToday.count ? `${num(s.overdue.count)} late · ${num(s.dueToday.count)} due today` : 'Nothing late'}
          tone={s.overdue.count ? 'bad' : undefined}
          onClick={() => navigate('/installments')}
        />
        <Stat
          icon={Bike}
          label="Scooters in stock"
          value={num(s.stockTotal)}
          hint={bookedCount ? `+ ${num(bookedCount)} booked for customers` : 'Ready to sell'}
          onClick={() => navigate('/stock')}
        />
      </div>

      {/* To do + recent sales */}
      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <Panel className="lg:col-span-5" title="Needs your attention">
          {attention.length === 0 ? (
            <p className="flex items-center gap-2.5 px-5 pb-6 pt-1 text-[15px] font-medium text-success">
              <CheckCircle2 className="h-5 w-5 shrink-0" /> All clear. Nothing is late.
            </p>
          ) : (
            <div className="divide-y px-5 pb-2">
              {attention.map((a) => (
                <Link key={a.key} to={a.to} className="group flex items-center gap-3 py-3 hover:text-primary">
                  <a.icon className={cn('h-5 w-5 shrink-0', a.tone === 'bad' ? 'text-destructive' : 'text-warning')} />
                  <span className="min-w-0 flex-1 text-[15px] font-medium">{a.label}</span>
                  {a.value && <span className={cn('whitespace-nowrap text-[15px] font-semibold tabular-nums', a.tone === 'bad' && 'text-destructive')}>{a.value}</span>}
                  <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                </Link>
              ))}
            </div>
          )}
        </Panel>

        <Panel
          className="lg:col-span-7"
          title="Recent sales"
          action={
            <Link to="/sales" className="text-[14px] font-medium text-primary hover:underline">
              See all sales
            </Link>
          }
        >
          {s.recentSales.length === 0 ? (
            <p className="px-5 pb-6 pt-1 text-muted-foreground">No sales yet.</p>
          ) : (
            <div className="divide-y px-5 pb-2">
              {s.recentSales.slice(0, 6).map((sale) => {
                const fin = derived.saleFin.get(sale.id);
                const unitLine = sale.lines.find((l) => l.kind === 'unit');
                return (
                  <button key={sale.id} type="button" onClick={() => navigate(`/sales/${sale.id}`)} className="flex w-full items-center gap-3 py-3 text-left hover:text-primary">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[15px] font-semibold">{derived.customerById.get(sale.customerId)?.name || 'Customer'}</span>
                      <span className="block truncate text-[13.5px] text-muted-foreground">
                        {unitLine ? unitLine.description : sale.lines.map((l) => l.description).join(', ')} · {fmtDate(sale.deliveredAt || sale.date)}
                      </span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      <span className="text-[15px] font-semibold tabular-nums text-foreground">{rs(sale.total)}</span>
                      <SaleStatusBadge status={fin?.status || sale.status} />
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </Panel>
      </div>

      {/* Money in one line */}
      <Panel className="mt-4" title="Money summary">
        <div className={cn('grid grid-cols-2 sm:grid-cols-3', MONEY_COLS[moneyCount] || 'xl:grid-cols-6')}>
          <MoneyFigure label="Cash in hand" value={rs(s.cashInHand)} to={can.viewReports ? '/reports?r=cashbook' : undefined} />
          <MoneyFigure label="In bank" value={rs(s.bankTotal)} />
          <MoneyFigure label="JazzCash/Easypaisa" value={rs(s.walletTotal)} />
          <MoneyFigure label="Customers owe us" value={rs(s.receivables)} tone={s.receivables > 0.5 ? 'bad' : undefined} to="/customers?filter=owe" />
          {can.purchase && <MoneyFigure label="We owe suppliers" value={rs(s.owedToSuppliers)} to="/suppliers" />}
          {monthProfit && <MoneyFigure label="Profit this month" value={rs(monthProfit.net)} tone={monthProfit.net < 0 ? 'bad' : 'good'} to="/reports?r=pnl" />}
        </div>
      </Panel>
    </Page>
  );
}

const TONE = { good: 'text-success', bad: 'text-destructive' };
/** On wide screens all money figures sit in one row. */
const MONEY_COLS: Record<number, string> = { 4: 'xl:grid-cols-4', 5: 'xl:grid-cols-5', 6: 'xl:grid-cols-6' };

function Stat({
  icon: Icon,
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  value: string;
  hint: string;
  tone?: 'good' | 'bad';
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="flex items-center gap-2 text-[13.5px] font-medium text-muted-foreground sm:text-[14.5px]">
        <Icon className="hidden h-4 w-4 shrink-0 sm:block" />
        {label}
      </span>
      <span className={cn('mt-2 block truncate text-[21px] font-bold leading-none tracking-tight tabular-nums sm:text-[28px]', tone ? TONE[tone] : 'text-foreground')}>{value}</span>
      <span className="mt-2 block truncate text-[12.5px] text-muted-foreground sm:text-[13.5px]">{hint}</span>
    </>
  );
  const cls = 'min-w-0 rounded-xl border bg-card p-4 text-left shadow-card sm:p-5';
  return onClick ? (
    <button type="button" onClick={onClick} className={cn(cls, 'transition-colors hover:border-primary/40 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25')}>
      {body}
    </button>
  ) : (
    <div className={cls}>{body}</div>
  );
}

function Panel({ title, action, className, children }: { title: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Card className={cn('overflow-hidden', className)}>
      <div className="flex items-center justify-between gap-3 px-5 pb-2 pt-5">
        <h2 className="text-[17px] font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

function MoneyFigure({ label, value, tone, to }: { label: string; value: string; tone?: 'good' | 'bad'; to?: string }) {
  const body = (
    <>
      <span className="block truncate text-[13.5px] text-muted-foreground">{label}</span>
      <span className={cn('mt-1 block truncate text-[19px] font-semibold tabular-nums', tone ? TONE[tone] : 'text-foreground')}>{value}</span>
    </>
  );
  const cls = 'block min-w-0 border-t px-5 py-4 xl:border-l xl:px-4 xl:first:border-l-0 xl:first:pl-5';
  return to ? (
    <Link to={to} className={cn(cls, 'transition-colors hover:bg-muted/50')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}
