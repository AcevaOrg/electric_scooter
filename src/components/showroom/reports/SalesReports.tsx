import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Chips, ReportTable } from '@/components/showroom/reports/ReportTable';
import { SaleStatusBadge } from '@/components/showroom/common';
import { useShowroom } from '@/contexts/useShowroom';
import { PAYMENT_MODE_LABEL } from '@/lib/showroom/derive';
import { num, rs } from '@/lib/showroom/format';
import {
  partsMargin,
  profitPerScooter,
  salesList,
  salesRegister,
  type DateRange,
  type SaleListRow,
  type SalesGroupBy,
  type SalesGroupRow,
  type ScooterProfitRow,
} from '@/lib/showroom/reports';
import type { ReportColumn } from '@/lib/reportExport';
import type { PaymentMode, SaleStatus } from '@/types/showroom';
import { cn } from '@/lib/utils';

interface Props {
  range: DateRange;
  branch: string;
  period: string;
}

type View = SalesGroupBy | 'list';

const VIEWS: { value: View; label: string }[] = [
  { value: 'list', label: 'Every sale' },
  { value: 'day', label: 'By day' },
  { value: 'model', label: 'By model' },
  { value: 'salesperson', label: 'By salesperson' },
];

/** Every sale, or sales added up by day, model or salesperson. */
export function SalesRegisterReport({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [view, setView] = useState<View>('list');
  const list = useMemo(() => salesList(data, derived, { range, branch }), [data, derived, range, branch]);
  const grouped = useMemo(
    () => (view === 'list' ? [] : salesRegister(data, derived, { range, branch, groupBy: view })),
    [data, derived, range, branch, view]
  );

  const live = list.filter((r) => !r.returned);
  const add = (k: 'total' | 'discount' | 'paid' | 'balance') => live.reduce((t, r) => t + r[k], 0);
  const summary: [string, string][] = [
    ['Sales value', rs(add('total'))],
    ['Money received', rs(add('paid'))],
    ['Still to pay', rs(add('balance'))],
    ['Scooters sold', num(live.filter((r) => r.model).length)],
  ];
  if (add('discount') > 0) summary.push(['Discount given', rs(add('discount'))]);
  if (list.length !== live.length) summary.push(['Returned', num(list.length - live.length)]);

  const toolbar = <Chips label="Show" value={view} onChange={setView} options={VIEWS} />;

  if (view === 'list') {
    const cols: ReportColumn<SaleListRow>[] = [
      { header: 'Date', value: (r) => r.day, format: 'date' },
      { header: 'Customer', value: (r) => r.customer },
      { header: 'Scooter', value: (r) => r.model || r.items },
      { header: 'Total', value: (r) => r.total, format: 'money', total: add('total') },
      { header: 'Paid', value: (r) => r.paid, format: 'money', total: add('paid') },
      { header: 'Still to pay', value: (r) => r.balance, format: 'money', total: add('balance') },
      { header: 'Status', value: (r) => r.status, render: (r) => <SaleStatusBadge status={r.status as SaleStatus} /> },
      { header: 'Sale no.', value: (r) => r.number, extra: true },
      { header: 'Salesperson', value: (r) => r.salesperson, extra: true },
      { header: 'Chassis no.', value: (r) => r.chassisNo, render: (r) => <span className="font-mono text-xs">{r.chassisNo}</span>, extra: true },
      { header: 'Payment', value: (r) => PAYMENT_MODE_LABEL[r.mode as PaymentMode] || r.mode, extra: true },
      { header: 'Discount', value: (r) => r.discount, format: 'money', total: add('discount'), extra: true },
    ];
    return (
      <ReportTable
        title="Every sale"
        subtitle={period}
        columns={cols}
        rows={list}
        rowKey={(r) => r.saleId}
        fileName="sales"
        toolbar={toolbar}
        summary={summary}
        emptyText="No sales in this period"
        onRowClick={(r) => navigate(`/sales/${r.saleId}`)}
        rowClassName={(r) => (r.returned ? 'text-muted-foreground line-through' : undefined)}
      />
    );
  }

  const label = view === 'day' ? 'Day' : view === 'model' ? 'Model' : 'Salesperson';
  const s = (k: keyof SalesGroupRow) => grouped.reduce((t, r) => t + (r[k] as number), 0);
  const cols: ReportColumn<SalesGroupRow>[] = [
    { header: label, value: (r) => r.label, format: view === 'day' ? 'date' : 'text' },
    { header: 'Scooters', value: (r) => r.scooters, format: 'number', total: s('scooters') },
    { header: 'Sales value', value: (r) => r.value, format: 'money', total: s('value') },
    { header: 'Paid', value: (r) => r.paid, format: 'money', total: s('paid') },
    { header: 'Still to pay', value: (r) => r.balance, format: 'money', total: s('balance') },
    // By model, a sale of two different models counts under both, so these counts are not added up.
    { header: 'Sales', value: (r) => r.count, format: 'number', total: view === 'model' ? undefined : s('count'), extra: true },
    { header: 'Discount', value: (r) => r.discount, format: 'money', total: s('discount'), extra: true },
    { header: 'Returned', value: (r) => r.returned, format: 'number', total: view === 'model' ? undefined : s('returned'), extra: true },
  ];
  return (
    <ReportTable
      title={`Sales by ${label.toLowerCase()}`}
      subtitle={period}
      columns={cols}
      rows={grouped}
      rowKey={(r) => r.key}
      fileName={`sales-by-${view}`}
      toolbar={toolbar}
      summary={summary}
      emptyText="No sales in this period"
    />
  );
}

/** What each sold scooter earned: sale price minus everything it cost (Admin only). */
export function ProfitPerScooterReport({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const rows = useMemo(() => profitPerScooter(data, derived, { range, branch }), [data, derived, range, branch]);
  const parts = useMemo(() => partsMargin(data, derived, { range, branch }), [data, derived, range, branch]);
  const sum = (k: keyof ScooterProfitRow) => rows.reduce((t, r) => t + (r[k] as number), 0);
  const soldFor = (r: ScooterProfitRow) => r.net + r.markup;
  const cost = (r: ScooterProfitRow) => r.purchase + r.extra + r.linked + r.freeItems;
  const revenue = sum('net') + sum('markup');
  const profit = sum('profit');
  const totalCost = sum('purchase') + sum('extra') + sum('linked') + sum('freeItems');

  const cols: ReportColumn<ScooterProfitRow>[] = [
    { header: 'Date', value: (r) => r.day, format: 'date' },
    { header: 'Scooter', value: (r) => r.model },
    { header: 'Customer', value: (r) => r.customer },
    { header: 'Sold for', value: soldFor, format: 'money', total: revenue },
    { header: 'Total cost', value: cost, format: 'money', total: totalCost },
    {
      header: 'Profit',
      value: (r) => r.profit,
      format: 'money',
      total: profit,
      render: (r) => <span className={cn('font-semibold', r.profit < 0 ? 'text-destructive' : 'text-success')}>{rs(r.profit)}</span>,
    },
    { header: 'Sale no.', value: (r) => r.number, extra: true },
    { header: 'Chassis no.', value: (r) => r.chassisNo, render: (r) => <span className="font-mono text-xs">{r.chassisNo}</span>, extra: true },
    { header: 'Condition', value: (r) => r.condition, extra: true },
    { header: 'Price', value: (r) => r.price, format: 'money', total: sum('price'), extra: true },
    { header: 'Discount', value: (r) => r.discount, format: 'money', total: sum('discount'), extra: true },
    { header: 'Installment markup', value: (r) => r.markup, format: 'money', total: sum('markup'), extra: true },
    { header: 'Purchase cost', value: (r) => r.purchase, format: 'money', total: sum('purchase'), extra: true },
    { header: 'Freight / extra', value: (r) => r.extra, format: 'money', total: sum('extra'), extra: true },
    { header: 'Expenses on it', value: (r) => r.linked, format: 'money', total: sum('linked'), extra: true },
    { header: 'Free items', value: (r) => r.freeItems, format: 'money', total: sum('freeItems'), extra: true },
    { header: 'Margin', value: (r) => r.margin, format: 'percent', total: revenue > 0 ? Math.round((profit / revenue) * 1000) / 10 : 0, extra: true },
  ];

  return (
    <ReportTable
      title="Profit on each scooter"
      description="Profit = sold for minus total cost. Returned sales are left out."
      subtitle={period}
      columns={cols}
      rows={rows}
      rowKey={(r) => `${r.saleId}:${r.chassisNo}`}
      fileName="profit-per-scooter"
      onRowClick={(r) => navigate(`/sales/${r.saleId}`)}
      summary={[
        ['Scooters sold', num(rows.length)],
        ['Sold for', rs(revenue)],
        ['Profit on scooters', rs(profit)],
        ['Profit on parts', rs(parts.margin)],
        ...(parts.charges > 0 ? ([['Charges collected', rs(parts.charges)]] as [string, string][]) : []),
      ]}
      emptyText={`No scooters sold ${period === 'All time' ? 'yet' : 'in this period'}`}
    />
  );
}
