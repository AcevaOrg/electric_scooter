import { memo, useMemo, useState } from 'react';
import { Barcode } from 'lucide-react';
import { toast } from 'sonner';
import { Input } from '@/components/ui/input';
import { useShowroom } from '@/contexts/useShowroom';
import { rs } from '@/lib/showroom/format';
import { cn } from '@/lib/utils';
import type { Part } from '@/types/showroom';

const MAX_MATCHES = 12;

/** Scan a part's barcode / type its SKU and press Enter, or search by name and click. */
export const PartSearch = memo(function PartSearch({
  onPick,
  placeholder = 'Scan barcode, SKU or search part name',
  className,
}: {
  onPick: (p: Part) => void;
  placeholder?: string;
  className?: string;
}) {
  const { data, derived } = useShowroom();
  const [q, setQ] = useState('');
  const [focused, setFocused] = useState(false);
  // Worked out once per change to the parts list, not on every key press or scan.
  const { parts, searchText, byCode } = useMemo(() => {
    const parts = data.parts.filter((p) => !p.isDeleted && p.isActive !== false);
    const searchText = parts.map((p) => `${p.name}\n${p.sku}\n${p.barcode || ''}\n${p.category}`.toLowerCase());
    // Barcode or SKU -> part; the first part with that code wins, as before.
    const byCode = new Map<string, Part>();
    for (const p of parts) {
      for (const code of [p.barcode, p.sku]) {
        const key = code?.trim().toLowerCase();
        if (key && !byCode.has(key)) byCode.set(key, p);
      }
    }
    return { parts, searchText, byCode };
  }, [data.parts]);

  const matches = useMemo(() => {
    const t = q.trim().toLowerCase();
    if (!t) return [];
    const found: Part[] = [];
    for (let i = 0; i < parts.length && found.length < MAX_MATCHES; i++) if (searchText[i].includes(t)) found.push(parts[i]);
    return found;
  }, [q, parts, searchText]);

  const pick = (p: Part) => {
    onPick(p);
    setQ('');
  };

  const onEnter = () => {
    const t = q.trim().toLowerCase();
    if (!t) return;
    const exact = byCode.get(t);
    if (exact) return pick(exact);
    if (matches.length === 1) return pick(matches[0]);
    if (!matches.length) toast.error(`No part found for "${q.trim()}".`);
  };

  return (
    <div className={cn('relative', className)}>
      <Barcode className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        value={q}
        placeholder={placeholder}
        className="pl-9"
        onChange={(e) => setQ(e.target.value)}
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
        <div className="absolute z-50 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover p-1 shadow-lg">
          {matches.map((p) => {
            const qty = derived.partQty.get(p.id) || 0;
            return (
              <button
                key={p.id}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(p)}
                className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-left text-sm hover:bg-accent"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">{p.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {p.sku}
                    {p.barcode ? ` · ${p.barcode}` : ''} · {p.category}
                  </div>
                </div>
                <div className="shrink-0 text-right text-xs">
                  <div className="tabular-nums">{rs(p.salePrice)}</div>
                  <div className={cn('tabular-nums', qty <= 0 ? 'text-destructive' : qty <= p.minQty ? 'text-warning' : 'text-muted-foreground')}>{qty} in stock</div>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
});
