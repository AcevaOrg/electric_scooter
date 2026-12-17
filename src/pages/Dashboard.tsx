import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Banknote,
  Bike,
  CalendarClock,
  CheckCircle2,
  ChevronRight,
  ClipboardList,
  FileText,
  HandCoins,
  Landmark,
  Package,
  ReceiptText,
  SearchCheck,
  ShieldCheck,
  Smartphone,
  TrendingDown,
  TrendingUp,
  Truck,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Card } from '@/components/ui/card';
import { ALL_BRANCHES, Avatar, BranchSelect, Page, SaleStatusBadge, StatTile } from '@/components/showroom/common';
import { SalesTrendCard } from '@/components/showroom/dashboard/SalesTrendCard';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { fmtDate, num, rs } from '@/lib/showroom/format';
import { dashboardStats, profitAndLoss, type DashboardStats } from '@/lib/showroom/reports';
import { findDataProblems } from '@/lib/showroom/validation';
import { saleScooters, scootersLabel } from '@/lib/showroom/saleScooters';
import type { SaleStatus } from '@/types/showroom';
import { presetRange } from '@/components/showroom/reports/range';
import { cn } from '@/lib/utils';

/**
 * Dashboard: how today is going (four numbers), the sales chart and stock by model, what needs
 * doing, the latest sales and where the money is. Everyday jobs are in the menu (New sale on top).
 * White cards, no animation; colour is kept for money status (green in, red late).
 */
export default function Dashboard() {
  const { can } = useAuth();
  const { data, derived, branchId, branches, settings } = useShowroom();
  const navigate = useNavigate();
  // Admins see every branch by default; other staff start on their own branch.
  const [branch, setBranch] = useState<string>(can.manageBranches || branches.length <= 1 ? ALL_BRANCHES : branchId);
  const today = derived.today;

  const s = useMemo(() => dashboardStats(data, derived, { branch, today }), [data, derived, branch, today]);
  const monthProfit = useMemo(
    () => (can.seeProfit ? profitAndLoss(data, derived, { range: presetRange('month', new Date(`${today}T12:00:00`)), branch }).total : undefined),
    [can.seeProfit, data, derived, branch, today]
  );
  // Saved values that break the checks (old mistakes, Excel imports): only for those who can fix them.
  // Counted once the dashboard is on screen: checking every record held up showing it.
  const [wrongValues, setWrongValues] = useState(0);
  useEffect(() => {
    if (!can.editMasterData) {
      setWrongValues(0);
      return;
    }
    const count = () => setWrongValues(findDataProblems(data, derived, settings).filter((p) => p.level === 'error').length);
    if (typeof window.requestIdleCallback !== 'function') {
      const t = window.setTimeout(count, 200);
      return () => window.clearTimeout(t);
    }
    const id = window.requestIdleCallback(count, { timeout: 2000 });
    return () => window.cancelIdleCallback(id);
  }, [can.editMasterData, data, derived, settings]);
  const openClaims = useMemo(() => data.warranty_claims.filter((c) => !c.isDeleted && c.status !== 'closed').length, [data.warranty_claims]);
  const toCollect = s.overdue.amount + s.dueToday.amount;
  const bookedCount = s.stockByModel.reduce((t, m) => t + m.booked, 0);

  const recent: RecentRow[] = s.recentSales.slice(0, 6).map((sale) => {
    const scooters = saleScooters(sale, derived);
    return {
      id: sale.id,
      name: derived.customerById.get(sale.customerId)?.name || 'Customer',
      item: scooters.length === 1 ? scooters[0].line.description : scooters.length ? scootersLabel(scooters) : sale.lines.map((l) => l.description).join(', '),
      date: fmtDate(sale.deliveredAt || sale.date),
      total: sale.total,
      status: derived.saleFin.get(sale.id)?.status || sale.status,
    };
  });

  // Only what needs doing is listed.
  const attention: AttentionItem[] = [];
  if (wrongValues)
    attention.push({ key: 'wrong', icon: SearchCheck, label: `${num(wrongValues)} saved value${wrongValues === 1 ? '' : 's'} look wrong`, to: '/data-check', tone: 'bad' });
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
      {/* Only shops with more than one branch get the branch picker. */}
      {branches.length > 1 && (
        <div className="mb-4 flex justify-end">
          <BranchSelect value={branch} onChange={setBranch} />
        </div>
      )}

      {/* Today */}
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile
          icon={<ReceiptText />}
          label="Sales today"
          value={rs(s.todaySales.value)}
          hint={`${num(s.todaySales.scooters)} scooter${s.todaySales.scooters === 1 ? '' : 's'} sold${s.todayBookings.count ? ` · ${num(s.todayBookings.count)} booking${s.todayBookings.count === 1 ? '' : 's'}` : ''}`}
          onClick={() => navigate('/sales')}
        />
        <StatTile
          icon={<Wallet />}
          label="Money received today"
          value={rs(s.cashToday)}
          tone="good"
          onClick={can.viewReports ? () => navigate('/reports?r=cashbook') : undefined}
        />
        <StatTile
          icon={<CalendarClock />}
          label="Installments to collect"
          value={rs(toCollect)}
          hint={s.overdue.count || s.dueToday.count ? `${num(s.overdue.count)} late · ${num(s.dueToday.count)} due today` : undefined}
          tone={s.overdue.count ? 'bad' : undefined}
          onClick={() => navigate('/installments')}
        />
        <StatTile
          icon={<Bike />}
          label="Scooters in stock"
          value={num(s.stockTotal)}
          hint={bookedCount ? `+ ${num(bookedCount)} booked for customers` : undefined}
          onClick={() => navigate('/stock')}
        />
      </div>

      {/* Sales chart + stock by model */}
      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <SalesTrendCard className="lg:col-span-7" branch={branch} today={today} />
        <StockByModel
          className="lg:col-span-5"
          models={s.stockByModel}
          stockCost={can.seeProfit ? s.stockCost : undefined}
          onOpen={() => navigate('/stock')}
        />
      </div>

      {/* To do + recent sales */}
      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
        <AttentionCard className="lg:col-span-5" items={attention} />
        <RecentSalesCard className="lg:col-span-7" rows={recent} onOpen={(id) => navigate(`/sales/${id}`)} />
      </div>

      {/* Where the money is */}
      <MoneyCard className="mt-4" s={s} canSeeCashbook={can.viewReports} showSuppliers={can.purchase} monthProfit={monthProfit?.net} />
    </Page>
  );
}

