import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Plus, Search, Truck, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Avatar, EmptyState, Page, PageHeader, Pill, StatTile } from '@/components/showroom/common';
import { SupplierFormDialog } from '@/components/showroom/parties/partyShared';
import { daysSince, supplierInvoiceDues } from '@/components/showroom/parties/partyUtils';
import { useShowroom } from '@/contexts/useShowroom';
import { fmtDate, rs } from '@/lib/showroom/format';
import { cn } from '@/lib/utils';
import { useShowMore } from '@/components/showroom/showMore';

export default function Suppliers() {
  const { data, derived } = useShowroom();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [adding, setAdding] = useState(false);

  const rows = useMemo(
    () =>
      data.suppliers
        .filter((s) => !s.isDeleted)
        .map((s) => {
          const invoices = data.purchase_invoices.filter((p) => !p.isDeleted && p.status === 'posted' && p.supplierId === s.id);
          const lastInvoice = invoices.reduce<string | undefined>((m, p) => (!m || p.date > m ? p.date : m), undefined);
          const oldestUnpaid = supplierInvoiceDues(s.id, data, derived).find((d) => d.remaining > 0.5);
          return {
            s,
            balance: derived.supplierBalance.get(s.id) || 0,
            lastInvoice,
            oldestUnpaidDays: oldestUnpaid ? daysSince(oldestUnpaid.date) : undefined,
            invoiceCount: invoices.length,
          };
        }),
    [data, derived]
  );

  const payable = rows.reduce((t, r) => t + Math.max(0, r.balance), 0);
  const receivable = rows.reduce((t, r) => t + Math.max(0, -r.balance), 0);

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return rows
      .filter(
        (r) =>
          !t ||
          r.s.name.toLowerCase().includes(t) ||
          (r.s.company || '').toLowerCase().includes(t) ||
          (r.s.phone || '').includes(t) ||
          (r.s.ntn || '').toLowerCase().includes(t)
      )
      .sort((a, b) => b.balance - a.balance || a.s.name.localeCompare(b.s.name));
  }, [rows, q]);

  const { visible, more } = useShowMore(shown);
  return (
    <Page>
      <PageHeader
        title="Suppliers"
        icon={<Truck className="h-5 w-5" />}
        actions={
          <Button onClick={() => setAdding(true)}>
            <Plus className="mr-2 h-4 w-4" /> New supplier
          </Button>
        }
      />
      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-3">
        <StatTile label="Suppliers" value={rows.length} icon={<Truck className="h-4 w-4" />} />
        <StatTile label="Total payable" value={rs(payable)} tone={payable > 0 ? 'bad' : undefined} icon={<Wallet className="h-4 w-4" />} />
        {receivable > 0.5 && <StatTile label="Suppliers owe us" value={rs(receivable)} tone="good" />}
      </div>

      <div className="mb-4 flex items-center gap-3">
        <div className="relative w-full max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search name, company, phone, NTN" className="pl-9" />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState
          icon={<Truck className="h-8 w-8" />}
          title={rows.length ? 'No supplier matches' : 'No suppliers yet'}
          text={rows.length ? undefined : 'Add the companies and dealers you buy scooters and parts from.'}
          action={!rows.length && <Button onClick={() => setAdding(true)}>Add the first supplier</Button>}
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Phone</TableHead>
                <TableHead>NTN</TableHead>
                <TableHead className="text-center">Invoices</TableHead>
                <TableHead>Last invoice</TableHead>
                <TableHead className="text-right">Balance owed</TableHead>
                <TableHead className="text-right">Oldest unpaid</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map(({ s, balance, lastInvoice, oldestUnpaidDays, invoiceCount }) => (
                <TableRow key={s.id} className="cursor-pointer" onClick={() => navigate(`/suppliers/${s.id}`)}>
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Avatar name={s.name} />
                      <div className="min-w-0">
                        <div className="font-semibold">
                          {s.name}
                          {s.isActive === false && <span className="ml-2 text-xs font-normal text-muted-foreground">(inactive)</span>}
                        </div>
                        {s.company && <div className="text-[13px] text-muted-foreground">{s.company}</div>}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{s.phone || '-'}</TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-xs">{s.ntn || '-'}</TableCell>
                  <TableCell className="text-center tabular-nums">{invoiceCount}</TableCell>
                  <TableCell className="whitespace-nowrap">{lastInvoice ? fmtDate(lastInvoice) : '-'}</TableCell>
                  <TableCell className={cn('text-right font-semibold tabular-nums', balance > 0.5 ? 'text-destructive' : balance < -0.5 ? 'text-success' : 'text-muted-foreground')}>
                    {balance > 0.5 ? rs(balance) : balance < -0.5 ? `${rs(-balance)} (they owe)` : 'Nil'}
                  </TableCell>
                  <TableCell className="text-right">
                    {oldestUnpaidDays !== undefined ? <Pill tone={oldestUnpaidDays > 30 ? 'bad' : 'muted'}>{oldestUnpaidDays} days</Pill> : '-'}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {more}
        </div>
      )}

      <SupplierFormDialog open={adding} onOpenChange={setAdding} onSaved={(s) => navigate(`/suppliers/${s.id}`)} />
    </Page>
  );
}
