import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  ArrowLeft,
  BarChart3,
  Bike,
  BookOpen,
  CalendarClock,
  ChevronRight,
  FileSpreadsheet,
  Landmark,
  PiggyBank,
  ReceiptText,
  Search,
  ShieldCheck,
  TrendingUp,
  Truck,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ALL_BRANCHES, BranchSelect, Page, PageHeader } from '@/components/showroom/common';
import { RangeFilter } from '@/components/showroom/reports/RangeFilter';
import { presetRange, rangeLabel, type Preset } from '@/components/showroom/reports/range';
import { StockReport, UnitHistoryReport } from '@/components/showroom/reports/StockReports';
import { ProfitPerScooterReport, SalesRegisterReport } from '@/components/showroom/reports/SalesReports';
import { LedgerReport, PayablesReport, ReceivablesReport } from '@/components/showroom/reports/DuesReports';
import {
  CashBookReport,
  CollectionReport,
  ExpenseReportView,
  PnlReport,
  PurchaseRegisterReport,
  WarrantyReport,
} from '@/components/showroom/reports/MoneyReports';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import type { Permissions } from '@/lib/showroom/permissions';
import type { DateRange } from '@/lib/showroom/reports';

type ReportKey =
  | 'stock'
  | 'unit'
  | 'sales'
  | 'profit'
  | 'receivables'
  | 'payables'
  | 'ledger'
  | 'purchases'
  | 'expenses'
  | 'cashbook'
  | 'pnl'
  | 'installments'
  | 'warranty';

type Group = 'money' | 'sales' | 'stock';

interface ReportDef {
  key: ReportKey;
  label: string;
  hint: string;
  icon: LucideIcon;
  group: Group;
  /** Uses the period filter. */
  range: boolean;
  /** Uses the branch filter. */
  branch: boolean;
  needs?: keyof Permissions;
}

const GROUPS: { key: Group; title: string }[] = [
  { key: 'money', title: 'Money' },
  { key: 'sales', title: 'Sales and customers' },
  { key: 'stock', title: 'Stock and suppliers' },
];

// The keys stay the same: other screens link to /reports?r=cashbook and /reports?r=pnl.
const REPORTS: ReportDef[] = [
  { key: 'cashbook', group: 'money', label: 'Money in and out', hint: 'Every payment received and paid, with the balance', icon: Landmark, range: true, branch: true },
  { key: 'expenses', group: 'money', label: 'Expenses', hint: 'Where the money was spent', icon: Wallet, range: true, branch: true },
  { key: 'pnl', group: 'money', label: 'Profit and loss', hint: 'Sales minus costs and expenses', icon: PiggyBank, range: true, branch: true, needs: 'seeProfit' },
  { key: 'profit', group: 'money', label: 'Profit on each scooter', hint: 'What every sold scooter earned', icon: TrendingUp, range: true, branch: true, needs: 'seeProfit' },
  { key: 'sales', group: 'sales', label: 'Sales', hint: 'What was sold, and for how much', icon: ReceiptText, range: true, branch: true },
  { key: 'receivables', group: 'sales', label: 'Customers who owe', hint: 'Who owes money, and what to collect', icon: Users, range: false, branch: true },
  { key: 'installments', group: 'sales', label: 'Installments collected', hint: 'Due and collected, month by month', icon: CalendarClock, range: true, branch: true },
  { key: 'ledger', group: 'sales', label: 'Account statement', hint: 'Every entry of one customer or supplier', icon: BookOpen, range: true, branch: false },
  { key: 'stock', group: 'stock', label: 'Stock', hint: 'Scooters and parts in the showroom now', icon: Bike, range: false, branch: true },
  { key: 'unit', group: 'stock', label: 'Find a scooter', hint: 'Full history of one scooter by its number', icon: Search, range: false, branch: false },
  { key: 'purchases', group: 'stock', label: 'Purchases', hint: 'Stock bought from suppliers', icon: FileSpreadsheet, range: true, branch: true, needs: 'purchase' },
  { key: 'payables', group: 'stock', label: 'Suppliers we owe', hint: 'What the showroom still has to pay', icon: Truck, range: false, branch: false, needs: 'purchase' },
  { key: 'warranty', group: 'stock', label: 'Warranty ending soon', hint: 'Customers to call before their warranty ends', icon: ShieldCheck, range: false, branch: true },
];

