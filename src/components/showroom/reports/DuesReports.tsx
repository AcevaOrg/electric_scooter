import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { BookOpen } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Chips, ReportTable } from '@/components/showroom/reports/ReportTable';
import { CustomerPicker } from '@/components/showroom/CustomerPicker';
import { EmptyState } from '@/components/showroom/common';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { fmtDate, num, rs } from '@/lib/showroom/format';
import {
  customerDues,
  payables,
  recoveryList,
  statement,
  type CustomerDueRow,
  type DateRange,
  type PayableItem,
  type RecoveryRow,
  type StatementRow,
  type SupplierDueRow,
} from '@/lib/showroom/reports';
import type { ReportColumn } from '@/lib/reportExport';
import { cn } from '@/lib/utils';

type DuesView = 'dues' | 'collect';
type Window = '0' | '7' | '15' | '30';

/** Who owes what, oldest first, and the list of payments to collect soon. */
export function ReceivablesReport({ branch }: { branch: string }) {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [view, setView] = useState<DuesView>('dues');
  const [days, setDays] = useState<Window>('7');
  const dues = useMemo(() => customerDues(data, derived, { branch, today: derived.today }), [data, derived, branch]);
  const recovery = useMemo(
    () => recoveryList(data, derived, { branch, today: derived.today, days: Number(days) }),
    [data, derived, branch, days]
  );

  const viewChips = (
    <Chips
      label="Show"
      value={view}
      onChange={setView}
      options={[
        { value: 'dues', label: 'Who owes' },
        { value: 'collect', label: 'To collect soon' },
      ]}
    />
  );

  if (view === 'collect') {
    const toCollect = recovery.reduce((t, r) => t + r.amount, 0);
    const cols: ReportColumn<RecoveryRow>[] = [
      { header: 'Due date', value: (r) => r.dueDate, format: 'date' },
      { header: 'Customer', value: (r) => r.customer },
      { header: 'Phone', value: (r) => r.phone },
      { header: 'Amount', value: (r) => r.amount, format: 'money', total: toCollect },
      {
        header: 'Days late',
        value: (r) => r.daysLate,
        format: 'number',
        render: (r) => <span className={cn('tabular-nums', r.daysLate > 0 && 'font-semibold text-destructive')}>{r.daysLate || '-'}</span>,
      },
      { header: 'Sale no.', value: (r) => r.saleNumber, extra: true },
      { header: 'For', value: (r) => (r.what === 'installment' ? `Installment ${r.seq}` : 'Promised payment'), extra: true },
      { header: 'Guarantor', value: (r) => [r.guarantor, r.guarantorPhone].filter(Boolean).join(' · '), extra: true },
    ];
    return (
      <ReportTable
        title="To collect soon"
        description="Late ones first."
        subtitle={`Due up to ${days === '0' ? 'today' : `${days} days from ${fmtDate(derived.today)}`}`}
        columns={cols}
        rows={recovery}
        rowKey={(r) => r.key}
        fileName="to-collect"
        emptyText="Nothing to collect"
        onRowClick={(r) => navigate(`/sales/${r.saleId}`)}
        rowClassName={(r) => (r.daysLate > 0 ? 'bg-destructive/5' : undefined)}
        summary={[
          ['To collect', rs(toCollect)],
          ['Late', rs(recovery.filter((r) => r.daysLate > 0).reduce((t, r) => t + r.amount, 0))],
          ['Customers', num(new Set(recovery.map((r) => r.customerId)).size)],
        ]}
        toolbar={
          <>
            {viewChips}
            <Chips
              label="Due within"
              value={days}
              onChange={setDays}
              options={[
                { value: '0', label: 'Today' },
                { value: '7', label: 'Next 7 days' },
                { value: '15', label: 'Next 15 days' },
                { value: '30', label: 'Next 30 days' },
              ]}
            />
          </>
        }
      />
    );
  }

  const total = dues.reduce((t, r) => t + r.balance, 0);
  const late = dues.reduce((t, r) => t + r.overdueAmount, 0);
  const over90 = dues.filter((r) => r.ageDays > 90).reduce((t, r) => t + r.balance, 0);
  const cols: ReportColumn<CustomerDueRow>[] = [
    { header: 'Customer', value: (r) => r.name },
    { header: 'Phone', value: (r) => r.phone },
    { header: 'Still to pay', value: (r) => r.balance, format: 'money', total },
    {
      header: 'Late',
      value: (r) => r.overdueAmount,
      format: 'money',
      total: late,
      render: (r) => (r.overdueAmount > 0 ? <span className="font-semibold text-destructive">{rs(r.overdueAmount)}</span> : <span className="text-muted-foreground">-</span>),
    },
    { header: 'Next due', value: (r) => r.nextDueDate, format: 'date' },
    { header: 'CNIC', value: (r) => r.cnic, extra: true },
    { header: 'Owes since', value: (r) => r.oldestDay, format: 'date', extra: true },
    { header: 'Days', value: (r) => r.ageDays, format: 'number', extra: true },
    { header: 'Open sales', value: (r) => r.openSales, format: 'number', total: dues.reduce((t, r) => t + r.openSales, 0), extra: true },
    { header: 'Late installments', value: (r) => r.overdueCount, format: 'number', total: dues.reduce((t, r) => t + r.overdueCount, 0), extra: true },
    { header: 'Promised on', value: (r) => r.promisedDate, format: 'date', extra: true },
  ];
  return (
    <ReportTable
      title="Who owes"
      subtitle={`As of ${fmtDate(derived.today)}`}
      columns={cols}
      rows={dues}
      rowKey={(r) => r.customerId}
      fileName="customers-who-owe"
      emptyText="No customer owes anything"
      onRowClick={(r) => navigate(`/customers/${r.customerId}`)}
      rowClassName={(r) => (r.overdueCount > 0 ? 'bg-destructive/5' : undefined)}
      toolbar={viewChips}
      summary={[
        ['Customers', num(dues.length)],
        ['Total to collect', rs(total)],
        ['Late installments', rs(late)],
        ['Owed over 90 days', rs(over90)],
      ]}
    />
  );
}