const TONE = { good: 'text-success', bad: 'text-destructive' };
const CHIP = {
  bad: 'bg-destructive/10 text-destructive',
  warn: 'bg-warning/10 text-warning',
  good: 'bg-success/10 text-success',
  primary: 'bg-primary/10 text-primary',
};

type AttentionItem = { key: string; icon: LucideIcon; label: string; value?: string; to: string; tone: 'bad' | 'warn' };
type RecentRow = { id: string; name: string; item: string; date: string; total: number; status: SaleStatus };

/** Dashboard card: title (with an optional count) and a link on the right. */
function Panel({
  title,
  count,
  countTone,
  action,
  className,
  children,
}: {
  title: string;
  count?: number;
  countTone?: 'bad' | 'warn';
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Card className={cn('flex flex-col overflow-hidden', className)}>
      <div className="flex items-center justify-between gap-3 px-5 pb-3 pt-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <h2 className="truncate text-[17px] font-semibold tracking-tight">{title}</h2>
          {!!count && (
            <span className={cn('rounded-full px-2 text-[12.5px] font-semibold leading-[22px]', countTone ? CHIP[countTone] : 'bg-muted text-muted-foreground')}>{num(count)}</span>
          )}
        </div>
        {action}
      </div>
      {children}
    </Card>
  );
}

function PanelLink({ to, children }: { to: string; children: ReactNode }) {
  return (
    <Link to={to} className="-mr-2 inline-flex shrink-0 items-center gap-0.5 rounded-lg px-2 py-1 text-[13.5px] font-medium text-primary transition-colors hover:bg-primary/10">
      {children}
      <ChevronRight className="h-4 w-4" />
    </Link>
  );
}

/** Centred icon and one line, for a card with nothing to list. */
function EmptyNote({ icon: Icon, text, tone }: { icon: LucideIcon; text: string; tone?: 'good' }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 px-5 pb-10 pt-4 text-center">
      <span className={cn('flex h-14 w-14 items-center justify-center rounded-full', tone === 'good' ? CHIP.good : 'bg-muted text-muted-foreground')}>
        <Icon className="h-7 w-7" />
      </span>
      <span className={cn('text-[15px] font-semibold', tone === 'good' ? 'text-foreground' : 'text-muted-foreground')}>{text}</span>
    </div>
  );
}

/** One clickable row in a dashboard list: rounded, lights up on hover. */
const ROW = 'group flex w-full items-center gap-3.5 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25';

