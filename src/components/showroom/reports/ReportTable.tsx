import { useState, type ReactNode } from 'react';
import { Columns3, FileSpreadsheet, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useShowroom } from '@/contexts/useShowroom';
import { cn } from '@/lib/utils';
import { downloadXlsx, type Cell } from '@/lib/showroom/excel';
import { formatCell, isNumericFormat, printReport, type ReportColumn } from '@/lib/reportExport';
import { useShowMore } from '@/components/showroom/showMore';

/** One-tap choice buttons (period, view): every option is visible, the chosen one is filled. */
export function Chips<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  /** The choice type comes from `value`, so a state setter fits here. */
  onChange: (value: NoInfer<T>) => void;
  options: { value: NoInfer<T>; label: string }[];
  label?: string;
}) {
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={o.value === value}
          onClick={() => onChange(o.value)}
          className={cn(
            'h-9 rounded-full border px-3.5 text-[14px] font-medium transition-colors',
            o.value === value ? 'border-primary bg-primary text-primary-foreground' : 'bg-card text-foreground hover:bg-muted'
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** The key figures of a report, in big numbers above the table. */
export function SummaryNumbers({ items }: { items: [string, string][] }) {
  if (!items.length) return null;
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0 rounded-xl border bg-card px-4 py-3 shadow-card">
          <div className="truncate text-[13.5px] text-muted-foreground">{label}</div>
          <div className="mt-0.5 truncate text-[20px] font-bold tabular-nums">{value}</div>
        </div>
      ))}
    </div>
  );
}

interface ReportTableProps<T> {
  title: string;
  description?: ReactNode;
  /** Shown under the title when printed, e.g. the period. */
  subtitle?: string;
  columns: ReportColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  /** Key figures shown in big numbers above the table, and printed. */
  summary?: [string, string][];
  fileName: string;
  emptyText?: string;
  /** View choices or filters, shown above the table. */
  toolbar?: ReactNode;
  /** Highlight a row (e.g. late, low stock). */
  rowClassName?: (row: T) => string | undefined;
  /** Click a row (e.g. open the record). */
  onRowClick?: (row: T) => void;
  /** Tailwind max-height class for the scroll area. */
  maxHeightClass?: string;
}

/**
 * A report: big summary numbers, then a table with only the main columns. "More columns" shows
 * the detail ones. Print prints what is on screen; Excel always has every column.
 */
export function ReportTable<T>({
  title,
  description,
  subtitle,
  columns,
  rows,
  rowKey,
  summary,
  fileName,
  emptyText = 'Nothing in this period',
  toolbar,
  rowClassName,
  onRowClick,
  maxHeightClass = 'max-h-[620px]',
}: ReportTableProps<T>) {
  const { settings } = useShowroom();
  const [allColumns, setAllColumns] = useState(false);
  const hasExtra = columns.some((c) => c.extra);
  const shown = allColumns ? columns : columns.filter((c) => !c.extra);
  const hasTotals = columns.some((c) => c.total !== undefined);
  // The first column says "Total" unless it has a figure of its own.
  const footerFor = (cols: ReportColumn<T>[]) =>
    hasTotals ? cols.map((c, i) => (c.total !== undefined ? c.total : i === 0 ? 'Total' : '')) : undefined;
  const footer = footerFor(shown);
  const numeric = (c: ReportColumn<T>) => isNumericFormat(c.format);
  // Only what is drawn is limited: Excel, print and the totals row use every row.
  const { visible, more } = useShowMore(rows);

  const exportXlsx = async () => {
    const sheet: Cell[][] = [columns.map((c) => c.header)];
    for (const r of rows) sheet.push(columns.map((c) => c.value(r) ?? null));
    const totals = footerFor(columns);
    if (totals) sheet.push(totals.map((v) => v ?? null));
    const meta: Cell[][] = [[settings.storeName], [title], ...(subtitle ? [[subtitle]] : []), ...(summary || []).map(([k, v]) => [k, v])];
    try {
      await downloadXlsx(fileName, [
        { name: title.slice(0, 31), rows: sheet, widths: columns.map((c) => (isNumericFormat(c.format) ? 14 : Math.min(40, Math.max(12, c.header.length + 4)))) },
        ...(meta.length > 2 ? [{ name: 'Summary', rows: meta, widths: [32, 24] }] : []),
      ]);
    } catch (err) {
      toast.error(`Could not create the Excel file: ${(err as Error).message}`);
    }
  };

  return (
    <div className="space-y-4">
      {summary && <SummaryNumbers items={summary} />}
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3 space-y-0 pb-4">
          <div className="min-w-0 space-y-1">
            <CardTitle className="text-lg">{title}</CardTitle>
            {description && <CardDescription className="text-[14px]">{description}</CardDescription>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasExtra && (
              <Button variant="ghost" size="sm" onClick={() => setAllColumns((v) => !v)}>
                <Columns3 className="mr-1.5 h-4 w-4" />
                {allColumns ? 'Fewer columns' : 'More columns'}
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={rows.length === 0}
              title="Print, or choose 'Save as PDF' in the print window"
              onClick={() => printReport({ title, storeName: settings.storeName, subtitle, summary, columns: shown, rows, footer })}
            >
              <Printer className="mr-1.5 h-4 w-4" />
              Print
            </Button>
            <Button variant="outline" size="sm" disabled={rows.length === 0} onClick={() => void exportXlsx()}>
              <FileSpreadsheet className="mr-1.5 h-4 w-4" />
              Excel
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {toolbar && <div className="flex flex-wrap items-center gap-2">{toolbar}</div>}
          <div className={cn('overflow-auto rounded-md border', maxHeightClass)}>
            <Table>
              <TableHeader className="sticky top-0 z-10 bg-muted">
                <TableRow>
                  {shown.map((c) => (
                    <TableHead key={c.header} className={cn('whitespace-nowrap px-3', numeric(c) && 'text-right')}>
                      {c.header}
                    </TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={shown.length} className="py-12 text-center text-[15px] text-muted-foreground">
                      {emptyText}
                    </TableCell>
                  </TableRow>
                ) : (
                  visible.map((row) => (
                    <TableRow
                      key={rowKey(row)}
                      className={cn(onRowClick && 'cursor-pointer', rowClassName?.(row))}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                    >
                      {shown.map((c) => (
                        <TableCell key={c.header} className={cn('px-3', numeric(c) && 'whitespace-nowrap text-right tabular-nums')}>
                          {c.render ? c.render(row) : formatCell(c.format, c.value(row))}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                )}
              </TableBody>
              {footer && rows.length > 0 && (
                <TableFooter className="sticky bottom-0 bg-muted">
                  <TableRow>
                    {shown.map((c, i) => (
                      <TableCell key={c.header} className={cn('px-3 font-bold', numeric(c) && 'whitespace-nowrap text-right tabular-nums')}>
                        {typeof footer[i] === 'number' ? formatCell(c.format, footer[i]) : footer[i]}
                      </TableCell>
                    ))}
                  </TableRow>
                </TableFooter>
              )}
            </Table>
            {more}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
