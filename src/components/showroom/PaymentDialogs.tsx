import { useMemo, useState } from 'react';
import { MessageCircle, Printer } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useShowroom } from '@/contexts/useShowroom';
import { customerPosition, positionText } from '@/lib/showroom/derive';
import { allocateReceipt } from '@/lib/showroom/installments';
import { fmtDate, rs, todayStr } from '@/lib/showroom/format';
import { fillTemplate, openWhatsApp } from '@/lib/showroom/messaging';
import { printReceipt } from '@/lib/showroom/print';
import { cn } from '@/lib/utils';
import type { Payment, PaymentSplit } from '@/types/showroom';
import { Field } from './common';
import { PaymentSplitsEditor, defaultSplit, splitsTotal } from './PaymentSplitsEditor';
import { usePrintCtx } from './printing';
import { useWithWarnings } from './warningConfirmContext';

/**
 * Sends (opens) a WhatsApp message for a receipt and logs it. "Remaining balance" is what is
 * still to pay on the sale or booking the receipt was for (the same figure the sale page shows),
 * or, for a general receipt, everything the customer still has to pay, bookings included.
 */
export function useReceiptWhatsApp() {
  const { derived, settings, logMessage } = useShowroom();
  return (p: Payment) => {
    const c = derived.customerById.get(p.partyId);
    if (!c?.phone) {
      toast.error('This customer has no phone number.');
      return;
    }
    const saleIds = new Set([p.saleId, ...(p.allocations || []).map((a) => a.saleId)].filter((x): x is string => !!x));
    const remaining = saleIds.size === 1 ? derived.saleFin.get([...saleIds][0])?.balance || 0 : customerPosition(derived, c.id).toPay;
    const text = fillTemplate(settings.messaging.receiptTemplate, {
      name: c.name,
      amount: rs(p.amount),
      receipt: p.receiptNo,
      balance: rs(remaining),
      store: settings.storeName,
    });
    openWhatsApp(c.phone, text);
    void logMessage({ channel: 'whatsapp', recipient: c.phone, customerId: c.id, text, status: 'opened', relatedType: 'payment', relatedId: p.id });
  };
}

/**
 * Receive money from a customer: for one sale (installments are paid oldest first) or as a general
 * payment applied to their open sales oldest first. Anything extra becomes customer credit.
 */