/** What we owe each supplier; each unpaid bill can be shown too. */
export function PayablesReport() {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [view, setView] = useState<'suppliers' | 'bills'>('suppliers');
  const { rows, items } = useMemo(() => payables(data, derived, { today: derived.today }), [data, derived]);
  const owed = rows.filter((r) => r.balance > 0).reduce((t, r) => t + r.balance, 0);
  const advance = rows.filter((r) => r.balance < 0).reduce((t, r) => t - r.balance, 0);
  const summary: [string, string][] = [
    ['We owe', rs(owed)],
    ['Suppliers', num(rows.filter((r) => r.balance > 0).length)],
    ...(advance > 0 ? ([['Paid in advance', rs(advance)]] as [string, string][]) : []),
  ];
  const toolbar = (
    <Chips
      label="Show"
      value={view}
      onChange={setView}
      options={[
        { value: 'suppliers', label: 'By supplier' },
        { value: 'bills', label: 'Each unpaid bill' },
      ]}
    />
  );

  if (view === 'bills') {
    const itemCols: ReportColumn<PayableItem>[] = [
      { header: 'Date', value: (r) => r.day, format: 'date' },
      { header: 'Supplier', value: (r) => r.supplier },
      { header: 'Bill', value: (r) => r.description },
      { header: 'Still owed', value: (r) => r.remaining, format: 'money', total: items.reduce((t, r) => t + r.remaining, 0) },
      { header: 'Days', value: (r) => r.ageDays, format: 'number' },
      { header: 'Ref', value: (r) => r.ref, extra: true },
      { header: 'Amount', value: (r) => r.amount, format: 'money', total: items.reduce((t, r) => t + r.amount, 0), extra: true },
      { header: 'Paid / returned', value: (r) => r.settled, format: 'money', total: items.reduce((t, r) => t + r.settled, 0), extra: true },
    ];
    return (
      <ReportTable
        title="Each unpaid bill"
        subtitle={`As of ${fmtDate(derived.today)}`}
        columns={itemCols}
        rows={items}
        rowKey={(r) => `${r.supplierId}:${r.ref}:${r.day}:${r.amount}`}
        fileName="unpaid-supplier-bills"
        emptyText="No unpaid bills"
        onRowClick={(r) => navigate(`/suppliers/${r.supplierId}`)}
        toolbar={toolbar}
        summary={summary}
      />
    );
  }

  const cols: ReportColumn<SupplierDueRow>[] = [
    { header: 'Supplier', value: (r) => r.name },
    { header: 'Phone', value: (r) => r.phone },
    {
      header: 'We owe',
      value: (r) => r.balance,
      format: 'money',
      total: owed,
      render: (r) => (r.balance < 0 ? <span className="text-success">{rs(-r.balance)} advance</span> : rs(r.balance)),
    },
    { header: 'Owed since', value: (r) => r.oldestDay, format: 'date' },
    { header: 'Oldest unpaid', value: (r) => r.oldestRef, extra: true },
    { header: 'Days', value: (r) => r.ageDays, format: 'number', extra: true },
    { header: 'Unpaid bills', value: (r) => r.unpaidItems, format: 'number', total: rows.reduce((t, r) => t + r.unpaidItems, 0), extra: true },
    { header: 'Total billed', value: (r) => r.billed, format: 'money', total: rows.reduce((t, r) => t + r.billed, 0), extra: true },
  ];
  return (
    <ReportTable
      title="By supplier"
      subtitle={`As of ${fmtDate(derived.today)}`}
      columns={cols}
      rows={rows}
      rowKey={(r) => r.supplierId}
      fileName="suppliers-we-owe"
      emptyText="Nothing owed to suppliers"
      onRowClick={(r) => navigate(`/suppliers/${r.supplierId}`)}
      toolbar={toolbar}
      summary={summary}
    />
  );
}

