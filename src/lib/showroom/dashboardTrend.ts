/**
 * Numbers behind the Home screen charts: sales and money received per day (last 30 days) or per
 * month (last 12 months), plus the same totals for the period before, for the "vs before" line.
 *
 * Same rules as the "Today" figures in dashboardStats: a sale counts on its revenue day once
 * delivered and not returned; money received is what customers paid (refunds subtract).
 */
import { format } from 'date-fns';
import { isDelivered, type Derived } from './derive';
import { monthKey, parseDay, round2 } from './format';
import { addDays, branchOk, paymentCashEffect } from './reports';

export type TrendPeriod = '30d' | '12m';

export interface TrendPoint {
  /** YYYY-MM-DD for a day, YYYY-MM for a month. */
  key: string;
  /** Short axis label: "3 Dec" or "Dec". */
  label: string;
  /** Tooltip heading: "Thu, 3 Dec 2026" or "December 2026". */
  full: string;
  sales: number;
  scooters: number;
  received: number;
}

export interface SalesTrend {
  points: TrendPoint[];
  totalSales: number;
  totalScooters: number;
  totalReceived: number;
  /** Sales in the period of the same length just before (0 when there were none). */
  prevSales: number;
}

function monthStart(day: string, back: number): string {
  const d = parseDay(`${monthKey(day)}-01`);
  d.setMonth(d.getMonth() - back);
  return format(d, 'yyyy-MM-dd');
}

export function salesTrend(d: Pick<Derived, 'salesByRevenueDay' | 'paymentsByDay'>, opts: { branch?: string; today: string; period: TrendPeriod }): SalesTrend {
  const { today, period, branch } = opts;
  const byMonth = period === '12m';
  const from = byMonth ? monthStart(today, 11) : addDays(today, -29);
  const prevFrom = byMonth ? monthStart(today, 23) : addDays(today, -59);
  const bucket = (day: string) => (byMonth ? monthKey(day) : day);

  // Empty buckets first, so days or months with no sales still show on the chart.
  const points: TrendPoint[] = [];
  const at = new Map<string, TrendPoint>();
  for (let i = 0; i < (byMonth ? 12 : 30); i++) {
    const day = byMonth ? monthStart(today, 11 - i) : addDays(from, i);
    const dt = parseDay(day);
    const p: TrendPoint = {
      key: bucket(day),
      label: format(dt, byMonth ? 'MMM' : 'd MMM'),
      full: format(dt, byMonth ? 'MMMM yyyy' : 'EEE, d MMM yyyy'),
      sales: 0,
      scooters: 0,
      received: 0,
    };
    points.push(p);
    at.set(p.key, p);
  }

  let prevSales = 0;
  // Only the days in the two periods are looked at, not every sale ever made.
  for (const [day, list] of d.salesByRevenueDay) {
    if (!day || day < prevFrom || day > today) continue;
    for (const s of list) {
      if (!isDelivered(s) || s.status === 'returned' || !branchOk(s.branchId, branch)) continue;
      if (day < from) {
        prevSales += s.total;
        continue;
      }
      const p = at.get(bucket(day));
      if (!p) continue;
      p.sales += s.total;
      p.scooters += s.lines.filter((l) => l.kind === 'unit').length;
    }
  }
  for (const [day, list] of d.paymentsByDay) {
    if (!day || day < from || day > today) continue;
    const p = at.get(bucket(day));
    if (!p) continue;
    for (const pay of list) if (pay.partyType === 'customer' && branchOk(pay.branchId, branch)) p.received += paymentCashEffect(pay);
  }

  for (const p of points) {
    p.sales = round2(p.sales);
    p.received = round2(p.received);
  }
  return {
    points,
    totalSales: round2(points.reduce((t, p) => t + p.sales, 0)),
    totalScooters: points.reduce((t, p) => t + p.scooters, 0),
    totalReceived: round2(points.reduce((t, p) => t + p.received, 0)),
    prevSales: round2(prevSales),
  };
}
