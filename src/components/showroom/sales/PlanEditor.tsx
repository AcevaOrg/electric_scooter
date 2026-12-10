import { useMemo, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Field, NumberInput } from '@/components/showroom/common';
import { addPeriods, LATE_FEE_TYPE_LABEL } from '@/lib/showroom/installments';
import { fmtDate, formatCnic, rs, todayStr } from '@/lib/showroom/format';
import { cn } from '@/lib/utils';
import type { InstallmentFrequency, LateFeeType } from '@/types/showroom';
import { downPaymentOf, planPreviewOf, type PlanState } from './planState';

/**
 * Installment plan. The four things asked every time (down payment, how many installments, weekly
 * or monthly, first due date) are always on screen with a plain summary; markup, late fee,
 * guarantor, cheques and the full schedule are folded away until needed.
 * `price` is what the plan covers (sale total after trade-in and credit used).
 */
export function PlanEditor({ value, onChange, price }: { value: PlanState; onChange: (s: PlanState) => void; price: number }) {
  const set = (patch: Partial<PlanState>) => onChange({ ...value, ...patch });
  const preview = useMemo(() => planPreviewOf(value, price), [value, price]);
  const down = downPaymentOf(value, price);
  const [more, setMore] = useState(() => !!value.guarantorName || !!value.cheques);
  const [showSchedule, setShowSchedule] = useState(false);
  const every = value.frequency === 'weekly' ? 'week' : 'month';

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Down payment" className="col-span-2" hint={value.downMode === 'percent' ? `= ${rs(down)}` : price > 0 ? `= ${Math.round((down / price) * 100)}% of ${rs(price)}` : undefined}>
          <div className="flex gap-1.5">
            <NumberInput value={value.downValue} onChange={(n) => set({ downValue: n })} min={0} />
            <Select
              value={value.downMode}
              onValueChange={(v) => {
                const mode = v as PlanState['downMode'];
                // Keep the same rupee amount when switching between % and amount.
                const next = mode === 'percent' ? (price > 0 ? Math.round((down / price) * 1000) / 10 : 0) : down;
                set({ downMode: mode, downValue: next });
              }}
            >
              <SelectTrigger className="w-24 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="percent">%</SelectItem>
                <SelectItem value="amount">Rs</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </Field>
        <Field label="How many installments">
          <NumberInput value={value.count} onChange={(n) => set({ count: Math.max(0, Math.floor(n)) })} min={1} step={1} />
        </Field>
        <Field label="Pay every">
          <Select
            value={value.frequency}
            onValueChange={(v) => {
              const frequency = v as InstallmentFrequency;
              set({ frequency, firstDueDate: value.firstDueTouched ? value.firstDueDate : addPeriods(todayStr(), 1, frequency) });
            }}
          >
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="monthly">Month</SelectItem>
              <SelectItem value="weekly">Week</SelectItem>
            </SelectContent>
          </Select>
        </Field>
        <Field label="First installment date" className="col-span-2">
          <Input type="date" value={value.firstDueDate} onChange={(e) => set({ firstDueDate: e.target.value, firstDueTouched: true })} />
        </Field>
      </div>

      {/* The plan in one sentence */}
      <div className="rounded-lg border border-primary/25 bg-primary/5 p-3">
        {preview.financed <= 0 ? (
          <p className="text-sm font-medium text-warning">Nothing is left to pay in installments. Choose Full payment instead.</p>
        ) : (
          <>
            <p className="text-[17px] font-bold">
              {preview.schedule.length} × {rs(preview.installmentAmount)} <span className="font-medium text-muted-foreground">every {every}</span>
            </p>
            <div className="mt-1.5 grid grid-cols-2 gap-x-4 gap-y-0.5 text-sm">
              <span className="text-muted-foreground">Down payment now</span>
              <span className="text-right tabular-nums">{rs(down)}</span>
              {preview.markupAmount > 0 && (
                <>
                  <span className="text-muted-foreground">Markup {value.markupPct}%</span>
                  <span className="text-right tabular-nums">{rs(preview.markupAmount)}</span>
                </>
              )}
              <span className="font-medium">Customer pays in all</span>
              <span className="text-right font-semibold tabular-nums">{rs(preview.grandTotal)}</span>
              {value.lateFeeEnabled && value.lateFeeValue > 0 && (
                <>
                  <span className="text-muted-foreground">Late fee</span>
                  <span className="text-right">
                    {value.lateFeeType === 'percent' ? `${value.lateFeeValue}%` : rs(value.lateFeeValue)}
                    {value.graceDays ? ` after ${value.graceDays} days` : ''}
                  </span>
                </>
              )}
            </div>
            {preview.schedule.length > 0 && (
              <button type="button" className="mt-2 text-sm font-medium text-primary hover:underline" onClick={() => setShowSchedule((v) => !v)}>
                {showSchedule ? 'Hide due dates' : 'See all due dates'}
              </button>
            )}
          </>
        )}
      </div>

      {showSchedule && preview.schedule.length > 0 && preview.financed > 0 && (
        <div className="max-h-56 overflow-auto rounded-md border" data-scroll-tables>
          <Table>
            <TableHeader className="sticky top-0 bg-muted">
              <TableRow>
                <TableHead className="h-9">No.</TableHead>
                <TableHead className="h-9">Due date</TableHead>
                <TableHead className="h-9 text-right">Amount</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.schedule.map((s) => (
                <TableRow key={s.seq}>
                  <TableCell className="py-1.5">{s.seq}</TableCell>
                  <TableCell className="py-1.5">{fmtDate(s.dueDate)}</TableCell>
                  <TableCell className="py-1.5 text-right tabular-nums">{rs(s.amount)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      <button
        type="button"
        onClick={() => setMore((v) => !v)}
        className="flex w-full items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-left hover:bg-muted/60"
        aria-expanded={more}
      >
        <span className="min-w-0">
          <span className="block text-[15px] font-medium">More plan options</span>
          <span className="block text-[13px] text-muted-foreground">Markup, late fee, guarantor, cheques</span>
        </span>
        <ChevronDown className={cn('h-4 w-4 shrink-0 transition-transform', more && 'rotate-180')} />
      </button>

      {more && (
        <div className="space-y-4">
          <Field label="Markup % (extra charged for installments)" hint={preview.markupAmount ? `= ${rs(preview.markupAmount)}` : 'On the amount paid in installments'}>
            <NumberInput value={value.markupPct} onChange={(n) => set({ markupPct: n })} min={0} />
          </Field>

          <div className="space-y-3 rounded-lg border p-3">
            <label className="flex items-center justify-between gap-2 text-[15px] font-medium">
              Late fee on late installments
              <Switch checked={value.lateFeeEnabled} onCheckedChange={(v) => set({ lateFeeEnabled: v })} />
            </label>
            {value.lateFeeEnabled && (
              <div className="grid grid-cols-3 gap-2">
                <Field label="Type">
                  <Select value={value.lateFeeType} onValueChange={(v) => set({ lateFeeType: v as LateFeeType })}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(LATE_FEE_TYPE_LABEL) as LateFeeType[]).map((t) => (
                        <SelectItem key={t} value={t}>
                          {LATE_FEE_TYPE_LABEL[t]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label={value.lateFeeType === 'percent' ? 'Percent' : 'Amount (Rs)'}>
                  <NumberInput value={value.lateFeeValue} onChange={(n) => set({ lateFeeValue: n })} min={0} />
                </Field>
                <Field label="Free days">
                  <NumberInput value={value.graceDays} onChange={(n) => set({ graceDays: Math.max(0, Math.floor(n)) })} min={0} step={1} />
                </Field>
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-lg border p-3">
            <p className="text-[15px] font-medium">Guarantor (optional)</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Name">
                <Input value={value.guarantorName} onChange={(e) => set({ guarantorName: e.target.value })} />
              </Field>
              <Field label="CNIC">
                <Input
                  value={value.guarantorCnic}
                  onChange={(e) => set({ guarantorCnic: formatCnic(e.target.value) })}
                  placeholder="35202-1234567-1"
                  inputMode="numeric"
                />
              </Field>
              <Field label="Phone">
                <Input value={value.guarantorPhone} onChange={(e) => set({ guarantorPhone: e.target.value })} inputMode="tel" />
              </Field>
              <Field label="Relation">
                <Input value={value.guarantorRelation} onChange={(e) => set({ guarantorRelation: e.target.value })} placeholder="Brother, employer..." />
              </Field>
              <Field label="Address" className="sm:col-span-2">
                <Input value={value.guarantorAddress} onChange={(e) => set({ guarantorAddress: e.target.value })} />
              </Field>
              <Field label="Post-dated cheque numbers" className="sm:col-span-2" hint="Separate with commas">
                <Input value={value.cheques} onChange={(e) => set({ cheques: e.target.value })} />
              </Field>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
