import { Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useShowroom } from '@/contexts/useShowroom';
import { PAYMENT_METHOD_LABEL } from '@/lib/showroom/derive';
import { round2, rs } from '@/lib/showroom/format';
import { outByAccount } from '@/lib/showroom/validation';
import { cn } from '@/lib/utils';
import type { Account, PaymentMethod, PaymentSplit } from '@/types/showroom';
import { NumberInput } from './common';

const METHODS: PaymentMethod[] = ['cash', 'bank', 'jazzcash', 'easypaisa', 'cheque'];
const SHORT_LABEL: Record<PaymentMethod, string> = { cash: 'Cash', bank: 'Bank', jazzcash: 'JazzCash', easypaisa: 'Easypaisa', cheque: 'Cheque' };

/** Accounts that fit a payment method: cash -> cash accounts, bank/cheque -> banks, wallets by name. */
export function accountsFor(method: PaymentMethod, accounts: Account[]): Account[] {
  if (method === 'cash') return accounts.filter((a) => a.type === 'cash');
  if (method === 'bank' || method === 'cheque') return accounts.filter((a) => a.type === 'bank');
  const wallets = accounts.filter((a) => a.type === 'wallet');
  const named = wallets.filter((a) => a.name.toLowerCase().replace(/\s/g, '').includes(method));
  return named.length ? [...named, ...wallets.filter((a) => !named.includes(a))] : wallets;
}

export function defaultSplit(accounts: Account[], amount = 0, method: PaymentMethod = 'cash'): PaymentSplit {
  const acc = accountsFor(method, accounts)[0] || accounts[0];
  return { method, accountId: acc?.id || '', amount };
}

export const splitsTotal = (splits: PaymentSplit[]) => round2(splits.reduce((t, s) => t + (Number(s.amount) || 0), 0));

/**
 * How the money was paid. One tap picks the method (cash, bank transfer, JazzCash, Easypaisa,
 * cheque) and the matching account is chosen by itself; the account list only shows when there is
 * a real choice. A second method can be added for a payment split between two (e.g. cash + bank).
 * `target` shows what is expected and offers to fill it in. `moneyOut` (money paid out) warns while
 * typing when an account does not have that much.
 */
export function PaymentSplitsEditor({
  value,
  onChange,
  target,
  disabled,
  compact,
  moneyOut,
}: {
  value: PaymentSplit[];
  onChange: (v: PaymentSplit[]) => void;
  target?: number;
  disabled?: boolean;
  compact?: boolean;
  moneyOut?: boolean;
}) {
  const { accounts, derived } = useShowroom();
  const short = moneyOut
    ? [...outByAccount(value)]
        .map(([id, amount]) => {
          const now = derived.accountBalance.get(id) || 0;
          return { id, name: derived.accountById.get(id)?.name || 'Account', now, after: round2(now - amount) };
        })
        .filter((x) => x.after < -0.5)
    : [];
  const total = splitsTotal(value);
  const diff = target === undefined ? 0 : round2(target - total);
  const multi = value.length > 1;

  const update = (i: number, patch: Partial<PaymentSplit>) => {
    const next = value.map((s, idx) => (idx === i ? { ...s, ...patch } : s));
    if (patch.method) {
      const fits = accountsFor(patch.method, accounts);
      if (!fits.some((a) => a.id === next[i].accountId)) next[i].accountId = fits[0]?.id || '';
    }
    onChange(next);
  };

  return (
    <div className="space-y-3">
      {value.map((s, i) => {
        const options = accountsFor(s.method, accounts);
        return (
          <div key={i} className={cn('space-y-2', multi && 'rounded-lg border bg-muted/30 p-2.5')}>
            {/* Paid by: one tap */}
            <div className={cn('grid grid-cols-3 gap-1.5', !compact && 'sm:grid-cols-5')} role="radiogroup" aria-label="Paid by">
              {METHODS.map((m) => (
                <button
                  key={m}
                  type="button"
                  role="radio"
                  aria-checked={s.method === m}
                  disabled={disabled}
                  onClick={() => update(i, { method: m })}
                  className={cn(
                    'min-w-0 truncate rounded-lg border px-1 font-medium transition-colors disabled:opacity-50',
                    compact ? 'h-10 text-[13.5px]' : 'h-10 text-[15px]',
                    s.method === m ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-input bg-card hover:bg-muted'
                  )}
                >
                  {SHORT_LABEL[m]}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative min-w-0 flex-1">
                <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[15px] font-semibold text-muted-foreground">Rs</span>
                <NumberInput
                  value={s.amount || ''}
                  onChange={(n) => update(i, { amount: n })}
                  placeholder="0"
                  min={0}
                  disabled={disabled}
                  className="h-12 pl-10 text-lg font-bold md:text-lg"
                />
              </div>
              {multi && (
                <Button type="button" variant="ghost" size="icon" className="shrink-0" disabled={disabled} onClick={() => onChange(value.filter((_, idx) => idx !== i))} title="Remove">
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </div>
            {options.length > 1 && (
              <Select value={s.accountId} onValueChange={(v) => update(i, { accountId: v })} disabled={disabled}>
                <SelectTrigger aria-label="Account">
                  <SelectValue placeholder="Into which account?" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            {options.length === 0 && (
              <p className="text-sm text-destructive">There is no {PAYMENT_METHOD_LABEL[s.method]} account yet. Add one in Settings &gt; Accounts.</p>
            )}
            {s.method !== 'cash' && (
              <Input
                value={s.reference || ''}
                onChange={(e) => update(i, { reference: e.target.value })}
                placeholder={s.method === 'cheque' ? 'Cheque number' : 'Transaction ID (optional)'}
                disabled={disabled}
              />
            )}
          </div>
        );
      })}

      {short.map((x) => (
        <p key={x.id} className="rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive">
          {x.name} has {rs(x.now)}. This leaves {rs(x.after)}, below zero.
        </p>
      ))}

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <Button
          type="button"
          variant="link"
          size="sm"
          className="h-auto px-0 text-[14px]"
          disabled={disabled}
          onClick={() => onChange([...value, defaultSplit(accounts, diff > 0 ? diff : 0, value.some((v) => v.method === 'cash') ? 'bank' : 'cash')])}
        >
          <Plus className="h-3.5 w-3.5" /> Paid by two methods
        </Button>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {multi && (
            <span>
              Total: <b className="tabular-nums">{rs(total)}</b>
            </span>
          )}
          {/* Nothing typed yet: show the full amount and offer to fill it in, without a "less than" warning. */}
          {target !== undefined && target > 0.009 && total < 0.009 ? (
            <>
              <span className="text-muted-foreground">
                Full amount <b className="tabular-nums text-foreground">{rs(target)}</b>
              </span>
              {value.length > 0 && (
                <Button type="button" variant="outline" size="sm" className="h-8" disabled={disabled} onClick={() => update(0, { amount: round2(target) })}>
                  Fill {rs(target)}
                </Button>
              )}
            </>
          ) : target !== undefined && Math.abs(diff) > 0.009 && (
            <>
              <span className={cn('font-medium tabular-nums', diff > 0 ? 'text-warning' : 'text-destructive')}>
                {diff > 0 ? `${rs(diff)} less than ${rs(target)}` : `${rs(-diff)} more than ${rs(target)}`}
              </span>
              {value.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-8"
                  disabled={disabled}
                  onClick={() => {
                    const last = value.length - 1;
                    update(last, { amount: round2((Number(value[last].amount) || 0) + diff) });
                  }}
                >
                  Make it {rs(target)}
                </Button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
