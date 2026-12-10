import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Chips, ReportTable } from '@/components/showroom/reports/ReportTable';
import { useShowroom } from '@/contexts/useShowroom';
import { PAYMENT_METHOD_LABEL } from '@/lib/showroom/derive';
import { fmtDate, fmtMonth, num, rs } from '@/lib/showroom/format';
import {
  cashBook,
  expenseReport,
  installmentCollection,
  profitAndLoss,
  purchaseRegister,
  warrantyExpiry,
  type CashBookRow,
  type CashDayRow,
  type CollectionRow,
  type DateRange,
  type ExpensePivotRow,
  type ExpenseRow,
  type PnlRow,
  type PurchaseRegisterRow,
  type WarrantyExpiryRow,
} from '@/lib/showroom/reports';
import type { ReportColumn } from '@/lib/reportExport';
import type { PaymentMethod } from '@/types/showroom';
import { cn } from '@/lib/utils';

interface Props {
  range: DateRange;
  branch: string;
  period: string;
}

const ALL = '__all__';

// ------------------------------------------------------------------
// Purchases
// ------------------------------------------------------------------

export function PurchaseRegisterReport({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [supplierId, setSupplierId] = useState(ALL);
  const [modelId, setModelId] = useState(ALL);
  const reg = useMemo(
    () =>
      purchaseRegister(data, derived, {
        range,
        branch,
        supplierId: supplierId === ALL ? undefined : supplierId,
        modelId: modelId === ALL ? undefined : modelId,
      }),
    [data, derived, range, branch, supplierId, modelId]
  );
  const suppliers = data.suppliers.filter((s) => !s.isDeleted).sort((a, b) => a.name.localeCompare(b.name));
  const models = data.models.filter((m) => !m.isDeleted).sort((a, b) => `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`));

  const cols: ReportColumn<PurchaseRegisterRow>[] = [
    { header: 'Date', value: (r) => r.day, format: 'date' },
    { header: 'Supplier', value: (r) => r.supplier },
    { header: 'Item', value: (r) => r.item },
    { header: 'Qty', value: (r) => r.qty, format: 'number', total: reg.rows.filter((r) => r.status === 'Posted').reduce((t, r) => t + r.qty, 0) },
    { header: 'Amount', value: (r) => r.amount, format: 'money', total: reg.total },
    { header: 'Invoice', value: (r) => r.number, extra: true },
    { header: 'Supplier bill no.', value: (r) => r.supplierInvoiceNo, extra: true },
    { header: 'Type', value: (r) => r.kind, extra: true },
    { header: 'Price each', value: (r) => r.unitCost, format: 'money', extra: true },
    { header: 'Freight / extra', value: (r) => r.extra, format: 'money', total: reg.extra, extra: true },
    { header: 'Chassis numbers', value: (r) => r.chassisNos, render: (r) => <span className="font-mono text-xs">{r.chassisNos}</span>, extra: true },
    { header: 'Status', value: (r) => r.status, extra: true },
  ];
  return (
    <ReportTable
      title="Stock bought"
      subtitle={period}
      columns={cols}
      rows={reg.rows}
      rowKey={(r) => r.key}
      fileName="purchases"
      emptyText="Nothing bought in this period"
      onRowClick={(r) => navigate(`/purchases/${r.invoiceId}`)}
      rowClassName={(r) => (r.status === 'Cancelled' ? 'text-muted-foreground line-through' : undefined)}
      summary={[
        ['Bought for', rs(reg.total)],
        ['Scooters bought', num(reg.scooters)],
        ['Supplier bills', num(reg.invoices)],
        ...(reg.extra > 0 ? ([['Freight / extra', rs(reg.extra)]] as [string, string][]) : []),
      ]}
      toolbar={
        <>
          <Select value={supplierId} onValueChange={setSupplierId}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All suppliers</SelectItem>
              {suppliers.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={modelId} onValueChange={setModelId}>
            <SelectTrigger className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All models</SelectItem>
              {models.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.brand} {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </>
      }
    />
  );
}

// ------------------------------------------------------------------
// Expenses
// ------------------------------------------------------------------

export function ExpenseReportView({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const [view, setView] = useState<'category' | 'list'>('category');
  const rep = useMemo(() => expenseReport(data, derived, { range, branch }), [data, derived, range, branch]);
  const summary: [string, string][] = [
    ['Total spent', rs(rep.total)],
    ['Showroom running costs', rs(rep.total - rep.linkedTotal)],
    ...(rep.linkedTotal > 0 ? ([['Spent on scooters', rs(rep.linkedTotal)]] as [string, string][]) : []),
    ['Entries', num(rep.rows.length)],
  ];
  const toolbar = (
    <Chips
      label="Show"
      value={view}
      onChange={setView}
      options={[
        { value: 'category', label: 'By category' },
        { value: 'list', label: 'Every expense' },
      ]}
    />
  );

  if (view === 'list') {
    const listCols: ReportColumn<ExpenseRow>[] = [
      { header: 'Date', value: (r) => r.day, format: 'date' },
      { header: 'Category', value: (r) => r.category },
      { header: 'Amount', value: (r) => r.amount, format: 'money', total: rep.total },
      { header: 'Paid from', value: (r) => r.account },
      { header: 'Note', value: (r) => r.note },
      { header: 'No.', value: (r) => r.number, extra: true },
      { header: 'Method', value: (r) => PAYMENT_METHOD_LABEL[r.method as PaymentMethod] || r.method, extra: true },
      { header: 'Scooter', value: (r) => r.scooter, render: (r) => <span className="font-mono text-xs">{r.scooter}</span>, extra: true },
      { header: 'Entered by', value: (r) => r.user, extra: true },
    ];
    return (
      <ReportTable
        title="Every expense"
        subtitle={period}
        columns={listCols}
        rows={rep.rows}
        rowKey={(r) => r.id}
        fileName="expenses"
        emptyText="No expenses in this period"
        toolbar={toolbar}
        summary={summary}
      />
    );
  }

  const pivotCols: ReportColumn<ExpensePivotRow>[] = [
    { header: 'Category', value: (r) => r.category },
    { header: 'Total', value: (r) => r.total, format: 'money', total: rep.total },
    { header: 'Spent on scooters', value: (r) => r.linked || null, format: 'money', total: rep.linkedTotal, extra: true },
    ...rep.months.map((m) => ({
      header: fmtMonth(m),
      value: (r: ExpensePivotRow) => r.byMonth[m] || null,
      format: 'money' as const,
      total: rep.pivot.reduce((t, r) => t + (r.byMonth[m] || 0), 0),
      extra: true,
    })),
  ];
  return (
    <ReportTable
      title="By category"
      subtitle={period}
      columns={pivotCols}
      rows={rep.pivot}
      rowKey={(r) => r.category}
      fileName="expenses-by-category"
      emptyText="No expenses in this period"
      toolbar={toolbar}
      summary={summary}
    />
  );
}

// ------------------------------------------------------------------
// Money in and out (cash book)
// ------------------------------------------------------------------

export function CashBookReport({ range, branch, period }: Props) {
  const { data, derived, accounts } = useShowroom();
  const [accountId, setAccountId] = useState<string>('all');
  const [view, setView] = useState<'entries' | 'days'>('entries');
  const cb = useMemo(() => cashBook(data, derived, { range, branch, accountId }), [data, derived, range, branch, accountId]);
  const accountName = accountId === 'all' ? 'All accounts' : accounts.find((a) => a.id === accountId)?.name || '';

  const toolbar = (
    <>
      <Select value={accountId} onValueChange={setAccountId}>
        <SelectTrigger className="w-48">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All accounts</SelectItem>
          {accounts.map((a) => (
            <SelectItem key={a.id} value={a.id}>
              {a.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Chips
        label="Show"
        value={view}
        onChange={setView}
        options={[
          { value: 'entries', label: 'Every entry' },
          { value: 'days', label: 'Day totals' },
        ]}
      />
    </>
  );
  const summary: [string, string][] = [
    ['Money at start', rs(cb.opening)],
    ['Came in', rs(cb.totalIn)],
    ['Went out', rs(cb.totalOut)],
    ['Money at end', rs(cb.closing)],
  ];

  if (view === 'days') {
    const cols: ReportColumn<CashDayRow>[] = [
      { header: 'Day', value: (r) => r.day, format: 'date' },
      { header: 'Came in', value: (r) => r.inAmt, format: 'money', total: cb.totalIn },
      { header: 'Went out', value: (r) => r.outAmt, format: 'money', total: cb.totalOut },
      { header: 'Money at end of day', value: (r) => r.closing, format: 'money', total: cb.closing },
      { header: 'Money at start of day', value: (r) => r.opening, format: 'money', total: cb.opening, extra: true },
      { header: 'Entries', value: (r) => r.entries, format: 'number', total: cb.rows.length, extra: true },
    ];
    return (
      <ReportTable
        title={`Day totals: ${accountName}`}
        subtitle={period}
        columns={cols}
        rows={cb.days}
        rowKey={(r) => r.day}
        fileName="money-by-day"
        emptyText="No money came in or went out in this period"
        toolbar={toolbar}
        summary={summary}
      />
    );
  }

  const cols: ReportColumn<CashBookRow>[] = [
    { header: 'Date', value: (r) => r.date, format: 'date' },
    { header: 'Details', value: (r) => r.description },
    {
      header: 'Came in',
      value: (r) => r.inAmt || null,
      format: 'money',
      total: cb.totalIn,
      render: (r) => (r.inAmt ? <span className="text-success">{rs(r.inAmt)}</span> : null),
    },
    { header: 'Went out', value: (r) => r.outAmt || null, format: 'money', total: cb.totalOut },
    { header: 'Balance', value: (r) => r.balance, format: 'money', total: cb.closing },
    { header: 'Ref', value: (r) => r.ref, extra: true },
    ...(accountId === 'all' ? [{ header: 'Account', value: (r: CashBookRow) => r.account, extra: true }] : []),
  ];
  return (
    <ReportTable
      title={`Every entry: ${accountName}`}
      subtitle={period}
      columns={cols}
      rows={cb.rows}
      rowKey={(r) => r.id}
      fileName="money-in-and-out"
      emptyText="No money came in or went out in this period"
      toolbar={toolbar}
      summary={summary}
    />
  );
}

// ------------------------------------------------------------------
// Profit and loss
// ------------------------------------------------------------------

interface PnlLine {
  key: string;
  label: string;
  kind: 'head' | 'line' | 'sub' | 'total';
  get?: (r: PnlRow) => number;
}

export function PnlReport({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const pnl = useMemo(() => profitAndLoss(data, derived, { range, branch }), [data, derived, range, branch]);
  const allLines: PnlLine[] = [
    { key: 'h-rev', label: 'Sales', kind: 'head' },
    { key: 'scooterSales', label: 'Scooters sold (after discount)', kind: 'line', get: (r) => r.scooterSales },
    { key: 'partsSales', label: 'Parts and accessories', kind: 'line', get: (r) => r.partsSales },
    { key: 'charges', label: 'Registration, plate and other charges', kind: 'line', get: (r) => r.charges },
    { key: 'markup', label: 'Installment markup', kind: 'line', get: (r) => r.markup },
    { key: 'returns', label: 'Less: returned sales', kind: 'line', get: (r) => r.returns },
    { key: 'revenue', label: 'Total sales', kind: 'sub', get: (r) => r.revenue },
    { key: 'h-cogs', label: 'Cost of what was sold', kind: 'head' },
    { key: 'cogsScooters', label: 'Scooters (price paid, freight, expenses on them)', kind: 'line', get: (r) => r.cogsScooters },
    { key: 'cogsParts', label: 'Parts and accessories', kind: 'line', get: (r) => r.cogsParts },
    { key: 'cogsFree', label: 'Free items given', kind: 'line', get: (r) => r.cogsFree },
    { key: 'cogsReturned', label: 'Less: returned goods back in stock', kind: 'line', get: (r) => r.cogsReturned },
    { key: 'cogs', label: 'Total cost', kind: 'sub', get: (r) => r.cogs },
    { key: 'gross', label: 'Gross profit (sales minus cost)', kind: 'total', get: (r) => r.gross },
    { key: 'h-oi', label: 'Other income', kind: 'head' },
    { key: 'lateFees', label: 'Late fees', kind: 'line', get: (r) => r.lateFees },
    { key: 'deductions', label: 'Kept from returns', kind: 'line', get: (r) => r.deductions },
    { key: 'forfeits', label: 'Booking advances kept', kind: 'line', get: (r) => r.forfeits },
    { key: 'otherIncome', label: 'Total other income', kind: 'sub', get: (r) => r.otherIncome },
    { key: 'h-exp', label: 'Expenses', kind: 'head' },
    ...pnl.categories.map((c) => ({ key: `exp:${c}`, label: c, kind: 'line' as const, get: (r: PnlRow) => r.expenses[c] || 0 })),
    { key: 'opex', label: 'Total expenses', kind: 'sub', get: (r) => r.opex },
    { key: 'net', label: 'Net profit', kind: 'total', get: (r) => r.net },
  ];
  // Lines that are zero in every month (no markup, no free items ...) are left out.
  const lines = allLines.filter((l) => l.kind !== 'line' || !l.get || l.get(pnl.total) !== 0 || pnl.months.some((m) => l.get!(m) !== 0));

  const cols: ReportColumn<PnlLine>[] = [
    {
      header: 'Details',
      value: (l) => l.label,
      render: (l) => (
        <span className={cn(l.kind === 'line' && 'pl-4', l.kind === 'head' && 'text-[13px] font-semibold uppercase tracking-wide text-muted-foreground')}>{l.label}</span>
      ),
    },
    {
      header: 'Amount',
      value: (l) => (l.get ? l.get(pnl.total) : null),
      format: 'money',
      render: (l) =>
        l.get ? <span className={cn(l.key === 'net' && (pnl.total.net < 0 ? 'text-destructive' : 'text-success'))}>{rs(l.get(pnl.total))}</span> : null,
    },
    ...pnl.months.map((m) => ({
      header: fmtMonth(m.month),
      value: (l: PnlLine) => (l.get ? l.get(m) : null),
      format: 'money' as const,
      extra: true,
    })),
  ];
  return (
    <ReportTable
      title="Statement"
      subtitle={period}
      columns={cols}
      rows={pnl.months.length ? lines : []}
      rowKey={(l) => l.key}
      fileName="profit-and-loss"
      emptyText="No sales or expenses in this period"
      summary={[
        ['Total sales', rs(pnl.total.revenue)],
        ['Gross profit', rs(pnl.total.gross)],
        ['Expenses', rs(pnl.total.opex)],
        ['Net profit', rs(pnl.total.net)],
      ]}
      rowClassName={(l) => (l.kind === 'total' ? 'bg-muted/60 font-bold' : l.kind === 'sub' ? 'font-semibold' : l.kind === 'head' ? 'bg-muted/20' : undefined)}
      maxHeightClass="max-h-[760px]"
    />
  );
}

// ------------------------------------------------------------------
// Installments collected
// ------------------------------------------------------------------

export function CollectionReport({ range, branch, period }: Props) {
  const { data, derived } = useShowroom();
  const { rows, total } = useMemo(() => installmentCollection(data, derived, { range, branch }), [data, derived, range, branch]);
  const cols: ReportColumn<CollectionRow>[] = [
    { header: 'Month', value: (r) => fmtMonth(r.month) },
    { header: 'Was due', value: (r) => r.due, format: 'money', total: total.due },
    { header: 'Collected', value: (r) => r.collected, format: 'money', total: total.collected },
    {
      header: 'Still late',
      value: (r) => r.stillOverdue,
      format: 'money',
      total: total.stillOverdue,
      render: (r) => <span className={cn(r.stillOverdue > 0 && 'font-semibold text-destructive')}>{rs(r.stillOverdue)}</span>,
    },
    { header: 'Collected %', value: (r) => r.rate, format: 'percent', total: total.rate },
    { header: 'Installments due', value: (r) => r.dueCount, format: 'number', total: total.dueCount, extra: true },
    { header: 'Receipts', value: (r) => r.receipts, format: 'number', total: total.receipts, extra: true },
    { header: 'Late fees charged', value: (r) => r.lateFees, format: 'money', total: total.lateFees, extra: true },
  ];
  return (
    <ReportTable
      title="Month by month"
      subtitle={period}
      columns={cols}
      rows={rows}
      rowKey={(r) => r.month}
      fileName="installments-collected"
      emptyText="No installments in this period"
      summary={[
        ['Was due', rs(total.due)],
        ['Collected', rs(total.collected)],
        ['Collected %', `${num(total.rate, 1)}%`],
        ['Still late', rs(total.stillOverdue)],
      ]}
    />
  );
}

// ------------------------------------------------------------------
// Warranty ending soon
// ------------------------------------------------------------------

type WarrantyWindow = '30' | '60' | '90' | '180';

export function WarrantyReport({ branch }: { branch: string }) {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [days, setDays] = useState<WarrantyWindow>('60');
  const rows = useMemo(() => warrantyExpiry(data, derived, { today: derived.today, withinDays: Number(days), branch }), [data, derived, days, branch]);
  const cols: ReportColumn<WarrantyExpiryRow>[] = [
    { header: 'Ends on', value: (r) => r.end, format: 'date' },
    { header: 'Days left', value: (r) => r.daysLeft, format: 'number' },
    { header: 'Part', value: (r) => r.part },
    { header: 'Customer', value: (r) => r.customer },
    { header: 'Phone', value: (r) => r.phone },
    { header: 'Scooter', value: (r) => r.model },
    { header: 'Chassis no.', value: (r) => r.chassisNo, render: (r) => <span className="font-mono text-xs">{r.chassisNo}</span>, extra: true },
    { header: 'Sale no.', value: (r) => r.saleNumber, extra: true },
    { header: 'Delivered', value: (r) => r.start, format: 'date', extra: true },
    { header: 'Km limit', value: (r) => (r.km ? `${num(r.km)} km` : ''), extra: true },
  ];
  return (
    <ReportTable
      title="Warranty ending soon"
      subtitle={`Ending within ${days} days of ${fmtDate(derived.today)}`}
      columns={cols}
      rows={rows}
      rowKey={(r) => r.key}
      fileName="warranty-ending"
      emptyText="No warranty ends in this time"
      onRowClick={(r) => navigate(`/stock/units/${r.unitId}`)}
      toolbar={
        <Chips
          label="Ending within"
          value={days}
          onChange={setDays}
          options={[
            { value: '30', label: 'Next 30 days' },
            { value: '60', label: 'Next 60 days' },
            { value: '90', label: 'Next 90 days' },
            { value: '180', label: 'Next 180 days' },
          ]}
        />
      }
    />
  );
}