function AttentionCard({ items, className }: { items: AttentionItem[]; className?: string }) {
  return (
    <Panel className={className} title="Needs your attention" count={items.length} countTone={items.some((a) => a.tone === 'bad') ? 'bad' : 'warn'}>
      {items.length === 0 ? (
        <EmptyNote icon={CheckCircle2} text="All clear. Nothing is late." tone="good" />
      ) : (
        <div className="flex flex-col gap-0.5 px-2 pb-3">
          {items.map((a) => (
            <Link key={a.key} to={a.to} className={ROW}>
              <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', CHIP[a.tone])}>
                <a.icon className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1 text-[15px] font-medium leading-snug">{a.label}</span>
              {a.value && <span className={cn('whitespace-nowrap text-[15px] font-semibold tabular-nums', a.tone === 'bad' ? 'text-destructive' : 'text-foreground')}>{a.value}</span>}
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
            </Link>
          ))}
        </div>
      )}
    </Panel>
  );
}

function RecentSalesCard({ rows, onOpen, className }: { rows: RecentRow[]; onOpen: (id: string) => void; className?: string }) {
  return (
    <Panel className={className} title="Recent sales" action={<PanelLink to="/sales">See all</PanelLink>}>
      {rows.length === 0 ? (
        <EmptyNote icon={ReceiptText} text="No sales yet" />
      ) : (
        <div className="flex flex-col gap-0.5 px-2 pb-3">
          {rows.map((r) => (
            <button key={r.id} type="button" onClick={() => onOpen(r.id)} className={ROW}>
              <Avatar name={r.name} className="h-10 w-10 text-[13.5px]" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[15px] font-semibold">{r.name}</span>
                <span className="block truncate text-[13.5px] text-muted-foreground">{r.item}</span>
              </span>
              {/* Badges share one column, so they line up row under row. */}
              <span className="hidden w-[104px] shrink-0 sm:flex">
                <SaleStatusBadge status={r.status} />
              </span>
              <span className="flex w-[112px] shrink-0 flex-col items-end gap-0.5">
                <span className="text-[15px] font-semibold tabular-nums">{rs(r.total)}</span>
                <span className="hidden text-[13px] text-muted-foreground sm:block">{r.date}</span>
                <span className="sm:hidden">
                  <SaleStatusBadge status={r.status} />
                </span>
              </span>
            </button>
          ))}
        </div>
      )}
    </Panel>
  );
}

const STOCK_ROWS = 6;

/** Scooters in stock per model, largest first: one bar per model on the same scale. */
function StockByModel({
  models,
  stockCost,
  onOpen,
  className,
}: {
  models: DashboardStats['stockByModel'];
  /** Only for those allowed to see costs. */
  stockCost?: number;
  onOpen: () => void;
  className?: string;
}) {
  const rows = models.filter((m) => m.count > 0 || m.booked > 0);
  const shown = rows.slice(0, STOCK_ROWS);
  const more = rows.length - shown.length;
  const max = Math.max(1, ...shown.map((m) => m.count));
  return (
    <Panel className={className} title="Stock by model" action={<PanelLink to="/stock">See stock</PanelLink>}>
      {shown.length === 0 ? (
        <EmptyNote icon={Bike} text="No scooters in stock" />
      ) : (
        <div className="flex flex-col gap-0.5 px-2 pb-3">
          {shown.map((m) => (
            <button key={m.modelId} type="button" onClick={onOpen} className={ROW}>
              <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', CHIP.primary)}>
                <Bike className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center justify-between gap-2">
                  <span className="line-clamp-2 min-w-0 text-[14.5px] font-semibold leading-snug">{m.label}</span>
                  <span className="flex shrink-0 items-center gap-2">
                    {m.booked > 0 && <span className={cn('rounded-md px-1.5 text-[12px] font-semibold leading-5', CHIP.warn)}>{num(m.booked)} booked</span>}
                    <span className="text-[16px] font-bold tabular-nums">{num(m.count)}</span>
                  </span>
                </span>
                <span className="mt-2 block h-1.5 rounded-full bg-muted">
                  {m.count > 0 && <span className="block h-1.5 rounded-full bg-gradient-to-r from-primary/55 to-primary" style={{ width: `${Math.max(4, (m.count / max) * 100)}%` }} />}
                </span>
              </span>
            </button>
          ))}
          {more > 0 && (
            <Link to="/stock" className="px-3 pt-1.5 text-[13.5px] font-medium text-muted-foreground hover:text-primary">
              + {num(more)} more model{more === 1 ? '' : 's'}
            </Link>
          )}
        </div>
      )}
      {stockCost !== undefined && (
        <div className="mx-5 mb-5 mt-auto flex items-center justify-between gap-3 rounded-xl bg-muted/60 px-4 py-3">
          <span className="text-[13.5px] font-medium text-muted-foreground">Stock value (cost)</span>
          <span className="text-[15px] font-bold">{rs(stockCost)}</span>
        </div>
      )}
    </Panel>
  );
}

/**
 * The three places money is kept: bar colour, and the same colour on each icon (checked for
 * colour-blind readers in light and dark). Cash uses the app blue.
 */
