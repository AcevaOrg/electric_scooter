import { useState } from 'react';
import { Pencil, RotateCcw, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { IconChip, NumberInput } from '@/components/showroom/common';
import { fmtDate } from '@/lib/showroom/format';
import { fromUnitValue, periodText, termEnd, termMonths, toUnitValue, type WarrantyUnit } from '@/lib/showroom/warrantyTerms';
import type { WarrantyTerm } from '@/types/showroom';

/**
 * The scooter's warranty on the sale screen: each part, how long, and until when. It comes from the
 * model; the admin can change it for this one sale. `start` is the sale day, or empty for a booking
 * (the warranty then starts on delivery).
 */
export function WarrantyPanel({
  terms,
  changed,
  start,
  unit,
  canEdit,
  onChange,
  folded,
}: {
  terms: WarrantyTerm[];
  /** True when the admin has changed the terms for this sale. */
  changed: boolean;
  start?: string;
  unit: WarrantyUnit;
  canEdit: boolean;
  /** New terms for this sale, or null to go back to the model's. */
  onChange: (terms: WarrantyTerm[] | null) => void;
  /** Several scooters on one sale: one line each until opened, so the page stays short. */
  folded?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState(false);
  const shown = terms.filter((t) => editing || termMonths(t) > 0);
  const listed = !folded || open || editing;
  const summary = terms
    .filter((t) => termMonths(t) > 0)
    .map((t) => `${t.part} ${periodText(t, unit)}`)
    .join(' · ');

  return (
    <div className="rounded-xl border bg-muted/25 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <IconChip tone="good">
            <ShieldCheck />
          </IconChip>
          <div>
            <p className="text-[15px] font-semibold leading-tight">Warranty</p>
            <p className="text-[13px] text-muted-foreground">{start ? `From ${fmtDate(start)}` : 'Starts on the day the scooter is delivered'}</p>
            {!listed && <p className="text-[13px] text-muted-foreground">{summary || 'No warranty on this model.'}</p>}
          </div>
        </div>
        {((canEdit && terms.length > 0) || (folded && summary)) && (
          <div className="flex gap-1">
            {folded && !editing && summary && (
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setOpen((v) => !v)}>
                {open ? 'Hide' : 'Show'}
              </Button>
            )}
            {changed && (
              <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { onChange(null); setEditing(false); }}>
                <RotateCcw className="h-4 w-4" /> Model&apos;s warranty
              </Button>
            )}
            {canEdit && terms.length > 0 && (
              <Button type="button" variant="ghost" size="sm" className="text-primary hover:bg-primary/10 hover:text-primary" onClick={() => setEditing((v) => !v)}>
                <Pencil className="h-4 w-4" /> {editing ? 'Done' : 'Change'}
              </Button>
            )}
          </div>
        )}
      </div>

      {!listed ? null : shown.length === 0 ? (
        <p className="mt-3 text-[14px] text-muted-foreground">No warranty on this model.</p>
      ) : (
        <ul className="mt-3 divide-y rounded-lg border bg-card">
          {shown.map((t, i) => {
            const end = start ? termEnd(start, t) : '';
            return (
              <li key={`${t.part}-${i}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
                <span className="min-w-0 flex-1 font-medium">{t.part}</span>
                {editing ? (
                  <span className="flex items-center gap-2">
                    <NumberInput
                      value={toUnitValue(t.months, unit)}
                      min={0}
                      className="h-9 w-20"
                      // While editing every term is listed, so the row number is the term's place in the list.
                      onChange={(n) => onChange(terms.map((x, idx) => (idx === i ? { ...x, months: fromUnitValue(n, unit) } : x)))}
                    />
                    <span className="text-[13.5px] text-muted-foreground">
                      {unit === 'years' ? 'years' : 'months'}
                      {t.extraMonths ? ` + ${t.extraMonths} months` : ''}
                    </span>
                  </span>
                ) : (
                  <>
                    <span className="rounded-full bg-success/10 px-2.5 py-0.5 text-[13px] font-semibold text-success">{periodText(t, unit)}</span>
                    <span className="w-full text-right text-[13px] text-muted-foreground sm:w-auto">{end ? `until ${fmtDate(end)}` : ''}</span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {changed && !editing && <p className="mt-2 text-[13px] text-muted-foreground">Changed for this sale only.</p>}
    </div>
  );
}
