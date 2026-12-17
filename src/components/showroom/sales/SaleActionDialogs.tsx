import { useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Field, NumberInput } from '@/components/showroom/common';
import { PaymentSplitsEditor, defaultSplit, splitsTotal } from '@/components/showroom/PaymentSplitsEditor';
import { UnitScanInput } from '@/components/showroom/UnitScanInput';
import { usePrintCtx } from '@/components/showroom/printing';
import { useShowroom } from '@/contexts/useShowroom';
import { useWithWarnings } from '@/components/showroom/warningConfirmContext';
import { PAYMENT_MODE_LABEL } from '@/lib/showroom/derive';
import { round2, rs, todayStr } from '@/lib/showroom/format';
import { printSaleDoc } from '@/lib/showroom/print';
import { cn } from '@/lib/utils';
import type { PaymentSplit, Sale } from '@/types/showroom';
import { PlanEditor } from './PlanEditor';
import { defaultPlanState, downPaymentOf, planPreviewOf, toPlanInput, type PlanState } from './planState';
import { ScooterCard } from './ScooterCard';

type DeliverMode = 'full' | 'partial' | 'installment';

/**
 * Hand over the booked scooters: the booking becomes a sale (full, partial or installments). Each
 * scooter line needs a scooter: the one booked, or one chosen now (a booking by model has none yet).
 */