const PLACES = [
  { bar: 'bg-primary', chip: 'bg-primary/10 text-primary', icon: Banknote },
  { bar: 'bg-[#eb6834] dark:bg-[#d95926]', chip: 'bg-[#eb6834]/10 text-[#c2410c] dark:text-[#f08a5d]', icon: Landmark },
  { bar: 'bg-[#1baf7a] dark:bg-[#199e70]', chip: 'bg-[#1baf7a]/10 text-[#0f7a55] dark:text-[#3fcf9a]', icon: Smartphone },
];

/** Where the money is: what we hold (cash, bank, wallets) and what is owed either way. */
function MoneyCard({
  s,
  canSeeCashbook,
  showSuppliers,
  monthProfit,
  className,
}: {
  s: DashboardStats;
  canSeeCashbook: boolean;
  showSuppliers: boolean;
  monthProfit?: number;
  className?: string;
}) {
  const places = [
    { label: 'Cash in hand', value: s.cashInHand, to: canSeeCashbook ? '/reports?r=cashbook' : undefined },
    { label: 'In bank', value: s.bankTotal },
    { label: 'JazzCash / Easypaisa', value: s.walletTotal },
  ];
  const held = places.reduce((t, p) => t + p.value, 0);
  const positive = places.reduce((t, p) => t + Math.max(0, p.value), 0);
  const owe = s.receivables > 0.5;
  const others = [
    { label: 'Customers owe us', value: rs(s.receivables), icon: HandCoins, chip: owe ? CHIP.bad : CHIP.primary, tone: owe ? ('bad' as const) : undefined, to: '/customers?filter=owe' },
    showSuppliers && { label: 'We owe suppliers', value: rs(s.owedToSuppliers), icon: Truck, chip: CHIP.primary, to: '/suppliers' },
    monthProfit !== undefined && {
      label: 'Profit this month',
      value: rs(monthProfit),
      icon: monthProfit < 0 ? TrendingDown : TrendingUp,
      chip: monthProfit < 0 ? CHIP.bad : CHIP.good,
      tone: monthProfit < 0 ? ('bad' as const) : ('good' as const),
      to: '/reports?r=pnl',
    },
  ].filter(Boolean) as Array<{ label: string; value: string; icon: LucideIcon; chip: string; tone?: 'good' | 'bad'; to: string }>;

  return (
    <Panel className={className} title="Money summary">
      <div className="grid grid-cols-1 lg:grid-cols-12">
        <div className="px-5 pb-5 lg:col-span-7">
          <span className="block text-[13.5px] font-medium text-muted-foreground">Money we have</span>
          <span className="mt-1.5 block text-[30px] font-bold leading-none tracking-tight">{rs(held)}</span>
          {positive > 0.5 && (
            <span className="mt-4 flex h-2.5 gap-[3px] overflow-hidden rounded-full" aria-hidden>
              {places.map((p, i) => (p.value > 0.5 ? <span key={p.label} className={PLACES[i].bar} style={{ flex: `${p.value} 1 0` }} /> : null))}
            </span>
          )}
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
            {places.map((p, i) => {
              const Icon = PLACES[i].icon;
              const body = (
                <>
                  <span className="flex items-center gap-2">
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', PLACES[i].chip)}>
                      <Icon className="h-4 w-4" />
                    </span>
                    <span className="min-w-0 text-[13px] leading-snug text-muted-foreground">{p.label}</span>
                  </span>
                  {/* An amount is never cut short: it has the full width of the tile. */}
                  <span className="mt-2 block whitespace-nowrap text-[17px] font-semibold">{rs(p.value)}</span>
                </>
              );
              // Amounts sit at the foot of the tile, so they line up even when a name takes two lines.
              const cls = 'flex min-w-0 flex-col justify-between rounded-xl border bg-muted/30 p-3';
              return p.to ? (
                <Link key={p.label} to={p.to} className={cn(cls, 'transition-colors hover:border-primary/35 hover:bg-muted/60')}>
                  {body}
                </Link>
              ) : (
                <div key={p.label} className={cls}>
                  {body}
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex flex-col justify-center gap-0.5 border-t px-2 py-3 lg:col-span-5 lg:border-l lg:border-t-0">
          {others.map((o) => (
            <Link key={o.label} to={o.to} className={ROW}>
              <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', o.chip)}>
                <o.icon className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1 text-[14.5px] font-medium text-muted-foreground">{o.label}</span>
              <span className={cn('whitespace-nowrap text-[18px] font-bold', o.tone ? TONE[o.tone] : 'text-foreground')}>{o.value}</span>
              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
            </Link>
          ))}
        </div>
      </div>
    </Panel>
  );
}