export function ReceivePaymentDialog({
  open,
  onOpenChange,
  customerId,
  saleId,
  onDone,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  customerId: string;
  saleId?: string;
  onDone?: (p: Payment) => void;
}) {
  const { data, derived, accounts, receiveCustomerPayment, fresh } = useShowroom();
  const { ctx } = usePrintCtx();
  const withWarnings = useWithWarnings();
  const sendWhatsApp = useReceiptWhatsApp();
  const customer = derived.customerById.get(customerId);
  const sale = saleId ? derived.saleById.get(saleId) : undefined;
  const fin = saleId ? derived.saleFin.get(saleId) : undefined;
  const pos = customerPosition(derived, customerId);
  // A general receipt pays delivered sales first, then open bookings (see allocateReceipt).
  const target = sale ? fin?.balance || 0 : pos.toPay;

  const nextInstallment = useMemo(() => {
    if (!saleId) return undefined;
    return (derived.installmentsBySale.get(saleId) || []).find((i) => (derived.instFin.get(i.id)?.remaining || 0) > 0.5);
  }, [saleId, derived]);

  // Ready-made amounts, one tap each: the next installment, everything late or due today, all of it.
  const quickAmounts = useMemo(() => {
    const out: Array<{ label: string; amount: number }> = [];
    const add = (label: string, amount: number) => {
      const a = Math.round(amount);
      if (a > 0 && !out.some((q) => q.amount === a)) out.push({ label, amount: a });
    };
    if (saleId) {
      const insts = derived.installmentsBySale.get(saleId) || [];
      if (nextInstallment) add('Next installment', derived.instFin.get(nextInstallment.id)?.remaining || 0);
      const dueNow = insts.reduce((t, i) => {
        const f = derived.instFin.get(i.id);
        return f && (f.state === 'overdue' || f.state === 'due_today') ? t + f.remaining : t;
      }, 0);
      add('All late + due today', dueNow);
    }
    add(saleId ? 'Full balance' : 'Everything owed', target);
    return out;
  }, [saleId, derived, nextInstallment, target]);
  const setAmount = (n: number) => setSplits((s) => (s.length ? [{ ...s[0], amount: n }] : [defaultSplit(accounts, n)]));

  const [splits, setSplits] = useState<PaymentSplit[]>([]);
  const [note, setNote] = useState('');
  const [date, setDate] = useState(todayStr());
  const [print, setPrint] = useState(true);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<Payment | null>(null);
  const [moreDetails, setMoreDetails] = useState(false);

  const [lastOpen, setLastOpen] = useState(false);
  if (open !== lastOpen) {
    setLastOpen(open);
    if (open) {
      // Starts at 0: staff type what the customer pays, or tap one of the amounts above.
      setSplits([defaultSplit(accounts, 0)]);
      setNote('');
      setDate(todayStr());
      setDone(null);
      setMoreDetails(false);
    }
  }

  const amount = splitsTotal(splits);
  const preview = useMemo(
    () => (amount > 0 ? allocateReceipt({ amount, customerId, saleId, derived }) : { allocations: [], unallocated: 0 }),
    [amount, customerId, saleId, data, derived]
  );

  const submit = async () => {
    setBusy(true);
    try {
      const p = await withWarnings((confirmed) => receiveCustomerPayment({ customerId, saleId, splits, note, date, confirmed }));
      if (!p) return;
      toast.success(`Receipt ${p.receiptNo} saved: ${rs(p.amount)}`);
      if (print) printReceipt({ ...ctx, ...fresh() }, p);
      setDone(p);
      onDone?.(p);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="text-xl">{done ? `Payment saved: receipt ${done.receiptNo}` : 'Collect payment'}</DialogTitle>
          <DialogDescription className="text-[15px]">
            {customer?.name}
            {sale ? ` · ${sale.status === 'booked' ? 'booking' : 'sale'} ${sale.number}` : ''} · {positionText(pos)}
          </DialogDescription>
        </DialogHeader>

        {done ? (
          <div className="space-y-3 py-2 text-center">
            <p className="text-3xl font-bold tabular-nums text-success">{rs(done.amount)}</p>
            <p className="text-[15px] text-muted-foreground">
              {sale ? `Still to pay on ${sale.number}: ${rs(derived.saleFin.get(sale.id)?.balance || 0)} · ` : ''}
              {positionText(customerPosition(derived, customerId))}
            </p>
            <div className="flex justify-center gap-2">
              <Button variant="outline" onClick={() => printReceipt({ ...ctx, ...fresh() }, done)}>
                <Printer className="h-4 w-4" /> Print receipt
              </Button>
              <Button variant="outline" onClick={() => sendWhatsApp(done)}>
                <MessageCircle className="h-4 w-4" /> Send on WhatsApp
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {sale && (
              <div className="grid grid-cols-3 gap-2 rounded-lg border bg-muted/40 p-3">
                <div>
                  <div className="text-sm text-muted-foreground">Sale total</div>
                  <div className="text-base font-semibold tabular-nums">{rs((fin?.total || 0) + (fin?.lateFees || 0))}</div>
                </div>
                <div>
                  <div className="text-sm text-muted-foreground">Paid so far</div>
                  <div className="text-base font-semibold tabular-nums">{rs(fin?.paid || 0)}</div>
                </div>
                <div>
                  <div className="text-sm text-muted-foreground">Still to pay</div>
                  <div className="text-base font-semibold tabular-nums text-destructive">{rs(fin?.balance || 0)}</div>
                </div>
                {nextInstallment && (
                  <div className="col-span-3 text-sm text-muted-foreground">
                    Next: installment {nextInstallment.seq} of {rs(derived.instFin.get(nextInstallment.id)?.remaining || 0)}, due {fmtDate(nextInstallment.dueDate)}
                  </div>
                )}
              </div>
            )}
            {quickAmounts.length > 0 && (
              <div className="space-y-2">
                <p className="text-[15px] font-semibold">How much is the customer paying?</p>
                <div className="flex flex-wrap gap-2">
                  {quickAmounts.map((q) => (
                    <button
                      key={q.label}
                      type="button"
                      onClick={() => setAmount(q.amount)}
                      className={cn(
                        'rounded-lg border px-3 py-2 text-left transition-colors',
                        splits.length === 1 && splitsTotal(splits) === q.amount ? 'border-primary bg-primary/10' : 'bg-card hover:bg-muted'
                      )}
                    >
                      <span className="block text-[13px] text-muted-foreground">{q.label}</span>
                      <span className="block text-[15px] font-bold tabular-nums">{rs(q.amount)}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="space-y-2">
              <p className="text-[15px] font-semibold">Money received</p>
              {/* With installments, paying less than the full balance is normal: no "short" warning then. */}
              <PaymentSplitsEditor value={splits} onChange={setSplits} target={quickAmounts.length > 0 ? undefined : target} />
            </div>
            {amount > 0 && (
              <div className="rounded-lg border p-3 text-sm">
                <p className="mb-1 text-sm font-medium text-muted-foreground">This money pays for</p>
                {preview.allocations.length === 0 && <p className="text-muted-foreground">Customer account (no open sale)</p>}
                {preview.allocations.map((a, i) => {
                  const s = derived.saleById.get(a.saleId);
                  const inst = a.installmentId ? derived.installmentById.get(a.installmentId) : undefined;
                  return (
                    <div key={i} className="flex justify-between">
                      <span>
                        {s?.number}
                        {inst ? ` · installment ${inst.seq} (${fmtDate(inst.dueDate)})` : ' · balance'}
                      </span>
                      <span className="tabular-nums">{rs(a.amount)}</span>
                    </div>
                  );
                })}
                {preview.unallocated > 0.5 && (
                  <div className="flex justify-between text-success">
                    <span>{pos.owes > 0 && !sale ? 'Old balance / other dues' : 'Kept as customer credit'}</span>
                    <span className="tabular-nums">{rs(preview.unallocated)}</span>
                  </div>
                )}
              </div>
            )}
            {moreDetails ? (
              <div className="grid gap-3 sm:grid-cols-[180px_1fr]">
                <Field label="Date">
                  <Input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
                </Field>
                <Field label="Note">
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
                </Field>
              </div>
            ) : (
              <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => setMoreDetails(true)}>
                Date: {date === todayStr() ? 'Today' : fmtDate(date)} · change date or add a note
              </button>
            )}
            <label className="flex items-center gap-2 text-[15px]">
              <Checkbox checked={print} onCheckedChange={(v) => setPrint(!!v)} /> Print the receipt after saving
            </label>
          </div>
        )}

        <DialogFooter>
          {done ? (
            <Button onClick={() => onOpenChange(false)}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button size="lg" onClick={() => void submit()} disabled={busy || amount <= 0}>
                Save payment {amount > 0 ? rs(amount) : ''}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Reverse a receipt: a new reversal entry undoes it; the original stays on record. */
export function ReversePaymentDialog({ payment, onOpenChange }: { payment: Payment | null; onOpenChange: (o: boolean) => void }) {
  const { reversePayment, derived } = useShowroom();
  const withWarnings = useWithWarnings();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const party = payment ? (payment.partyType === 'customer' ? derived.customerById.get(payment.partyId) : derived.supplierById.get(payment.partyId)) : undefined;

  const submit = async () => {
    if (!payment) return;
    setBusy(true);
    try {
      const rev = await withWarnings((confirmed) => reversePayment(payment.id, reason, { confirmed }));
      if (!rev) return;
      toast.success(`${payment.receiptNo} reversed by ${rev.receiptNo}`);
      setReason('');
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={!!payment} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Reverse {payment?.receiptNo}</DialogTitle>
          <DialogDescription>
            A reversal entry cancels this receipt. Then enter the correct one.
          </DialogDescription>
        </DialogHeader>
        {payment && (
          <div className="rounded-lg border bg-muted/40 p-3 text-sm">
            <div className="flex justify-between">
              <span>{party?.name}</span>
              <b className="tabular-nums">{rs(payment.amount)}</b>
            </div>
            <div className="text-xs text-muted-foreground">
              {fmtDate(payment.date)} · {payment.userName}
            </div>
          </div>
        )}
        <div className="space-y-1.5">
          <Label>Reason</Label>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Wrong amount typed" rows={2} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy || !reason.trim()}>
            Reverse receipt
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