export function DeliverBookingDialog({ sale, open, onOpenChange }: { sale: Sale; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { derived, settings, accounts, deliverBooking, fresh } = useShowroom();
  const withWarnings = useWithWarnings();
  const { ctx } = usePrintCtx();
  const fin = derived.saleFin.get(sale.id);
  const bookedLines = useMemo(() => sale.lines.filter((l) => l.kind === 'unit'), [sale.lines]);
  const many = bookedLines.length > 1;

  // Line id -> scooter chosen now; 'pick' while its search box is open.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [mode, setMode] = useState<DeliverMode>('full');
  const [plan, setPlan] = useState<PlanState>(() => defaultPlanState(settings));
  const [promisedDate, setPromisedDate] = useState('');
  const [regOn, setRegOn] = useState(false);
  const [regSkip, setRegSkip] = useState<string[]>([]);
  const [regFee, setRegFee] = useState(settings.registrationFee || 0);
  const [plateCharge, setPlateCharge] = useState(settings.plateCharge || 0);
  const [splits, setSplits] = useState<PaymentSplit[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPicked({});
    setMode('full');
    setPlan(defaultPlanState(settings));
    setPromisedDate('');
    setRegOn(false);
    setRegSkip([]);
    setRegFee(settings.registrationFee || 0);
    setPlateCharge(settings.plateCharge || 0);
    setSplits([defaultSplit(accounts, 0)]);
    setTouched(false);
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  /** The scooter each line will hand over (undefined: still to be chosen). */
  const unitFor = (lineId: string) => {
    const l = bookedLines.find((x) => x.id === lineId);
    const p = picked[lineId];
    if (p === 'pick') return undefined;
    return p ? derived.unitById.get(p) : l?.unitId ? derived.unitById.get(l.unitId) : undefined;
  };
  const chosenIds = bookedLines.map((l) => unitFor(l.id)?.id).filter((x): x is string => !!x);
  const allChosen = chosenIds.length === bookedLines.length;
  const regLines = bookedLines.filter((l) => !regSkip.includes(l.id));
  const paid = fin?.paid || 0;
  const regAdd = regOn && !sale.registrationId ? round2(((regFee || 0) + (plateCharge || 0)) * regLines.length) : 0;
  const base = round2(sale.total + regAdd);
  const planPrice = round2(base - paid);
  const preview = mode === 'installment' ? planPreviewOf(plan, planPrice) : null;
  const total = round2(base + (preview?.markupAmount || 0));
  const due = round2(total - paid);
  const target = mode === 'full' ? Math.max(0, due) : mode === 'installment' ? downPaymentOf(plan, planPrice) : undefined;
  const paidNow = splitsTotal(splits);

  useEffect(() => {
    if (touched || !open) return;
    setSplits((s) => [{ ...(s[0] || defaultSplit(accounts, 0)), amount: target ?? 0 }]);
  }, [target, touched, open, accounts]);

  const submit = async () => {
    if (!allChosen) {
      toast.error(many ? 'Choose a scooter for every line (scan the chassis numbers).' : 'Scan the scooter to deliver.');
      return;
    }
    if (regOn && !sale.registrationId && !regLines.length) {
      toast.error('Tick the scooters to register, or turn registration off.');
      return;
    }
    const units: Record<string, string> = {};
    for (const l of bookedLines) units[l.id] = unitFor(l.id)!.id;
    setBusy(true);
    try {
      const r = await withWarnings((confirmed) =>
        deliverBooking(sale.id, {
          units,
          paymentMode: mode,
          plan: mode === 'installment' ? toPlanInput(plan, planPrice) : undefined,
          promisedDate: mode === 'partial' ? promisedDate || undefined : undefined,
          payment: { splits },
          registration: regOn && !sale.registrationId ? { registrationFee: regFee, plateCharge, lineIds: regLines.map((l) => l.id) } : undefined,
          confirmed,
        })
      );
      if (!r) return;
      toast.success(`${sale.number} delivered`, {
        action: {
          label: 'Print invoice',
          onClick: () => {
            const f = fresh();
            printSaleDoc({ ...ctx, ...f }, f.derived.saleById.get(r.sale.id) || r.sale, 'invoice');
          },
        },
      });
      const f = fresh();
      printSaleDoc({ ...ctx, ...f }, f.derived.saleById.get(r.sale.id) || r.sale, 'delivery');
      onOpenChange(false);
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
          <DialogTitle>Deliver booking {sale.number}</DialogTitle>
          <DialogDescription>
            Advance paid {rs(paid)} · Price {rs(sale.total)}. The booking becomes a sale and the delivery note prints.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {bookedLines.map((l, i) => {
            const bookedUnit = l.unitId ? derived.unitById.get(l.unitId) : undefined;
            const unit = unitFor(l.id);
            const modelId = l.modelId || sale.bookingModelId;
            const model = modelId ? derived.modelById.get(modelId) : undefined;
            const color = l.color || (i === 0 ? sale.bookingColor : undefined);
            return (
              <div key={l.id} className="space-y-2">
                <p className="text-sm font-medium">{many ? `Scooter ${i + 1} of ${bookedLines.length}` : 'Scooter'}</p>
                {unit ? (
                  <div className="space-y-2">
                    <ScooterCard unit={unit} showStatus={false} link={false} />
                    <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setPicked((p) => ({ ...p, [l.id]: 'pick' }))}>
                      {bookedUnit && !picked[l.id] ? 'Deliver a different scooter of this model' : 'Choose another scooter'}
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <UnitScanInput
                      statuses={['in_stock']}
                      modelId={modelId}
                      excludeIds={chosenIds}
                      onSelect={(u) => setPicked((p) => ({ ...p, [l.id]: u.id }))}
                      browse
                      placeholder={`Click to choose a ${model ? `${model.brand} ${model.name}` : 'scooter'} in stock, or scan it`}
                    />
                    {color && <p className="text-xs text-muted-foreground">Booked colour: {color}</p>}
                    {bookedUnit && (
                      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setPicked((p) => ({ ...p, [l.id]: '' }))}>
                        Keep the booked scooter ({bookedUnit.chassisNo})
                      </Button>
                    )}
                  </div>
                )}
              </div>
            );
          })}

          <div className="grid grid-cols-3 gap-1 rounded-lg bg-muted p-1">
            {(['full', 'partial', 'installment'] as DeliverMode[]).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => {
                  setMode(m);
                  setTouched(false);
                }}
                className={cn('rounded-md px-2 py-1.5 text-sm font-medium', mode === m ? 'bg-background shadow' : 'text-muted-foreground')}
              >
                {PAYMENT_MODE_LABEL[m].replace(' plan', '')}
              </button>
            ))}
          </div>

          {!sale.registrationId && (
            <div className="space-y-2 rounded-lg border p-3">
              <label className="flex items-center justify-between text-sm font-medium">
                Add registration and number plate
                <Switch checked={regOn} onCheckedChange={setRegOn} />
              </label>
              {regOn && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label={many ? 'Registration fee (each)' : 'Registration fee'}>
                    <NumberInput value={regFee} onChange={setRegFee} min={0} />
                  </Field>
                  <Field label={many ? 'Number plate (each)' : 'Number plate'}>
                    <NumberInput value={plateCharge} onChange={setPlateCharge} min={0} />
                  </Field>
                </div>
              )}
              {regOn && many && (
                <div className="space-y-1.5">
                  {bookedLines.map((l) => {
                    const u = unitFor(l.id);
                    return (
                      <label key={l.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={!regSkip.includes(l.id)}
                          onCheckedChange={(v) => setRegSkip((s) => (v ? s.filter((x) => x !== l.id) : [...s, l.id]))}
                        />
                        {l.description}
                        {u && <span className="font-mono text-xs text-muted-foreground">{u.chassisNo}</span>}
                      </label>
                    );
                  })}
                  <p className="text-xs text-muted-foreground">
                    {regLines.length} × {rs(round2((regFee || 0) + (plateCharge || 0)))} = {rs(regAdd)}
                  </p>
                </div>
              )}
            </div>
          )}

          <div className="space-y-1 rounded-lg border p-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Price</span>
              <span className="tabular-nums">{rs(base)}</span>
            </div>
            {preview && preview.markupAmount > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">Markup</span>
                <span className="tabular-nums">{rs(preview.markupAmount)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Already paid (advance, trade-in, credit)</span>
              <span className="tabular-nums">- {rs(paid)}</span>
            </div>
            <div className="flex justify-between font-semibold">
              <span>Due</span>
              <span className="tabular-nums">{rs(Math.max(0, due))}</span>
            </div>
          </div>

          {mode === 'installment' && <PlanEditor value={plan} onChange={setPlan} price={planPrice} />}
          {mode === 'partial' && (
            <Field label="Promised date for the rest">
              <Input type="date" value={promisedDate} min={todayStr()} onChange={(e) => setPromisedDate(e.target.value)} />
            </Field>
          )}

          <div className="space-y-2">
            <p className="text-sm font-medium">{mode === 'installment' ? 'Down payment received' : 'Payment received on delivery'}</p>
            <PaymentSplitsEditor
              value={splits}
              onChange={(v) => {
                setSplits(v);
                setTouched(true);
              }}
              target={target}
              compact
            />
            {mode === 'partial' && <p className="text-xs text-muted-foreground">Balance after delivery: {rs(Math.max(0, due - paidNow))}</p>}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={busy || !allChosen}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {many ? `Deliver ${bookedLines.length} scooters` : 'Deliver scooter'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Cancel a booking: the scooter goes back in stock; the advance is refunded, kept, or left as credit. */
export function CancelBookingDialog({ sale, open, onOpenChange }: { sale: Sale; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { derived, accounts, cancelBooking } = useShowroom();
  const withWarnings = useWithWarnings();
  const paid = derived.saleFin.get(sale.id)?.paid || 0;
  const [forfeit, setForfeit] = useState(0);
  const [reason, setReason] = useState('');
  const [splits, setSplits] = useState<PaymentSplit[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForfeit(0);
    setReason('');
    setSplits([defaultSplit(accounts, paid)]);
    setTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const maxRefund = Math.max(0, round2(paid - forfeit));
  useEffect(() => {
    if (touched || !open) return;
    setSplits((s) => [{ ...(s[0] || defaultSplit(accounts, 0)), amount: maxRefund }]);
  }, [maxRefund, touched, open, accounts]);
  const refund = splitsTotal(splits);

  const submit = async () => {
    setBusy(true);
    try {
      const done = await withWarnings(async (confirmed) => {
        await cancelBooking(sale.id, { forfeit, reason, refund: { splits }, confirmed });
        return true;
      });
      if (!done) return;
      toast.success(`Booking ${sale.number} cancelled`);
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Cancel booking {sale.number}</DialogTitle>
          <DialogDescription>
            {sale.lines.filter((l) => l.kind === 'unit').length > 1 ? 'The booked scooters go back in stock.' : 'The booked scooter goes back in stock.'} Advance received: {rs(paid)}. Refund it now, keep part of it, or leave it as customer credit.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Amount the showroom keeps">
            <NumberInput value={forfeit || ''} onChange={(n) => setForfeit(Math.max(0, Math.min(paid, n)))} min={0} placeholder="0" />
          </Field>
          <div className="space-y-2">
            <p className="text-sm font-medium">Refund now (up to {rs(maxRefund)})</p>
            <PaymentSplitsEditor
              moneyOut
              value={splits}
              onChange={(v) => {
                setSplits(v);
                setTouched(true);
              }}
              target={maxRefund}
              compact
            />
            {refund < maxRefund && <p className="text-xs text-muted-foreground">{rs(round2(maxRefund - refund))} stays as customer credit.</p>}
          </div>
          <Field label="Reason">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Keep booking
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy}>
            Cancel booking
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Sale return: scooter back in stock; paid money refunded or kept as credit, minus a deduction. */
export function ReturnSaleDialog({ sale, open, onOpenChange }: { sale: Sale; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { derived, accounts, returnSale } = useShowroom();
  const withWarnings = useWithWarnings();
  const fin = derived.saleFin.get(sale.id);
  const paid = fin?.paid || 0;
  const [deduction, setDeduction] = useState(0);
  const [reason, setReason] = useState('');
  const [splits, setSplits] = useState<PaymentSplit[]>([]);
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);

  // Same rule as the returnSale action: what the customer has left after the return.
  const balanceAfter = round2(
    (derived.customerBalance.get(sale.customerId) || 0) - sale.total - (fin?.lateFees || 0) + deduction + (derived.bookingAdvance.get(sale.customerId) || 0)
  );
  const maxRefund = balanceAfter < 0 ? round2(-balanceAfter) : 0;

  useEffect(() => {
    if (!open) return;
    setDeduction(0);
    setReason('');
    setSplits([defaultSplit(accounts, 0)]);
    setTouched(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (touched || !open) return;
    setSplits((s) => [{ ...(s[0] || defaultSplit(accounts, 0)), amount: maxRefund }]);
  }, [maxRefund, touched, open, accounts]);
  const refund = splitsTotal(splits);

  const submit = async () => {
    setBusy(true);
    try {
      const done = await withWarnings(async (confirmed) => {
        await returnSale(sale.id, { deduction, reason, refund: { splits }, confirmed });
        return true;
      });
      if (!done) return;
      toast.success(`Sale ${sale.number} returned`);
      onOpenChange(false);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Return sale {sale.number}</DialogTitle>
          <DialogDescription>
            {sale.lines.filter((l) => l.kind === 'unit').length > 1 ? 'All the scooters' : 'The scooter'} and parts go back in stock and the sale is closed. The customer has paid {rs(paid)} on this sale (including any trade-in and credit). It is
            refunded now or kept as customer credit, minus any deduction.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Field label="Deduction kept by the showroom">
            <NumberInput value={deduction || ''} onChange={(n) => setDeduction(Math.max(0, Math.min(paid, n)))} min={0} placeholder="0" />
          </Field>
          <div className="space-y-2">
            <p className="text-sm font-medium">Refund now (up to {rs(maxRefund)})</p>
            <PaymentSplitsEditor
              moneyOut
              value={splits}
              onChange={(v) => {
                setSplits(v);
                setTouched(true);
              }}
              target={maxRefund}
              compact
            />
            {refund < maxRefund && <p className="text-xs text-muted-foreground">{rs(round2(maxRefund - refund))} stays as customer credit.</p>}
            {maxRefund <= 0 && <p className="text-xs text-muted-foreground">Nothing to refund: the customer's other dues use up what was paid.</p>}
          </div>
          <Field label="Reason">
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={2} />
          </Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={() => void submit()} disabled={busy}>
            Return sale
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
