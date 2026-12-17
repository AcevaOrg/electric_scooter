import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowRightLeft,
  Banknote,
  Bike,
  CalendarClock,
  CalendarDays,
  Check,
  FileText,
  Gift,
  HandCoins,
  Loader2,
  MessageCircle,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Save,
  ShoppingCart,
  StickyNote,
  Trash2,
  UserRound,
  Wrench,
  X,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Field, NumberInput, Page, PageHeader } from '@/components/showroom/common';
import { CustomerPicker } from '@/components/showroom/CustomerPicker';
import { UnitScanInput } from '@/components/showroom/UnitScanInput';
import { PaymentSplitsEditor, defaultSplit, splitsTotal } from '@/components/showroom/PaymentSplitsEditor';
import { AttachmentsPanel } from '@/components/showroom/AttachmentsPanel';
import { useReceiptWhatsApp } from '@/components/showroom/PaymentDialogs';
import { usePrintCtx } from '@/components/showroom/printing';
import { PlanEditor } from '@/components/showroom/sales/PlanEditor';
import { defaultPlanState, downPaymentOf, planPreviewOf, toPlanInput, type PlanState } from '@/components/showroom/sales/planState';
import { PartSearch } from '@/components/showroom/sales/PartSearch';
import { clearSaleDraft, readSaleDraft, writeSaleDraft } from '@/components/showroom/sales/saleDraft';
import { ScooterCard } from '@/components/showroom/sales/ScooterCard';
import { WarrantyPanel } from '@/components/showroom/sales/WarrantyPanel';
import { warrantyUnitOf } from '@/lib/showroom/warrantyTerms';
import { modelSpecs } from '@/components/showroom/sales/scooterSpecs';
import { useShowroom } from '@/contexts/useShowroom';
import { useWithWarnings } from '@/components/showroom/warningConfirmContext';
import { useAuth } from '@/contexts/useAuth';
import { WALK_IN_CUSTOMER_ID } from '@/data/defaults';
import type { NewSaleInput, SaleResult } from '@/data/actions';
import { customerCredit, customerOwes } from '@/lib/showroom/derive';
import { fmtDate, newId, round2, rs, todayStr } from '@/lib/showroom/format';
import { printReceipt, printSaleDoc, type SaleDoc } from '@/lib/showroom/print';
import { cn } from '@/lib/utils';
import type { Part, PaymentMode, PaymentSplit, ScooterUnit, WarrantyTerm } from '@/types/showroom';

interface PartLine {
  key: string;
  partId: string;
  qty: number;
  price: number;
  discount: number;
}
interface FreeLine {
  key: string;
  partId: string;
  qty: number;
}
interface ChargeLine {
  key: string;
  description: string;
  amount: number;
}
/** One scooter on the sale being entered: a scooter in stock, or (bookings only) a model not in stock yet. */
interface ScooterRow {
  key: string;
  unitId?: string;
  modelId?: string;
  color?: string;
  price: number;
  /** Changed by the admin for this sale; null = the model's terms. */
  warranty: WarrantyTerm[] | null;
  /** Gets a registration and number plate when registration is added to the sale. */
  register: boolean;
}
interface TradeInState {
  modelId: string;
  motorNo: string;
  chassisNo: string;
  color: string;
  year: number;
  conditionNotes: string;
  agreedValue: number;
  resalePrice: number;
}

const emptyTradeIn = (): TradeInState => ({
  modelId: '',
  motorNo: '',
  chassisNo: '',
  color: '',
  year: new Date().getFullYear() - 1,
  conditionNotes: '',
  agreedValue: 0,
  resalePrice: 0,
});

const MODES: PaymentMode[] = ['full', 'partial', 'installment', 'booking'];

/** The four ways a customer can pay, in plain words. */
const MODE_INFO: Record<PaymentMode, { title: string; text: string; icon: LucideIcon }> = {
  full: { title: 'Full payment', text: 'Pays the whole price now', icon: Banknote },
  partial: { title: 'Part payment', text: 'Some now, the rest later', icon: HandCoins },
  installment: { title: 'Installments', text: 'Down payment + monthly', icon: CalendarClock },
  booking: { title: 'Booking', text: 'Advance to reserve', icon: CalendarDays },
};

/** Optional parts of a sale, folded away until the user asks for them. */
type ExtraKey = 'parts' | 'free' | 'charges' | 'notes';

