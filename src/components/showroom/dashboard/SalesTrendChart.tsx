import { useId, useState } from 'react';
import { Bar, BarChart, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { num, rs } from '@/lib/showroom/format';
import type { TrendPeriod, TrendPoint } from '@/lib/showroom/dashboardTrend';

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
 * The columns of the dashboard sales chart. Kept in its own file so the charts library loads after
 * the dashboard figures are on screen, not before (see SalesTrendCard).
 */
export default function SalesTrendChart({ points, period }: { points: TrendPoint[]; period: TrendPeriod }) {
  const fillId = `sales-fill-${useId().replace(/:/g, '')}`;
  const [hover, setHover] = useState<number | null>(null);
  const ticks = niceTicks(Math.max(0, ...points.map((p) => p.sales)));
  const last = points.length - 1;
  // About six dates along the bottom, always ending on today.
  const xTicks = points.filter((_, i) => period === '12m' || (last - i) % 5 === 0).map((p) => p.label);

  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart
        data={points}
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
          {points.map((p, i) => (
            <Cell key={p.key} fill={`url(#${fillId})`} fillOpacity={hover === null || hover === i ? 1 : 0.35} />
          ))}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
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