/** One customer's or supplier's account, every entry with the balance after it. */
export function LedgerReport({ range, period }: { range: DateRange; period: string }) {
  const { data, derived } = useShowroom();
  const { can } = useAuth();
  const [book, setBook] = useState<'customer' | 'supplier'>('customer');
  const [customerId, setCustomerId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const ownerId = book === 'customer' ? customerId : supplierId;
  const st = useMemo(() => (ownerId ? statement(derived, book, ownerId, range) : undefined), [derived, book, ownerId, range]);
  const party = book === 'customer' ? derived.customerById.get(customerId) : derived.supplierById.get(supplierId);
  const suppliers = data.suppliers.filter((s) => !s.isDeleted).sort((a, b) => a.name.localeCompare(b.name));
  const isCust = book === 'customer';

  const picker = (
    <div className="flex flex-wrap items-center gap-2">
      {can.purchase && (
        <Chips
          label="Account of"
          value={book}
          onChange={setBook}
          options={[
            { value: 'customer', label: 'Customer' },
            { value: 'supplier', label: 'Supplier' },
          ]}
        />
      )}
      {isCust ? (
        <div className="w-full sm:w-80">
          <CustomerPicker value={customerId} onChange={setCustomerId} />
        </div>
      ) : (
        <Select value={supplierId} onValueChange={setSupplierId}>
          <SelectTrigger className="w-full sm:w-80">
            <SelectValue placeholder="Choose a supplier" />
          </SelectTrigger>
          <SelectContent>
            {suppliers.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                {s.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  );

  if (!st || !party) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border bg-card p-4 shadow-card">{picker}</div>
        <EmptyState icon={<BookOpen className="h-8 w-8" />} title={`Choose a ${book}`} />
      </div>
    );
  }

  const fmtBal = (n: number) => (n < 0 ? `${rs(-n)} ${isCust ? 'credit' : 'advance'}` : rs(n));
  const cols: ReportColumn<StatementRow>[] = [
    { header: 'Date', value: (r) => r.day, format: 'date', total: '' },
    { header: 'Details', value: (r) => r.description, total: 'Closing balance' },
    { header: isCust ? 'Charged' : 'Paid / returned', value: (r) => r.debit || null, format: 'money', total: st.debit },
    { header: isCust ? 'Paid' : 'Billed', value: (r) => r.credit || null, format: 'money', total: st.credit },
    {
      header: 'Balance',
      value: (r) => r.balance,
      format: 'money',
      total: st.closing,
      render: (r) => <span className={cn('font-medium', r.balance < 0 && 'text-success')}>{r.balance < 0 ? `${rs(-r.balance)} cr` : rs(r.balance)}</span>,
    },
    { header: 'Ref', value: (r) => r.ref, extra: true },
  ];
  return (
    <ReportTable
      title={party.name}
      description={isCust ? 'Balance = what the customer still owes.' : 'Balance = what we still owe the supplier.'}
      subtitle={`${party.name}${party.phone ? ` · ${party.phone}` : ''} · ${period}`}
      columns={cols}
      rows={st.rows}
      rowKey={(r) => r.id}
      fileName={`statement-${party.name.replace(/\s+/g, '-').toLowerCase()}`}
      emptyText="No entries in this period"
      toolbar={picker}
      summary={[
        ['Balance at start', fmtBal(st.opening)],
        [isCust ? 'Charged' : 'Paid / returned', rs(st.debit)],
        [isCust ? 'Paid' : 'Billed', rs(st.credit)],
        ['Balance at end', fmtBal(st.closing)],
      ]}
    />
  );
}