export default function NewSale() {
  const { data, derived, settings, accounts, buildSaleLines, saleTotals, createSale, fresh } = useShowroom();
  const withWarnings = useWithWarnings();
  const { can, user } = useAuth();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { ctx } = usePrintCtx();
  const sendWhatsApp = useReceiptWhatsApp();

  // A sale left unsaved (reload, crash, restart) comes back, unless this page was opened for a
  // particular customer or scooter.
  const [draft] = useState(() => (params.get('customer') || params.get('unit') || params.get('mode') ? undefined : readSaleDraft(user?.id)));
  const fromDraft = <T,>(key: string, fallback: T | (() => T)): T =>
    draft && key in draft ? (draft[key] as T) : typeof fallback === 'function' ? (fallback as () => T)() : fallback;

  const [customerId, setCustomerId] = useState(() => fromDraft('customerId', params.get('customer') || ''));
  const [mode, setMode] = useState<PaymentMode>(() => fromDraft<PaymentMode>('mode', params.get('mode') === 'booking' ? 'booking' : 'full'));
  const [saleDate, setSaleDate] = useState(() => fromDraft('saleDate', todayStr()));
  // The scooters on this bill: a customer can buy (or book) several at once.
  const [scooters, setScooters] = useState<ScooterRow[]>(() => {
    if (draft && Array.isArray(draft.scooters)) return draft.scooters as ScooterRow[];
    // A draft kept before several scooters were possible held one scooter (or one booked model).
    const one = { key: newId(), price: Number(draft?.unitPrice) || 0, warranty: null, register: true };
    if (draft?.unitId) return [{ ...one, unitId: String(draft.unitId) }];
    if (draft?.bookByModel && draft.bookingModelId) return [{ ...one, modelId: String(draft.bookingModelId), color: String(draft.bookingColor || '') }];
    return [];
  });
  // The box to add another scooter (always open while there is none), and for a booking whether it
  // adds a scooter in stock or a model not in stock yet.
  const [adding, setAdding] = useState(false);
  const [addKind, setAddKind] = useState<'stock' | 'model'>(() => fromDraft<'stock' | 'model'>('addKind', fromDraft('bookByModel', false) ? 'model' : 'stock'));
  const [parts, setParts] = useState<PartLine[]>(() => fromDraft<PartLine[]>('parts', []));
  const [freeItems, setFreeItems] = useState<FreeLine[]>(() => fromDraft<FreeLine[]>('freeItems', []));
  const [charges, setCharges] = useState<ChargeLine[]>(() => fromDraft<ChargeLine[]>('charges', []));
  // The discount is given in one place, beside the total. A scooter discount left in an old draft is added to it.
  const [discount, setDiscount] = useState(() => fromDraft('discount', 0) + fromDraft('unitDiscount', 0));
  const [regOn, setRegOn] = useState(() => fromDraft('regOn', false));
  const [regFee, setRegFee] = useState(() => fromDraft('regFee', settings.registrationFee || 0));
  const [plateCharge, setPlateCharge] = useState(() => fromDraft('plateCharge', settings.plateCharge || 0));
  const [tradeInOn, setTradeInOn] = useState(() => fromDraft('tradeInOn', false));
  const [tradeIn, setTradeIn] = useState<TradeInState>(() => fromDraft<TradeInState>('tradeIn', emptyTradeIn));
  const [plan, setPlan] = useState<PlanState>(() => fromDraft<PlanState>('plan', () => defaultPlanState(settings)));
  const [promisedDate, setPromisedDate] = useState(() => fromDraft('promisedDate', ''));
  const [useCredit, setUseCredit] = useState(() => fromDraft('useCredit', true));
  const [splits, setSplits] = useState<PaymentSplit[]>(() => fromDraft<PaymentSplit[]>('splits', () => [defaultSplit(accounts, 0)]));
  const [splitsTouched, setSplitsTouched] = useState(() => fromDraft('splitsTouched', false));
  const [paymentNote, setPaymentNote] = useState(() => fromDraft('paymentNote', ''));
  const [notes, setNotes] = useState(() => fromDraft('notes', ''));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SaleResult | null>(null);
  const [opened, setOpened] = useState<Partial<Record<ExtraKey, boolean>>>(() => fromDraft<Partial<Record<ExtraKey, boolean>>>('opened', {}));
  const [moreDetails, setMoreDetails] = useState(() => fromDraft('moreDetails', false));

  // Kept on this PC as it is typed (see saleDraft.ts); dropped once saved. After Save the form
  // still shows the saved sale until "Start again": that is not a draft (it must not come back).
  const savedRef = useRef(false);
  const started = !!(customerId || scooters.length || parts.length || freeItems.length || charges.length || tradeInOn || notes);
  useEffect(() => {
    if (result || savedRef.current) return clearSaleDraft();
    if (!started) return;
    const t = window.setTimeout(
      () =>
        writeSaleDraft(user?.id, {
          customerId, mode, saleDate, scooters, addKind, parts, freeItems, charges, discount, regOn, regFee, plateCharge, tradeInOn, tradeIn,
          plan, promisedDate, useCredit, splits, splitsTouched, paymentNote, notes, opened, moreDetails,
        }),
      300
    );
    return () => window.clearTimeout(t);
  }, [
    result, started, user?.id, customerId, mode, saleDate, scooters, addKind, parts, freeItems, charges, discount, regOn, regFee, plateCharge,
    tradeInOn, tradeIn, plan, promisedDate, useCredit, splits, splitsTouched, paymentNote, notes, opened, moreDetails,
  ]);
  useEffect(() => {
    if (draft) toast.info('The sale you had not saved is back. Press "Start again" for a new one.', { duration: 6000 });
    // Once, when the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ?unit=<id> from the stock page.
  useEffect(() => {
    const id = params.get('unit');
    if (!id) return;
    const u = derived.unitById.get(id);
    if (u && u.status === 'in_stock') setScooters([{ key: newId(), unitId: u.id, price: u.salePrice, warranty: null, register: true }]);
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const models = useMemo(
    () => data.models.filter((m) => !m.isDeleted && m.isActive !== false).sort((a, b) => `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`)),
    [data.models]
  );
  const allModels = useMemo(() => data.models.filter((m) => !m.isDeleted), [data.models]);
  const hasScooter = scooters.length > 0;
  const many = scooters.length > 1;
  // A model not in stock can only be booked: such a scooter stays on screen but is left out of a sale.
  const sellable = useMemo(() => (mode === 'booking' ? scooters : scooters.filter((r) => r.unitId)), [mode, scooters]);
  const modelOutsideBooking = mode !== 'booking' && scooters.some((r) => !r.unitId);
  // Scooters already on this sale are not offered again.
  const pickedIds = useMemo(() => scooters.map((r) => r.unitId).filter((x): x is string => !!x), [scooters]);
  const registeredCount = regOn ? sellable.filter((r) => r.register).length : 0;

  const updateScooter = useCallback((key: string, patch: Partial<ScooterRow>) => setScooters((list) => list.map((r) => (r.key === key ? { ...r, ...patch } : r))), []);
  const removeScooter = useCallback((key: string) => setScooters((list) => list.filter((r) => r.key !== key)), []);

  // A walk-in customer can only buy parts with full payment.
  useEffect(() => {
    if (customerId === WALK_IN_CUSTOMER_ID && (hasScooter || mode !== 'full')) setCustomerId('');
  }, [customerId, hasScooter, mode]);

  // The scooters as the sale will save them.
  const scooterInputs = useMemo(
    () =>
      sellable.map((r) => ({
        unitId: r.unitId,
        modelId: r.unitId ? undefined : r.modelId,
        color: r.unitId ? undefined : r.color || undefined,
        price: r.price,
        warranty: r.warranty && can.manageSettings ? r.warranty : undefined,
        register: r.register,
      })),
    [sellable, can.manageSettings]
  );

  // Lines and totals, exactly as the sale will be saved.
  const calc = useMemo(() => {
    try {
      const lines = buildSaleLines({
        scooters: scooterInputs,
        parts: parts.map((p) => ({ partId: p.partId, qty: p.qty, price: p.price, discount: p.discount })),
        freeItems: freeItems.map((f) => ({ partId: f.partId, qty: f.qty })),
        charges: charges.map((c) => ({ type: 'other' as const, description: c.description, amount: c.amount })),
        registration: regOn && hasScooter ? { registrationFee: regFee, plateCharge } : undefined,
      });
      return { lines, totals: saleTotals(lines, discount), error: '' };
    } catch (err) {
      return { lines: [], totals: saleTotals([], 0), error: (err as Error).message };
    }
  }, [buildSaleLines, saleTotals, scooterInputs, parts, freeItems, charges, regOn, hasScooter, regFee, plateCharge, discount]);

  const base = calc.totals.base;
  const tradeInValue = tradeInOn ? Math.max(0, tradeIn.agreedValue || 0) : 0;
  const availableCredit = customerId && customerId !== WALK_IN_CUSTOMER_ID ? customerCredit(derived, customerId) : 0;
  const creditUsed = useCredit ? round2(Math.min(availableCredit, Math.max(0, base - tradeInValue))) : 0;
  const planPrice = round2(base - tradeInValue - creditUsed);
  const planPreview = mode === 'installment' ? planPreviewOf(plan, planPrice) : null;
  const markup = planPreview?.markupAmount || 0;
  const total = round2(base + markup);
  const dueAfterCredits = round2(total - tradeInValue - creditUsed);
  const target = mode === 'full' ? Math.max(0, dueAfterCredits) : mode === 'installment' ? downPaymentOf(plan, planPrice) : undefined;
  const paidNow = splitsTotal(splits);
  const balanceAfter = round2(dueAfterCredits - paidNow);

  // Fill the amount for full payment / down payment until the user types their own.
  useEffect(() => {
    if (splitsTouched) return;
    setSplits((s) => {
      const first = s[0] || defaultSplit(accounts, 0);
      const amount = target ?? 0;
      if (s.length === 1 && first.amount === amount) return s;
      return [{ ...first, amount }];
    });
  }, [target, splitsTouched, accounts]);

  const customer = customerId ? derived.customerById.get(customerId) : undefined;
  const customerBalance = customerId ? customerOwes(derived, customerId) : 0;
  // Free gifts and charges go with a scooter or a part (a sale of only free items would be a Rs 0 bill).
  const nothingToSell = !calc.lines.some((l) => l.kind === 'unit' || l.kind === 'part');

  // Kept the same between redraws, so the pickers are not drawn again while other fields are typed in.
  const pickUnit = useCallback((u: ScooterUnit) => {
    setScooters((list) => (list.some((r) => r.unitId === u.id) ? list : [...list, { key: newId(), unitId: u.id, price: u.salePrice, warranty: null, register: true }]));
    setAdding(false);
  }, []);

  const addModel = (modelId: string) => {
    const m = derived.modelById.get(modelId);
    if (!m) return;
    setScooters((list) => [...list, { key: newId(), modelId: m.id, color: m.colors[0] || '', price: m.salePrice || 0, warranty: null, register: true }]);
    setAdding(false);
  };

  const addPart = useCallback((part: Part) => {
    setParts((list) => {
      const existing = list.find((l) => l.partId === part.id);
      if (existing) return list.map((l) => (l.partId === part.id ? { ...l, qty: l.qty + 1 } : l));
      return [...list, { key: newId(), partId: part.id, qty: 1, price: part.salePrice, discount: 0 }];
    });
  }, []);

  const addFree = useCallback((part: Part) => {
    setFreeItems((list) => {
      const existing = list.find((l) => l.partId === part.id);
      if (existing) return list.map((l) => (l.partId === part.id ? { ...l, qty: l.qty + 1 } : l));
      return [...list, { key: newId(), partId: part.id, qty: 1 }];
    });
  }, []);

  const reset = () => {
    clearSaleDraft();
    savedRef.current = false;
    setCustomerId('');
    setMode('full');
    setSaleDate(todayStr());
    setScooters([]);
    setAdding(false);
    setAddKind('stock');
    setParts([]);
    setFreeItems([]);
    setCharges([]);
    setDiscount(0);
    setRegOn(false);
    setRegFee(settings.registrationFee || 0);
    setPlateCharge(settings.plateCharge || 0);
    setTradeInOn(false);
    setTradeIn(emptyTradeIn());
    setPlan(defaultPlanState(settings));
    setPromisedDate('');
    setUseCredit(true);
    setSplits([defaultSplit(accounts, 0)]);
    setSplitsTouched(false);
    setPaymentNote('');
    setNotes('');
    setResult(null);
    setOpened({});
    setMoreDetails(false);
  };

  const submit = async () => {
    if (!customerId) {
      toast.error('Choose or add the customer first.');
      return;
    }
    if (calc.error) {
      toast.error(calc.error);
      return;
    }
    if (modelOutsideBooking) {
      toast.error('A model that is not in stock can only be booked. Remove it, or choose Booking.');
      return;
    }
    if (nothingToSell) {
      toast.error('Add a scooter or a part to the sale. Free gifts and charges go with one.');
      return;
    }
    if (regOn && hasScooter && !registeredCount) {
      toast.error('Tick the scooters to register, or remove registration.');
      return;
    }
    const input: NewSaleInput = {
      customerId,
      date: saleDate,
      paymentMode: mode,
      scooters: scooterInputs,
      parts: parts.map((p) => ({ partId: p.partId, qty: p.qty, price: p.price, discount: p.discount })),
      freeItems: freeItems.map((f) => ({ partId: f.partId, qty: f.qty })),
      charges: charges.filter((c) => c.amount > 0).map((c) => ({ type: 'other' as const, description: c.description, amount: c.amount })),
      discount,
      tradeIn: tradeInOn
        ? {
            modelId: tradeIn.modelId,
            motorNo: tradeIn.motorNo,
            chassisNo: tradeIn.chassisNo,
            color: tradeIn.color,
            year: tradeIn.year || undefined,
            conditionNotes: tradeIn.conditionNotes,
            agreedValue: tradeIn.agreedValue,
            resalePrice: tradeIn.resalePrice || undefined,
          }
        : undefined,
      registration: regOn && hasScooter ? { registrationFee: regFee, plateCharge } : undefined,
      plan: mode === 'installment' ? toPlanInput(plan, planPrice) : undefined,
      promisedDate: mode === 'partial' ? promisedDate || undefined : undefined,
      payment: { splits, note: paymentNote },
      useCredit: creditUsed || undefined,
      notes,
    };
    setBusy(true);
    try {
      const r = await withWarnings((confirmed) => createSale({ ...input, confirmed }));
      if (!r) return;
      toast.success(`${r.sale.status === 'booked' ? 'Booking' : 'Sale'} ${r.sale.number} saved`);
      savedRef.current = true;
      setResult(r);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const printDoc = (doc: SaleDoc) => {
    if (!result) return;
    const f = fresh();
    const sale = f.derived.saleById.get(result.sale.id) || result.sale;
    printSaleDoc({ ...ctx, ...f }, sale, doc);
  };

  // Which optional sections are on screen: opened by the user, or holding something.
  const show = {
    parts: !!opened.parts || parts.length > 0,
    free: !!opened.free || freeItems.length > 0,
    charges: !!opened.charges || charges.length > 0,
    notes: !!opened.notes || !!notes,
    registration: regOn && hasScooter,
    tradeIn: tradeInOn,
  };
  const open = (k: ExtraKey) => setOpened((o) => ({ ...o, [k]: true }));
  const close = (k: ExtraKey) => setOpened((o) => ({ ...o, [k]: false }));

  const receivedLabel =
    mode === 'installment' ? 'Down payment received now' : mode === 'booking' ? 'Advance received now' : mode === 'partial' ? 'Money received now' : 'Money received';

  // What is still missing, said in words next to the Save button.
  const missing = !customerId
    ? 'Choose the customer (step 1).'
    : modelOutsideBooking
      ? 'A model not in stock can only be booked (step 2).'
      : nothingToSell
        ? 'Choose a scooter (step 2) or add parts (step 3).'
        : '';

  return (
    <Page>
      <PageHeader
        title={mode === 'booking' ? 'New booking' : 'New sale'}
        icon={<ShoppingCart className="h-5 w-5" />}
        actions={
          <>
            <Button variant="outline" onClick={reset}>
              <RotateCcw className="h-4 w-4" /> Start again
            </Button>
            <Button variant="ghost" asChild>
              <Link to="/sales">All sales</Link>
            </Button>
          </>
        }
      />

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_420px]">
        {/* Left: who and what */}
        <div className="space-y-5">
          <Step n={1} title="Customer" done={!!customer || customerId === WALK_IN_CUSTOMER_ID} icon={UserRound}>
            <CustomerPicker value={customerId} onChange={setCustomerId} allowWalkIn={!hasScooter && mode === 'full'} addButton className="h-12 text-[15px]" />
            {customer && (
              <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                {customer.cnic && <span>CNIC {customer.cnic}</span>}
                {customer.address && <span className="truncate">{customer.address}</span>}
                {customerBalance > 0.5 && <span className="font-medium text-destructive">Already owes {rs(customerBalance)}</span>}
                {availableCredit > 0.5 && <span className="font-medium text-success">Has credit {rs(availableCredit)}</span>}
                {(derived.bookingAdvance.get(customer.id) || 0) > 0.5 && (
                  <span className="font-medium text-warning">Booking advance {rs(derived.bookingAdvance.get(customer.id) || 0)} (held for the booking)</span>
                )}
                <Link to={`/customers/${customer.id}`} className="font-medium text-primary hover:underline">
                  Open profile
                </Link>
              </div>
            )}
          </Step>

          <Step
            n={2}
            title={`${mode === 'booking' ? (many ? 'Scooters to book' : 'Scooter to book') : many ? 'Scooters' : 'Scooter'}${many ? ` (${scooters.length})` : ''}`}
            done={hasScooter && !modelOutsideBooking}
            icon={Bike}
          >
            <div className="space-y-3">
              {scooters.map((r, i) => {
                const unit = r.unitId ? derived.unitById.get(r.unitId) : undefined;
                const model = derived.modelById.get(unit?.modelId || r.modelId || '');
                // Warranty comes from the model; the admin may change it for this sale (null = the model's terms).
                const warranty = model ? (
                  <WarrantyPanel
                    terms={r.warranty ?? model.warranty ?? []}
                    changed={!!r.warranty}
                    start={mode === 'booking' ? undefined : saleDate}
                    unit={warrantyUnitOf(settings)}
                    canEdit={can.manageSettings}
                    onChange={(t) => updateScooter(r.key, { warranty: t })}
                    folded={many}
                  />
                ) : null;
                return (
                  <div key={r.key} className={cn('space-y-3', many && 'rounded-xl border p-3.5')}>
                    {many && (
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-[15px] font-semibold">Scooter {i + 1}</p>
                        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={() => removeScooter(r.key)}>
                          <X className="h-4 w-4" /> Remove
                        </Button>
                      </div>
                    )}
                    {r.unitId ? (
                      unit ? (
                        <>
                          <ScooterCard unit={unit} showCost={can.seeCost} />
                          <Field label="Sale price (Rs)" hint={r.price !== unit.salePrice ? `List price ${rs(unit.salePrice)}` : undefined}>
                            <NumberInput value={r.price} onChange={(n) => updateScooter(r.key, { price: n })} min={0} className="h-11 text-base font-semibold md:text-base" />
                          </Field>
                        </>
                      ) : (
                        <p className="text-sm text-destructive">This scooter is no longer in the list. Remove it and choose another.</p>
                      )
                    ) : (
                      <>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <Field label="Model" required>
                            <Select
                              value={r.modelId || ''}
                              onValueChange={(v) => {
                                const m = derived.modelById.get(v);
                                updateScooter(r.key, { modelId: v, price: m?.salePrice || 0, color: m?.colors[0] || '', warranty: null });
                              }}
                            >
                              <SelectTrigger>
                                <SelectValue placeholder="Choose model" />
                              </SelectTrigger>
                              <SelectContent>
                                {models.map((m) => (
                                  <SelectItem key={m.id} value={m.id}>
                                    {m.brand} {m.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                          <Field label="Colour">
                            <Select value={r.color || ''} onValueChange={(v) => updateScooter(r.key, { color: v })} disabled={!model}>
                              <SelectTrigger>
                                <SelectValue placeholder="Colour" />
                              </SelectTrigger>
                              <SelectContent>
                                {(model?.colors.length ? model.colors : settings.colors).map((c) => (
                                  <SelectItem key={c} value={c}>
                                    {c}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </Field>
                          <Field label="Agreed price (Rs)">
                            <NumberInput value={r.price} onChange={(n) => updateScooter(r.key, { price: n })} min={0} />
                          </Field>
                        </div>
                        {model && <p className="text-sm text-muted-foreground">{modelSpecs(model)} · not in stock yet, chosen at delivery</p>}
                        {mode !== 'booking' && (
                          <p className="rounded-lg bg-destructive/10 p-2.5 text-sm font-medium text-destructive">
                            A model that is not in stock can only be booked. Remove it, or choose Booking.
                          </p>
                        )}
                      </>
                    )}
                    {warranty}
                    {!many && (
                      <Button variant="outline" size="sm" onClick={() => removeScooter(r.key)}>
                        <X className="h-4 w-4" /> Choose another scooter
                      </Button>
                    )}
                  </div>
                );
              })}

              {!hasScooter || adding ? (
                <div className={cn('space-y-3', hasScooter && 'rounded-xl border border-dashed border-primary/50 p-3.5')}>
                  {hasScooter && (
                    <div className="flex items-center justify-between gap-2">
                      <p className="flex items-center gap-2 text-[15px] font-semibold">
                        <Plus className="h-4 w-4 text-primary" /> Add another scooter
                      </p>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setAdding(false)}>
                        Cancel
                      </Button>
                    </div>
                  )}
                  {mode === 'booking' && (
                    <ToggleGroup type="single" value={addKind} onValueChange={(v) => v && setAddKind(v as 'stock' | 'model')} className="justify-start">
                      <ToggleGroupItem value="stock" variant="outline">
                        Scooter in stock
                      </ToggleGroupItem>
                      <ToggleGroupItem value="model" variant="outline">
                        Model not in stock yet
                      </ToggleGroupItem>
                    </ToggleGroup>
                  )}
                  {mode === 'booking' && addKind === 'model' ? (
                    <Field label="Model to book" required>
                      <Select value="" onValueChange={addModel}>
                        <SelectTrigger className="h-12 text-base">
                          <SelectValue placeholder="Choose model" />
                        </SelectTrigger>
                        <SelectContent>
                          {models.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.brand} {m.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  ) : (
                    <UnitScanInput
                      onSelect={pickUnit}
                      browse
                      excludeIds={pickedIds}
                      autoFocus={hasScooter}
                      placeholder="Type or scan the chassis number, or click to choose"
                      className="[&_input]:h-12 [&_input]:text-base"
                    />
                  )}
                </div>
              ) : (
                <Button type="button" variant="outline" className="h-11 w-full border-dashed text-[15px]" onClick={() => setAdding(true)}>
                  <Plus className="h-4 w-4 text-primary" /> Add another scooter
                </Button>
              )}
            </div>
          </Step>

          <Step n={3} title="Extras" subtitle="Only if needed" icon={Plus}>
            {/* One button per optional thing; its form opens below when pressed. */}
            <div className="flex flex-wrap gap-2">
              {!show.parts && <ExtraButton icon={Wrench} label="Parts & accessories" onClick={() => open('parts')} />}
              {!show.free && <ExtraButton icon={Gift} label="Free gift" onClick={() => open('free')} />}
              {hasScooter && !show.registration && <ExtraButton icon={FileText} label="Registration & number plate" onClick={() => setRegOn(true)} />}
              {!show.tradeIn && <ExtraButton icon={ArrowRightLeft} label="Old scooter in exchange" onClick={() => setTradeInOn(true)} />}
              {!show.charges && <ExtraButton icon={Receipt} label="Other charge" onClick={() => open('charges')} />}
              {!show.notes && <ExtraButton icon={StickyNote} label="Note" onClick={() => open('notes')} />}
            </div>

            <div className="mt-4 space-y-4 empty:mt-0">
              {show.parts && (
                <ExtraBox
                  title="Parts & accessories sold"
                  icon={Wrench}
                  onRemove={() => {
                    setParts([]);
                    close('parts');
                  }}
                >
                  <PartSearch onPick={addPart} placeholder="Type the part name, or scan its barcode" />
                  {parts.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {parts.map((l) => {
                        const part = derived.partById.get(l.partId);
                        const stock = derived.partQty.get(l.partId) || 0;
                        const used = l.qty + freeItems.filter((f) => f.partId === l.partId).reduce((t, f) => t + f.qty, 0);
                        return (
                          <div key={l.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-end gap-2 rounded-lg border p-2.5 sm:grid-cols-[minmax(0,1fr)_72px_110px_100px_auto]">
                            <div className="col-span-2 min-w-0 sm:col-span-1">
                              <div className="truncate font-medium">{part?.name}</div>
                              <div className={cn('text-xs', used > stock && mode !== 'booking' ? 'text-destructive' : 'text-muted-foreground')}>
                                {stock} in stock · {rs(l.qty * l.price - (l.discount || 0))}
                              </div>
                            </div>
                            <Field label="Qty">
                              <NumberInput value={l.qty} onChange={(n) => setParts((ps) => ps.map((p) => (p.key === l.key ? { ...p, qty: Math.max(1, Math.floor(n)) } : p)))} min={1} step={1} />
                            </Field>
                            <Field label="Price">
                              <NumberInput value={l.price} onChange={(n) => setParts((ps) => ps.map((p) => (p.key === l.key ? { ...p, price: n } : p)))} min={0} />
                            </Field>
                            <Field label="Discount">
                              <NumberInput value={l.discount || ''} onChange={(n) => setParts((ps) => ps.map((p) => (p.key === l.key ? { ...p, discount: n } : p)))} min={0} placeholder="0" />
                            </Field>
                            <Button variant="ghost" size="icon" title="Remove" onClick={() => setParts((ps) => ps.filter((p) => p.key !== l.key))}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </ExtraBox>
              )}

              {show.free && (
                <ExtraBox
                  title="Free gift (helmet, extra charger...)"
                  icon={Gift}
                  onRemove={() => {
                    setFreeItems([]);
                    close('free');
                  }}
                >
                  <PartSearch onPick={addFree} placeholder="Type the item name, or scan its barcode" />
                  {freeItems.length > 0 && (
                    <div className="mt-3 space-y-2">
                      {freeItems.map((f) => {
                        const part = derived.partById.get(f.partId);
                        return (
                          <div key={f.key} className="flex items-center gap-2">
                            <span className="min-w-0 flex-1 truncate">
                              {part?.name} <span className="text-sm text-muted-foreground">({derived.partQty.get(f.partId) || 0} in stock)</span>
                            </span>
                            <NumberInput
                              className="w-20"
                              value={f.qty}
                              onChange={(n) => setFreeItems((fs) => fs.map((x) => (x.key === f.key ? { ...x, qty: Math.max(1, Math.floor(n)) } : x)))}
                              min={1}
                              step={1}
                            />
                            <span className="w-12 text-right text-sm font-medium text-success">Free</span>
                            <Button variant="ghost" size="icon" title="Remove" onClick={() => setFreeItems((fs) => fs.filter((x) => x.key !== f.key))}>
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </ExtraBox>
              )}

              {show.registration && (
                <ExtraBox title="Registration & number plate" icon={FileText} onRemove={() => setRegOn(false)}>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label={sellable.length > 1 ? 'Registration fee, each (Rs)' : 'Registration fee (Rs)'}>
                      <NumberInput value={regFee} onChange={setRegFee} min={0} />
                    </Field>
                    <Field label={sellable.length > 1 ? 'Number plate, each (Rs)' : 'Number plate charge (Rs)'}>
                      <NumberInput value={plateCharge} onChange={setPlateCharge} min={0} />
                    </Field>
                  </div>
                  {sellable.length > 1 && (
                    <div className="mt-3 space-y-2">
                      <p className="text-sm font-medium">Which scooters?</p>
                      {sellable.map((r) => {
                        const u = r.unitId ? derived.unitById.get(r.unitId) : undefined;
                        const m = derived.modelById.get(u?.modelId || r.modelId || '');
                        return (
                          <label key={r.key} className="flex items-center gap-2 text-[15px]">
                            <Checkbox checked={r.register} onCheckedChange={(v) => updateScooter(r.key, { register: !!v })} />
                            {m ? `${m.brand} ${m.name}` : 'Scooter'}
                            <span className="font-mono text-sm text-muted-foreground">{u ? u.chassisNo : r.color || ''}</span>
                          </label>
                        );
                      })}
                      <p className={cn('text-sm', registeredCount ? 'text-muted-foreground' : 'font-medium text-destructive')}>
                        {registeredCount
                          ? `${registeredCount} × ${rs(round2((regFee || 0) + (plateCharge || 0)))} = ${rs(round2(registeredCount * ((regFee || 0) + (plateCharge || 0))))}`
                          : 'Tick at least one scooter.'}
                      </p>
                    </div>
                  )}
                </ExtraBox>
              )}

              {show.tradeIn && (
                <ExtraBox
                  title="Old scooter in exchange (trade-in)"
                  icon={ArrowRightLeft}
                  onRemove={() => {
                    setTradeInOn(false);
                    setTradeIn(emptyTradeIn());
                  }}
                >
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Model of old scooter" required>
                      <Select value={tradeIn.modelId} onValueChange={(v) => setTradeIn((t) => ({ ...t, modelId: v }))}>
                        <SelectTrigger>
                          <SelectValue placeholder="Choose model" />
                        </SelectTrigger>
                        <SelectContent>
                          {allModels.map((m) => (
                            <SelectItem key={m.id} value={m.id}>
                              {m.brand} {m.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Value given to customer (Rs)" required>
                      <NumberInput value={tradeIn.agreedValue || ''} onChange={(n) => setTradeIn((t) => ({ ...t, agreedValue: n }))} min={0} />
                    </Field>
                    <Field label="Motor number" required>
                      <Input className="font-mono uppercase" value={tradeIn.motorNo} onChange={(e) => setTradeIn((t) => ({ ...t, motorNo: e.target.value }))} />
                    </Field>
                    <Field label="Chassis number" required>
                      <Input className="font-mono uppercase" value={tradeIn.chassisNo} onChange={(e) => setTradeIn((t) => ({ ...t, chassisNo: e.target.value }))} />
                    </Field>
                    <Field label="Colour" required>
                      <Input list="trade-in-colours" value={tradeIn.color} onChange={(e) => setTradeIn((t) => ({ ...t, color: e.target.value }))} />
                      <datalist id="trade-in-colours">
                        {settings.colors.map((c) => (
                          <option key={c} value={c} />
                        ))}
                      </datalist>
                    </Field>
                    <Field label="Year">
                      <NumberInput value={tradeIn.year} onChange={(n) => setTradeIn((t) => ({ ...t, year: Math.floor(n) }))} step={1} />
                    </Field>
                    <Field label="Resale price (Rs)" hint="Price to sell it again (optional)">
                      <NumberInput value={tradeIn.resalePrice || ''} onChange={(n) => setTradeIn((t) => ({ ...t, resalePrice: n }))} min={0} />
                    </Field>
                    <Field label="Condition">
                      <Input value={tradeIn.conditionNotes} onChange={(e) => setTradeIn((t) => ({ ...t, conditionNotes: e.target.value }))} placeholder="Scratches, battery health..." />
                    </Field>
                  </div>
                  <p className="mt-2 text-sm text-muted-foreground">It goes into stock as a used scooter, and its value is taken off the price.</p>
                </ExtraBox>
              )}

              {show.charges && (
                <ExtraBox
                  title="Other charges"
                  icon={Receipt}
                  onRemove={() => {
                    setCharges([]);
                    close('charges');
                  }}
                >
                  <div className="space-y-2">
                    {charges.map((c) => (
                      <div key={c.key} className="flex items-center gap-2">
                        <Input
                          value={c.description}
                          placeholder="e.g. Fitting, delivery"
                          onChange={(e) => setCharges((cs) => cs.map((x) => (x.key === c.key ? { ...x, description: e.target.value } : x)))}
                        />
                        <NumberInput
                          className="w-32"
                          value={c.amount || ''}
                          placeholder="Rs"
                          onChange={(n) => setCharges((cs) => cs.map((x) => (x.key === c.key ? { ...x, amount: n } : x)))}
                          min={0}
                        />
                        <Button variant="ghost" size="icon" title="Remove" onClick={() => setCharges((cs) => cs.filter((x) => x.key !== c.key))}>
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                    ))}
                    <Button variant="outline" size="sm" onClick={() => setCharges((c) => [...c, { key: newId(), description: '', amount: 0 }])}>
                      <Plus className="h-4 w-4" /> Add a charge
                    </Button>
                  </div>
                </ExtraBox>
              )}

              {show.notes && (
                <ExtraBox
                  title="Note on this sale"
                  icon={StickyNote}
                  onRemove={() => {
                    setNotes('');
                    close('notes');
                  }}
                >
                  <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} placeholder="e.g. Delivery after Eid" autoFocus={!notes} />
                </ExtraBox>
              )}
            </div>
          </Step>
        </div>

        {/* Right: payment */}
        <div className="lg:sticky lg:top-4 lg:self-start">
          <Step n={4} title="Payment" done={false} icon={Banknote}>
            <div className="space-y-4">
              <div>
                <p className="mb-2 text-[15px] font-medium">How does the customer pay?</p>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="How does the customer pay?">
                  {MODES.map((m) => {
                    const info = MODE_INFO[m];
                    const active = mode === m;
                    return (
                      <button
                        key={m}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        onClick={() => {
                          setMode(m);
                          setSplitsTouched(false);
                        }}
                        className={cn(
                          'flex items-start gap-2.5 rounded-xl border-2 p-3 text-left transition-colors',
                          active ? 'border-primary bg-primary/10' : 'border-border bg-card hover:border-primary/40 hover:bg-muted/50'
                        )}
                      >
                        <info.icon className={cn('mt-0.5 h-5 w-5 shrink-0', active ? 'text-primary' : 'text-muted-foreground')} />
                        <span className="min-w-0">
                          <span className={cn('block text-[15px] font-semibold leading-tight', active && 'text-primary')}>{info.title}</span>
                          <span className="block text-[13px] leading-snug text-muted-foreground">{info.text}</span>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* The bill */}
              <div className="space-y-1.5 rounded-xl border bg-muted/30 p-3.5 text-[15px]">
                <Row label={sellable.length > 1 ? `Price (${sellable.length} scooters${parts.length ? ' + parts' : ''})` : 'Price'} value={rs(calc.totals.subtotal)} />
                {calc.totals.chargesTotal > 0 && <Row label="Charges" value={rs(calc.totals.chargesTotal)} />}
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Discount</span>
                  <NumberInput className="h-9 w-32 bg-card text-right" value={discount || ''} onChange={setDiscount} min={0} placeholder="0" />
                </div>
                {calc.totals.discount > 0 && discount !== calc.totals.discount && <Row label="Total discount" value={`- ${rs(calc.totals.discount)}`} />}
                {markup > 0 && <Row label={`Installment markup ${plan.markupPct}%`} value={rs(markup)} />}
                <Separator className="my-1" />
                <Row label="Total" value={rs(total)} strong />
                {tradeInValue > 0 && <Row label="Old scooter" value={`- ${rs(tradeInValue)}`} />}
                {availableCredit > 0 && (
                  <label className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <Checkbox checked={useCredit} onCheckedChange={(v) => setUseCredit(!!v)} /> Use customer credit ({rs(availableCredit)})
                    </span>
                    {creditUsed > 0 && <span className="tabular-nums">- {rs(creditUsed)}</span>}
                  </label>
                )}
                {(tradeInValue > 0 || creditUsed > 0) && <Row label="Customer has to pay" value={rs(Math.max(0, dueAfterCredits))} strong />}
                {calc.error && <p className="pt-1 text-sm text-destructive">{calc.error}</p>}
              </div>

              {mode === 'installment' && (
                <div className="rounded-xl border p-3.5">
                  <p className="mb-3 text-[15px] font-semibold">Installment plan</p>
                  <PlanEditor value={plan} onChange={setPlan} price={planPrice} />
                </div>
              )}

              {mode === 'partial' && (
                <Field label="When will the rest be paid?" hint="Optional: shown in the recovery list">
                  <Input type="date" value={promisedDate} min={todayStr()} onChange={(e) => setPromisedDate(e.target.value)} />
                </Field>
              )}

              <div className="space-y-2">
                <p className="text-[15px] font-semibold">{receivedLabel}</p>
                <PaymentSplitsEditor
                  value={splits}
                  onChange={(v) => {
                    setSplits(v);
                    setSplitsTouched(true);
                  }}
                  target={target}
                  compact
                />
              </div>

              {(mode === 'partial' || mode === 'booking') && (
                <div className={cn('rounded-lg p-2.5 text-center text-[15px] font-semibold', balanceAfter > 0 ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success')}>
                  {balanceAfter > 0 ? `Still to pay after this: ${rs(balanceAfter)}` : 'Nothing left to pay'}
                </div>
              )}

              {moreDetails ? (
                <div className="grid gap-3 rounded-lg border p-3">
                  <Field label="Date of sale">
                    <Input type="date" value={saleDate} max={todayStr()} onChange={(e) => setSaleDate(e.target.value || todayStr())} />
                  </Field>
                  <Field label="Payment note">
                    <Input value={paymentNote} onChange={(e) => setPaymentNote(e.target.value)} placeholder="Optional" />
                  </Field>
                </div>
              ) : (
                <button type="button" className="text-sm font-medium text-primary hover:underline" onClick={() => setMoreDetails(true)}>
                  Date: {saleDate === todayStr() ? 'Today' : fmtDate(saleDate)} · change date or add a payment note
                </button>
              )}

              <div className="space-y-2">
                <Button
                  className="h-14 w-full text-[17px] font-bold"
                  onClick={() => void submit()}
                  disabled={busy || !customerId || nothingToSell}
                >
                  {busy ? <Loader2 className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />}
                  {mode === 'booking' ? 'Save booking' : 'Save sale'}
                  {paidNow > 0 ? ` · ${rs(paidNow)}` : ''}
                </Button>
                {missing && <p className="text-center text-sm font-medium text-warning">{missing}</p>}
              </div>
            </div>
          </Step>
        </div>
      </div>

      <Dialog open={!!result} onOpenChange={(o) => !o && setResult(null)}>
        <DialogContent className="max-h-[92vh] max-w-xl overflow-y-auto">
          {result && (
            <ResultBody
              result={result}
              onPrint={printDoc}
              onPrintReceipt={(p) => printReceipt({ ...ctx, ...fresh() }, p)}
              onWhatsApp={sendWhatsApp}
              onOpen={() => navigate(`/sales/${result.sale.id}`)}
              onNew={reset}
            />
          )}
        </DialogContent>
      </Dialog>
    </Page>
  );
}

/** A numbered step of the sale: a card with a round number, a title and a tick once it is done. */
function Step({ n, title, subtitle, done, icon: Icon, children }: { n: number; title: string; subtitle?: string; done?: boolean; icon: LucideIcon; children: ReactNode }) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="mb-4 flex items-center gap-3">
          <span
            className={cn(
              'flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[15px] font-bold',
              done ? 'bg-success text-success-foreground' : 'bg-primary text-primary-foreground'
            )}
          >
            {done ? <Check className="h-4 w-4" /> : n}
          </span>
          <h2 className="flex items-center gap-2 text-lg font-semibold">
            <Icon className="h-5 w-5 text-muted-foreground" /> {title}
          </h2>
          {subtitle && <span className="text-sm text-muted-foreground">({subtitle})</span>}
        </div>
        {children}
      </CardContent>
    </Card>
  );
}

function ExtraButton({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick: () => void }) {
  return (
    <Button type="button" variant="outline" onClick={onClick} className="h-10 border-dashed">
      <Plus className="h-4 w-4 text-primary" />
      <Icon className="h-4 w-4 text-muted-foreground" />
      {label}
    </Button>
  );
}

function ExtraBox({ title, icon: Icon, onRemove, children }: { title: string; icon: LucideIcon; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="rounded-xl border bg-muted/20 p-3.5">
      <div className="mb-3 flex items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-[15px] font-semibold">
          <Icon className="h-4 w-4 text-muted-foreground" /> {title}
        </p>
        <Button type="button" variant="ghost" size="sm" className="text-muted-foreground hover:text-destructive" onClick={onRemove}>
          <X className="h-4 w-4" /> Remove
        </Button>
      </div>
      {children}
    </div>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex justify-between gap-2', strong && 'text-[17px] font-bold')}>
      <span className={strong ? '' : 'text-muted-foreground'}>{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
  );
}

function ResultBody({
  result,
  onPrint,
  onPrintReceipt,
  onWhatsApp,
  onOpen,
  onNew,
}: {
  result: SaleResult;
  onPrint: (doc: SaleDoc) => void;
  onPrintReceipt: (p: SaleResult['receipts'][number]) => void;
  onWhatsApp: (p: SaleResult['receipts'][number]) => void;
  onOpen: () => void;
  onNew: () => void;
}) {
  const { derived } = useShowroom();
  const sale = derived.saleById.get(result.sale.id) || result.sale;
  const fin = derived.saleFin.get(sale.id);
  const isBooking = sale.status === 'booked';
  const hasUnit = sale.lines.some((l) => l.kind === 'unit' && l.unitId);
  const scooterCount = sale.lines.filter((l) => l.kind === 'unit').length;
  const moneyReceipts = result.receipts.filter((r) => r.kind !== 'trade_in' && r.kind !== 'credit_applied');
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 text-xl">
          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-success text-success-foreground">
            <Check className="h-5 w-5" />
          </span>
          {isBooking ? 'Booking' : 'Sale'} {sale.number} saved
        </DialogTitle>
        <DialogDescription className="text-[15px]">
          {derived.customerById.get(sale.customerId)?.name}
          {scooterCount > 1 ? ` · ${scooterCount} scooters` : ''} · Total {rs(sale.total)} · Paid {rs(fin?.paid || 0)} · Still to pay {rs(fin?.balance || 0)}
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-4">
        <div>
          <p className="mb-2 text-[15px] font-medium">Print for the customer</p>
          <div className="grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => onPrint('invoice')}>
              <Printer className="h-4 w-4" /> {isBooking ? 'Booking receipt' : 'Sale invoice'}
            </Button>
            {!isBooking && hasUnit && (
              <Button variant="outline" onClick={() => onPrint('delivery')}>
                <Printer className="h-4 w-4" /> Delivery note
              </Button>
            )}
            {!isBooking && hasUnit && (
              <Button variant="outline" onClick={() => onPrint('warranty')}>
                <Printer className="h-4 w-4" /> {scooterCount > 1 ? `Warranty cards (${scooterCount})` : 'Warranty card'}
              </Button>
            )}
            {sale.plan && (
              <Button variant="outline" onClick={() => onPrint('schedule')}>
                <Printer className="h-4 w-4" /> Installment card
              </Button>
            )}
          </div>
        </div>
        {moneyReceipts.length > 0 && (
          <div className="space-y-2">
            <p className="text-[15px] font-medium">Payment receipt</p>
            {moneyReceipts.map((r) => (
              <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-2.5">
                <span>
                  {r.receiptNo} · <b className="tabular-nums">{rs(r.amount)}</b>
                </span>
                <span className="flex gap-1">
                  <Button variant="outline" size="sm" onClick={() => onPrintReceipt(r)}>
                    <Printer className="h-4 w-4" /> Print
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => onWhatsApp(r)}>
                    <MessageCircle className="h-4 w-4" /> WhatsApp
                  </Button>
                </span>
              </div>
            ))}
          </div>
        )}
        {sale.plan?.guarantor && (
          <AttachmentsPanel ownerType="guarantor" ownerId={sale.id} kinds={['cnic_front', 'cnic_back', 'document']} title={`Guarantor CNIC: ${sale.plan.guarantor.name}`} />
        )}
      </div>
      <DialogFooter className="gap-2">
        <Button variant="outline" onClick={onOpen}>
          Open this {isBooking ? 'booking' : 'sale'}
        </Button>
        <Button onClick={onNew}>
          <Plus className="h-4 w-4" /> Next sale
        </Button>
      </DialogFooter>
    </>
  );
}
