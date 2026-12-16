import { useId, useMemo, useState } from 'react';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { Card } from '@/components/ui/card';
import { useShowroom } from '@/contexts/useShowroom';
import { num, rs } from '@/lib/showroom/format';
import { salesTrend, type TrendPeriod, type TrendPoint } from '@/lib/showroom/dashboardTrend';
import { cn } from '@/lib/utils';

const PERIODS: { value: TrendPeriod; label: string }[] = [
  { value: '30d', label: '30 days' },
  { value: '12m', label: '12 months' },
];
const BEFORE: Record<TrendPeriod, string> = { '30d': 'the 30 days before', '12m': 'the 12 months before' };
const COMPACT = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 });
const AXIS_TICK = { fontSize: 12, fill: 'hsl(var(--muted-foreground))' };
const LINE = 'hsl(var(--primary))';

/** Round axis steps (0 / 100K / 200K), two of them, covering `max`. */
function niceTicks(max: number): number[] {
  if (max <= 0) return [0, 1000];
  const raw = max / 2;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((x) => x >= raw) ?? 10 * pow;
  const top = Math.ceil(max / step) * step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

/**
 * Dashboard sales chart: total for the period with the change against the period before, then one
 * column per day (30 days) or month (12 months), each standing in a soft full-height track so quiet
 * days still show. Hovering a column fades the others and shows its figures. No animation.
 */
export function SalesTrendCard({ branch, today, className }: { branch: string; today: string; className?: string }) {
  const { derived } = useShowroom();
  const [period, setPeriod] = useState<TrendPeriod>('30d');
  const t = useMemo(() => salesTrend(derived, { branch, today, period }), [derived, branch, today, period]);
  const fillId = `sales-fill-${useId().replace(/:/g, '')}`;
  const [hover, setHover] = useState<number | null>(null);

  const change = t.prevSales > 0.5 ? Math.round(((t.totalSales - t.prevSales) / t.prevSales) * 100) : null;
  const empty = t.totalSales < 0.5 && Math.abs(t.totalReceived) < 0.5;
  const ticks = niceTicks(Math.max(0, ...t.points.map((p) => p.sales)));
  const last = t.points.length - 1;
  // About six dates along the bottom, always ending on today.
  const xTicks = t.points.filter((_, i) => period === '12m' || (last - i) % 5 === 0).map((p) => p.label);

  return (
    <Card className={cn('flex flex-col overflow-hidden', className)}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
        <h2 className="text-[17px] font-semibold">Sales</h2>
        <div className="inline-flex rounded-lg bg-muted p-1" role="group" aria-label="Sales period">
          {PERIODS.map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={o.value === period}
              onClick={() => setPeriod(o.value)}
              className={cn(
                'h-8 rounded-md px-3.5 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25',
                o.value === period ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {o.label}
            </button>
          ))}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-end justify-between gap-x-8 gap-y-4 px-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="text-[30px] font-bold leading-none tracking-tight sm:text-[34px]">{rs(t.totalSales)}</span>
            {change !== null && (
              <span
                className={cn(
                  'inline-flex items-center gap-0.5 rounded-full px-2 py-1 text-[13px] font-semibold leading-none',
                  change > 0 ? 'bg-success/10 text-success' : change < 0 ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground'
                )}
              >
                {change > 0 ? <ArrowUpRight className="h-3.5 w-3.5" /> : change < 0 ? <ArrowDownRight className="h-3.5 w-3.5" /> : <Minus className="h-3.5 w-3.5" />}
                {num(Math.abs(change))}%
              </span>
            )}
          </div>
          {change !== null && <p className="mt-2 text-[13px] text-muted-foreground">Compared to {BEFORE[period]}</p>}
        </div>
        <div className="flex gap-6">
          <Figure label="Scooters sold" value={num(t.totalScooters)} />
          <Figure label="Money received" value={rs(t.totalReceived)} />
        </div>
      </div>

      <div
        className="mt-5 h-[260px] w-full pb-4 pl-1 pr-4"
        role="img"
        aria-label={`Sales ${period === '30d' ? 'in the last 30 days' : 'in the last 12 months'}: ${rs(t.totalSales)}, ${num(t.totalScooters)} scooters sold.`}
      >
        {empty ? (
          <p className="flex h-full items-center justify-center text-[15px] text-muted-foreground">No sales in this period yet.</p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart
              data={t.points}
              margin={{ top: 8, right: 4, bottom: 0, left: 0 }}
              barCategoryGap={period === '12m' ? '38%' : '28%'}
              onMouseMove={(st) => setHover(typeof st?.activeTooltipIndex === 'number' ? st.activeTooltipIndex : null)}
              onMouseLeave={() => setHover(null)}
            >
              <defs>
                <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={LINE} stopOpacity={1} />
                  <stop offset="100%" stopColor={LINE} stopOpacity={0.6} />
                </linearGradient>
              </defs>
              <XAxis dataKey="label" ticks={xTicks} tick={AXIS_TICK} axisLine={false} tickLine={false} interval="preserveEnd" minTickGap={10} tickMargin={10} />
              <YAxis tick={AXIS_TICK} axisLine={false} tickLine={false} width={48} domain={[0, ticks[ticks.length - 1]]} ticks={ticks} tickFormatter={(v: number) => COMPACT.format(v)} />
              <Tooltip content={<TrendTooltip />} cursor={false} isAnimationActive={false} />
              <Bar dataKey="sales" radius={6} maxBarSize={22} background={{ fill: 'hsl(var(--muted))', radius: 6 }} isAnimationActive={false}>
                {t.points.map((p, i) => (
                  <Cell key={p.key} fill={`url(#${fillId})`} fillOpacity={hover === null || hover === i ? 1 : 0.35} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 border-l pl-4">
      <span className="block text-[13px] text-muted-foreground">{label}</span>
      <span className="mt-0.5 block truncate text-[17px] font-semibold">{value}</span>
    </div>
  );
}

function TrendTooltip({ active, payload }: { active?: boolean; payload?: Array<{ payload: TrendPoint }> }) {
  if (!active || !payload?.length) return null;
  const p = payload[0].payload;
  return (
    <div className="min-w-[190px] rounded-xl bg-foreground px-4 py-3 text-background shadow-pop">
      <div className="text-[12.5px] opacity-70">{p.full}</div>
      <div className="mt-1 text-[18px] font-semibold leading-tight">{rs(p.sales)}</div>
      <div className="mt-2 space-y-0.5 text-[12.5px] opacity-80">
        <div>
          {num(p.scooters)} scooter{p.scooters === 1 ? '' : 's'} sold
        </div>
        <div>Money received {rs(p.received)}</div>
      </div>
    </div>
  );
}