export default function Reports() {
  const { can } = useAuth();
  const [params, setParams] = useSearchParams();
  const available = useMemo(() => REPORTS.filter((r) => !r.needs || can[r.needs]), [can]);
  const current = available.find((r) => r.key === params.get('r'));

  // The period and branch stay the same when moving from one report to another.
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState<DateRange>(() => presetRange('month'));
  const [branch, setBranch] = useState<string>(ALL_BRANCHES);
  const { branches } = useShowroom();
  const multiBranch = branches.length > 1;
  const period = rangeLabel(range);

  const open = (key: ReportKey | null) => {
    const next = new URLSearchParams(params);
    if (key) next.set('r', key);
    else next.delete('r');
    setParams(next);
    window.scrollTo({ top: 0 });
  };

  if (!current) {
    return (
      <Page>
        <PageHeader title="Reports" icon={<BarChart3 className="h-5 w-5" />} />
        <div className="space-y-7">
          {GROUPS.map((g) => {
            const list = available.filter((r) => r.group === g.key);
            if (!list.length) return null;
            return (
              <section key={g.key}>
                <h2 className="mb-3 text-lg font-semibold">{g.title}</h2>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {list.map((r) => (
                    <button
                      key={r.key}
                      type="button"
                      onClick={() => open(r.key)}
                      className="group flex min-w-0 items-center gap-3.5 rounded-xl border bg-card p-4 text-left shadow-card transition-[box-shadow,border-color] hover:border-primary/35 hover:shadow-raised focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25"
                    >
                      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
                        <r.icon className="h-5 w-5" />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[16px] font-semibold">{r.label}</span>
                        <span className="mt-0.5 block text-[13.5px] leading-snug text-muted-foreground">{r.hint}</span>
                      </span>
                      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground/60 group-hover:text-foreground" />
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      </Page>
    );
  }

  const body = (() => {
    const p = { range, branch, period };
    switch (current.key) {
      case 'stock':
        return <StockReport branch={branch} />;
      case 'unit':
        return <UnitHistoryReport />;
      case 'sales':
        return <SalesRegisterReport {...p} />;
      case 'profit':
        return <ProfitPerScooterReport {...p} />;
      case 'receivables':
        return <ReceivablesReport branch={branch} />;
      case 'payables':
        return <PayablesReport />;
      case 'ledger':
        return <LedgerReport range={range} period={period} />;
      case 'purchases':
        return <PurchaseRegisterReport {...p} />;
      case 'expenses':
        return <ExpenseReportView {...p} />;
      case 'cashbook':
        return <CashBookReport {...p} />;
      case 'pnl':
        return <PnlReport {...p} />;
      case 'installments':
        return <CollectionReport {...p} />;
      case 'warranty':
        return <WarrantyReport branch={branch} />;
    }
  })();

  return (
    <Page>
      <Button variant="ghost" size="sm" className="-ml-2 mb-3 text-muted-foreground" onClick={() => open(null)}>
        <ArrowLeft className="mr-1.5 h-4 w-4" /> All reports
      </Button>
      <PageHeader title={current.label} icon={<current.icon className="h-5 w-5" />} />
      {(current.range || (current.branch && multiBranch)) && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          {current.range && (
            <RangeFilter
              preset={preset}
              range={range}
              onChange={(p, r) => {
                setPreset(p);
                setRange(r);
              }}
            />
          )}
          {current.branch && multiBranch && <BranchSelect value={branch} onChange={setBranch} />}
          {current.range && <span className="ml-auto text-[14px] font-medium text-muted-foreground">{period}</span>}
        </div>
      )}
      <div data-scroll-tables className="min-w-0 space-y-4">
        {body}
      </div>
    </Page>
  );
}
