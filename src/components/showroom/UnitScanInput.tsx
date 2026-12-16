import { memo, useMemo, useRef, useState } from 'react';
import { ScanLine } from 'lucide-react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { useShowroom } from '@/contexts/useShowroom';
import { UNIT_STATUS_LABEL, unitStatusOf } from '@/lib/showroom/derive';
import { normSerial, rs } from '@/lib/showroom/format';
import { cn } from '@/lib/utils';
import type { ScooterUnit, UnitStatus } from '@/types/showroom';
import { UnitStatusBadge } from './common';

const NO_IDS: string[] = [];

/**
 * Scan (QR sticker or barcode scanner types the chassis number + Enter) or type a chassis/motor
 * number. Typing a whole number picks the scooter at once (Enter also works); typing part of one
 * shows matching scooters to click.
 * With `browse`, clicking the empty box lists every scooter that can be picked, so staff can
 * choose from the list without typing anything.
 */
export const UnitScanInput = memo(function UnitScanInput({
  onSelect,
  statuses = ['in_stock'],
  modelId,
  placeholder = 'Scan QR or type chassis / motor number',
  autoFocus,
  className,
  excludeIds = NO_IDS,
  browse,
}: {
  onSelect: (u: ScooterUnit) => void;
  statuses?: UnitStatus[];
  modelId?: string;
  placeholder?: string;
  autoFocus?: boolean;
  className?: string;
  excludeIds?: string[];
  browse?: boolean;
}) {
  const { data, derived } = useShowroom();
  const [q, setQ] = useState('');
  const [focused, setFocused] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // A set, so leaving out thousands of scooters (another supplier's) does not slow the search down.
  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);
  const allowed = (u: ScooterUnit) => statuses.includes(u.status) && (!modelId || u.modelId === modelId) && !excluded.has(u.id);

  const matches = useMemo(() => {
    const t = normSerial(q);
    if (t.length < 2) {
      // The pick list is made only while the box is open.
      if (!browse || t.length || !focused) return [];
      const label = (u: ScooterUnit) => {
        const m = derived.modelById.get(u.modelId);
        return m ? `${m.brand} ${m.name}` : '';
      };
      return data.units
        .filter((u) => !u.isDeleted && allowed(u))
        .sort((a, b) => label(a).localeCompare(label(b)) || a.color.localeCompare(b.color) || a.chassisNo.localeCompare(b.chassisNo))
        .slice(0, 80);
    }
    return data.units
      .filter((u) => !u.isDeleted && allowed(u))
      .filter((u) => {
        const m = derived.modelById.get(u.modelId);
        return (
          u.chassisNo.includes(t) ||
          u.motorNo.includes(t) ||
          u.batterySerials.some((b) => b.includes(t)) ||
          (m && `${m.brand} ${m.name}`.toUpperCase().includes(t)) ||
          u.color.toUpperCase().includes(t)
        );
      })
      .slice(0, 12);
    // Not on every save: only when scooters or models change (the model map is updated in place,
    // so `data.models` stands for it).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, focused, data.units, data.models, derived.modelById, statuses.join(','), modelId, excluded, browse]);

  const pick = (u: ScooterUnit) => {
    onSelect(u);
    setQ('');
  };

  /**
   * Typing the whole chassis (or motor) number picks the scooter straight away, so its details fill
   * in without Enter or a click. Only when no other scooter's number starts with what was typed,
   * so a number that is the start of a longer one still waits for the rest.
   */
  const typed = (text: string) => {
    setQ(text);
    const t = normSerial(text);
    if (t.length < 4) return;
    const u = derived.unitByNumber.get(t);
    if (!u || !allowed(u)) return;
    const longer = data.units.some((o) => {
      if (o.id === u.id || o.isDeleted || !allowed(o)) return false;
      const c = o.chassisNo.toUpperCase();
      const m = o.motorNo.toUpperCase();
      return (c.startsWith(t) && c !== t) || (m.startsWith(t) && m !== t);
    });
    if (!longer) pick(u);
  };

  const onEnter = () => {
    const t = normSerial(q);
    if (!t) return;
    const u = derived.unitByNumber.get(t);
    if (u) {
      if (!allowed(u)) {
        toast.error(`Scooter ${u.chassisNo} is ${UNIT_STATUS_LABEL[unitStatusOf(u, derived)].toLowerCase()}.`);
        return;
      }
      pick(u);
      return;
    }
    if (matches.length === 1) pick(matches[0]);
    else if (!matches.length) toast.error(`No scooter with number ${t}.`);
  };

  return (
    <div className={cn('relative', className)}>
      <ScanLine className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={inputRef}
        value={q}
        autoFocus={autoFocus}
        placeholder={placeholder}
        className="pl-9 font-mono uppercase placeholder:font-sans placeholder:normal-case"
        onChange={(e) => typed(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setTimeout(() => setFocused(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            onEnter();
          }
        }}
      />
      {focused && matches.length > 0 && (
        <div className="absolute z-50 mt-1 max-h-96 w-full overflow-auto rounded-lg border bg-popover p-1 shadow-lg">
          {browse && !q.trim() && (
            <p className="px-2 pb-1 pt-1.5 text-[13px] font-medium text-muted-foreground">Click a scooter, or type its chassis / motor number</p>
          )}
          {matches.map((u) => {
            const m = derived.modelById.get(u.modelId);
            return (
              <button
                key={u.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(u)}
                className="flex w-full items-center justify-between gap-3 rounded-md px-2.5 py-2 text-left text-sm hover:bg-accent"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {m ? `${m.brand} ${m.name}` : 'Scooter'} · {u.color}
                    {u.condition === 'used' && <span className="text-warning"> · used</span>}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    Chassis <span className="font-mono">{u.chassisNo}</span> · Motor <span className="font-mono">{u.motorNo}</span>
                  </div>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="text-sm font-semibold tabular-nums">{rs(u.salePrice)}</span>
                  <UnitStatusBadge status={unitStatusOf(u, derived)} />
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
