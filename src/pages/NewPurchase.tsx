import { useMemo, useRef, useState, type ClipboardEvent, type CSSProperties } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Bike, Download, Eye, FileSpreadsheet, Package, Plus, Printer, QrCode, Trash2, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useShowroom } from '@/contexts/useShowroom';
import { useWithWarnings } from '@/components/showroom/warningConfirmContext';
import { Field, IconChip, NumberInput, Page, PageHeader } from '@/components/showroom/common';
import { PaymentSplitsEditor, defaultSplit } from '@/components/showroom/PaymentSplitsEditor';
import { usePrintCtx } from '@/components/showroom/printing';
import { ModelFormDialog } from '@/components/showroom/stock/ModelFormDialog';
import { PartFormDialog } from '@/components/showroom/stock/PartDialogs';
import { QrStickerDialog } from '@/components/showroom/stock/QrStickerDialog';
import { SupplierQuickDialog } from '@/components/showroom/stock/SupplierQuickDialog';
import {
  blankRow,
  downloadStockInTemplate,
  gridColumns,
  importStockInFile,
  isBlankRow,
  rowKey,
  setCell,
  type UnitRowInput,
} from '@/components/showroom/stock/stockInImport';
import { fmtDate, normSerial, round2, rs, todayStr } from '@/lib/showroom/format';
import { printPurchaseInvoice } from '@/lib/showroom/print';
import { cn } from '@/lib/utils';
import type { ExtraCost, PaymentSplit, PurchaseInvoice, ScooterModel, ScooterUnit } from '@/types/showroom';

type ModelLine = { key: string; kind: 'model'; modelId: string; unitCost: number; rows: UnitRowInput[] };
type PartLine = { key: string; kind: 'part'; partId: string; qty: number; unitCost: number };
type Line = ModelLine | PartLine;

export default function NewPurchase() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { data, derived, accounts, settings, createPurchase, validatePurchase, fresh } = useShowroom();
  const withWarnings = useWithWarnings();
  const { ctx } = usePrintCtx();

  const [supplierId, setSupplierId] = useState(params.get('supplier') || '');
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState('');
  const [date, setDate] = useState(todayStr());
  const [paymentTerms, setPaymentTerms] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<Line[]>([]);
  const [extraCosts, setExtraCosts] = useState<ExtraCost[]>([]);
  const [spread, setSpread] = useState<'value' | 'equal'>('value');
  const [paidTo, setPaidTo] = useState<'supplier' | 'separately'>('supplier');
  const [extraAccountId, setExtraAccountId] = useState('');
  const [payNow, setPayNow] = useState(false);
  const [splits, setSplits] = useState<PaymentSplit[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [importErrors, setImportErrors] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<PurchaseInvoice | null>(null);
  const [stickers, setStickers] = useState<ScooterUnit[] | null>(null);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [addingModel, setAddingModel] = useState<string | null>(null);
  const [addingPart, setAddingPart] = useState<string | null>(null);
  const [moreInvoice, setMoreInvoice] = useState(false);
  const [moreNumbers, setMoreNumbers] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  // Sorted when the lists change, not on every key press in the invoice.
  const suppliers = useMemo(() => data.suppliers.filter((s) => !s.isDeleted && s.isActive !== false).sort((a, b) => a.name.localeCompare(b.name)), [data.suppliers]);
  const models = useMemo(
    () => data.models.filter((m) => !m.isDeleted && m.isActive !== false).sort((a, b) => `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`)),
    [data.models]
  );
  const parts = useMemo(() => data.parts.filter((p) => !p.isDeleted && p.isActive !== false).sort((a, b) => a.name.localeCompare(b.name)), [data.parts]);

  const modelLines = lines.filter((l): l is ModelLine => l.kind === 'model');
  const subtotal = round2(lines.reduce((t, l) => t + (l.kind === 'model' ? l.rows.length : l.qty) * (l.unitCost || 0), 0));
  const extraTotal = round2(extraCosts.reduce((t, x) => t + (Number(x.amount) || 0), 0));
  const invoiceTotal = round2(subtotal + (paidTo === 'supplier' ? extraTotal : 0));
  const scooterCount = modelLines.reduce((t, l) => t + l.rows.length, 0);
  const partQty = lines.reduce((t, l) => t + (l.kind === 'part' ? l.qty : 0), 0);

  // Each scooter's share of the extra costs (same method as the save).
  const shares = useMemo(() => {
    const costs: Array<{ key: string; cost: number }> = [];
    for (const l of modelLines) for (const r of l.rows) costs.push({ key: r.key, cost: l.unitCost || 0 });
    const totalCost = costs.reduce((t, c) => t + c.cost, 0);
    const out = new Map<string, number>();
    costs.forEach((c) => {
      const s = extraTotal <= 0 ? 0 : spread === 'equal' || totalCost <= 0 ? extraTotal / costs.length : (extraTotal * c.cost) / totalCost;
      out.set(c.key, round2(s));
    });
    return out;
  }, [modelLines, extraTotal, spread]);

  // Duplicate checks: against stock records and inside the grid.
  const existing = useMemo(() => {
    const live = data.units.filter((u) => !u.isDeleted);
    return { motors: new Set(live.map((u) => normSerial(u.motorNo))), chassis: new Set(live.map((u) => normSerial(u.chassisNo))) };
  }, [data.units]);
  const gridCounts = useMemo(() => {
    const motors = new Map<string, number>();
    const chassis = new Map<string, number>();
    for (const l of modelLines)
      for (const r of l.rows) {
        const m = normSerial(r.motorNo);
        const c = normSerial(r.chassisNo);
        if (m) motors.set(m, (motors.get(m) || 0) + 1);
        if (c) chassis.set(c, (chassis.get(c) || 0) + 1);
      }
    return { motors, chassis };
  }, [modelLines]);
  const dupMotor = (v: string) => {
    const n = normSerial(v);
    return !!n && (existing.motors.has(n) || (gridCounts.motors.get(n) || 0) > 1);
  };
  const dupChassis = (v: string) => {
    const n = normSerial(v);
    return !!n && (existing.chassis.has(n) || (gridCounts.chassis.get(n) || 0) > 1);
  };
  const dupCount = modelLines.reduce((t, l) => t + l.rows.filter((r) => dupMotor(r.motorNo) || dupChassis(r.chassisNo)).length, 0);

  // ---------------- line editing ----------------
  const updateLine = (key: string, fn: (l: Line) => Line) => setLines((ls) => ls.map((l) => (l.key === key ? fn(l) : l)));
  const addModelLine = (modelId?: string) => {
    const m = modelId ? derived.modelById.get(modelId) : undefined;
    setLines((ls) => [...ls, { key: rowKey(), kind: 'model', modelId: m?.id || '', unitCost: m?.defaultPurchasePrice || 0, rows: [blankRow(m)] }]);
  };
  const addPartLine = (partId?: string) => {
    const p = partId ? derived.partById.get(partId) : undefined;
    setLines((ls) => [...ls, { key: rowKey(), kind: 'part', partId: p?.id || '', qty: 1, unitCost: p?.unitCost || 0 }]);
  };
  const setModel = (key: string, modelId: string) => {
    const m = derived.modelById.get(modelId);
    updateLine(key, (l) => {
      if (l.kind !== 'model') return l;
      const count = Math.max(1, m?.batteriesPerScooter || 1);
      return {
        ...l,
        modelId,
        unitCost: l.unitCost || m?.defaultPurchasePrice || 0,
        rows: l.rows.map((r) => ({
          ...r,
          batterySerials: Array.from({ length: Math.max(count, r.batterySerials.filter(Boolean).length) }, (_, i) => r.batterySerials[i] || ''),
          color: r.color || (m?.colors.length === 1 ? m.colors[0] : ''),
        })),
      };
    });
  };
  const setQty = (key: string, qty: number) =>
    updateLine(key, (l) => {
      if (l.kind !== 'model') return { ...l, qty };
      const n = Math.max(0, Math.min(200, Math.floor(qty)));
      const m = derived.modelById.get(l.modelId);
      if (n >= l.rows.length) return { ...l, rows: [...l.rows, ...Array.from({ length: n - l.rows.length }, () => blankRow(m))] };
      return { ...l, rows: l.rows.slice(0, n) };
    });
  const setRow = (key: string, idx: number, patch: Partial<UnitRowInput>) =>
    updateLine(key, (l) => (l.kind === 'model' ? { ...l, rows: l.rows.map((r, i) => (i === idx ? { ...r, ...patch } : r)) } : l));

  /** Pasting cells copied from Excel fills the grid from the cell pasted into. */
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, line: ModelLine, rowIdx: number, col: string) => {
    const text = e.clipboardData.getData('text');
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return;
    e.preventDefault();
    const m = derived.modelById.get(line.modelId);
    const cols = gridColumns(Math.max(1, m?.batteriesPerScooter || 1));
    const start = cols.indexOf(col);
    const pasted = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((r) => r.split('\t'));
    // A long number Excel shows as "1.23457E+14" is copied that way: the real digits are gone.
    if (pasted.some((cells) => cells.some((c) => /^\s*\d+(\.\d+)?E\+\d+\s*$/i.test(c)))) {
      toast.error('Some numbers were copied from Excel as "1.23E+14". In Excel, set those columns to Text, type the numbers again, then copy.', { duration: 10000 });
    }
    updateLine(line.key, (l) => {
      if (l.kind !== 'model') return l;
      const rows = [...l.rows];
      pasted.forEach((cells, i) => {
        const at = rowIdx + i;
        if (!rows[at]) rows[at] = blankRow(m);
        cells.forEach((cell, j) => {
          const c = cols[start + j];
          if (c) rows[at] = setCell(rows[at], c, cell);
        });
      });
      return { ...l, rows };
    });
    toast.success(`Pasted ${pasted.length} row(s)`);
  };

  // ---------------- Excel import ----------------
  const onImport = async (file: File | undefined) => {
    if (!file) return;
    try {
      const taken = { motors: new Set(gridCounts.motors.keys()), chassis: new Set(gridCounts.chassis.keys()) };
      const { groups, errors: errs, count } = await importStockInFile(file, models, data.units.filter((u) => !u.isDeleted), taken);
      if (errs.length) {
        setImportErrors(errs);
        return;
      }
      setLines((ls) => {
        const next = ls.map((l) => (l.kind === 'model' ? { ...l, rows: l.rows.filter((r) => !isBlankRow(r)) } : l));
        for (const g of groups) {
          const same = next.find((l): l is ModelLine => l.kind === 'model' && l.modelId === g.modelId && l.unitCost === g.unitCost);
          if (same) same.rows = [...same.rows, ...g.rows];
          else next.push({ key: rowKey(), kind: 'model', modelId: g.modelId, unitCost: g.unitCost, rows: g.rows });
        }
        return next.filter((l) => l.kind === 'part' || l.rows.length > 0 || !l.modelId);
      });
      toast.success(`${count} scooter(s) added from ${file.name}`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  // ---------------- save ----------------
  const buildInput = () => ({
    supplierId,
    supplierInvoiceNo,
    date,
    paymentTerms,
    dueDate: dueDate || undefined,
    notes,
    lines: lines.map((l) =>
      l.kind === 'part'
        ? { kind: 'part' as const, partId: l.partId, qty: l.qty, unitCost: l.unitCost }
        : {
            kind: 'model' as const,
            modelId: l.modelId,
            qty: l.rows.length,
            unitCost: l.unitCost,
            units: l.rows.map((r) => ({
              motorNo: r.motorNo,
              chassisNo: r.chassisNo,
              batterySerials: r.batterySerials,
              controllerSerial: r.controllerSerial,
              chargerSerial: r.chargerSerial,
              keyNo: r.keyNo,
              color: r.color,
              year: Number(r.year),
              salePrice: r.salePrice,
            })),
          }
    ),
    extraCosts: extraCosts.filter((x) => Number(x.amount) > 0),
    extraCostsPaidTo: paidTo,
    extraCostsAccountId: paidTo === 'separately' ? extraAccountId : undefined,
    spread,
    payNow: payNow ? { splits } : undefined,
  });

  // The same supplier bill entered twice would add its stock and what we owe twice.
  const billNo = supplierInvoiceNo.trim().toLowerCase();
  const sameBill = useMemo(
    () =>
      billNo && supplierId
        ? data.purchase_invoices.find(
            (p) => !p.isDeleted && p.status !== 'cancelled' && p.supplierId === supplierId && (p.supplierInvoiceNo || '').trim().toLowerCase() === billNo
          )
        : undefined,
    [data.purchase_invoices, supplierId, billNo]
  );
  const sameBillOk = useRef('');

  const save = async () => {
    const input = buildInput();
    const errs = validatePurchase(input);
    setErrors(errs);
    if (errs.length) {
      toast.error(`${errs.length} problem(s) to fix before saving`);
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (sameBill && sameBillOk.current !== `${supplierId}:${billNo}`) {
      sameBillOk.current = `${supplierId}:${billNo}`;
      toast.warning(`Supplier's bill no. ${supplierInvoiceNo.trim()} is already entered (${sameBill.number}, ${fmtDate(sameBill.date)}). If this really is another bill, press Save again.`, { duration: 10000 });
      return;
    }
    setBusy(true);
    try {
      const inv = await withWarnings((confirmed) => createPurchase({ ...input, confirmed }));
      if (!inv) return;
      toast.success(`Stock ${inv.number} saved: ${scooterCount} scooter(s) added`);
      setDone(inv);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const reset = () => {
    setDone(null);
    setSupplierInvoiceNo('');
    setPaymentTerms('');
    setDueDate('');
    setNotes('');
    setLines([]);
    setExtraCosts([]);
    setPayNow(false);
    setSplits([]);
    setErrors([]);
    setMoreInvoice(false);
  };

  const newUnits = (inv: PurchaseInvoice) => fresh().data.units.filter((u) => u.purchaseInvoiceId === inv.id && !u.isDeleted);

  return (
    <Page>
      <PageHeader
        title="Add stock"
        icon={<Package className="h-5 w-5" />}
        actions={
          <Button variant="ghost" onClick={() => navigate('/purchases')}>
            <ArrowLeft className="h-4 w-4" /> All purchases
          </Button>
        }
      />

      {errors.length > 0 && (
        <Alert variant="destructive" className="mb-4">
          <AlertTriangle className="h-4 w-4" />
          <AlertTitle>Fix these before saving</AlertTitle>
          <AlertDescription>
            <ul className="ml-4 list-disc text-sm">
              {errors.slice(0, 20).map((e, i) => (
                <li key={i}>{e}</li>
              ))}
              {errors.length > 20 && <li>... and {errors.length - 20} more</li>}
            </ul>
          </AlertDescription>
        </Alert>
      )}

      {/* 1. Supplier and invoice */}
      <Card className="mb-4">
        <CardHeader className="pb-3">
          <CardTitle className="text-lg">1. Supplier and bill</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Supplier" required className="lg:col-span-2">
            <div className="flex gap-2">
              <Select value={supplierId} onValueChange={setSupplierId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose supplier" />
                </SelectTrigger>
                <SelectContent>
                  {suppliers.map((s) => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name}
                      {s.company ? ` (${s.company})` : ''}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" variant="outline" size="icon" onClick={() => setAddingSupplier(true)} title="New supplier">
                <Plus className="h-4 w-4" />
              </Button>
            </div>
            {supplierId && (
              <p className="text-xs text-muted-foreground">Current balance: we owe {rs(Math.max(0, derived.supplierBalance.get(supplierId) || 0))}</p>
            )}
          </Field>
          <Field
            label="Supplier's bill no."
            hint={sameBill ? <span className="text-warning">Already entered as {sameBill.number} on {fmtDate(sameBill.date)}.</span> : undefined}
          >
            <Input value={supplierInvoiceNo} onChange={(e) => setSupplierInvoiceNo(e.target.value)} placeholder="Optional" />
          </Field>
          <Field label="Bill date" required>
            <Input type="date" value={date} max={todayStr()} onChange={(e) => setDate(e.target.value)} />
          </Field>
          {moreInvoice || paymentTerms || dueDate || notes ? (
            <>
              <Field label="Payment terms">
                <Input value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="e.g. 30 days, cash on delivery" />
              </Field>
              <Field label="Pay the supplier by">
                <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </Field>
              <Field label="Notes" className="lg:col-span-2">
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
            </>
          ) : (
            <button type="button" className="justify-self-start text-sm font-medium text-primary hover:underline sm:col-span-2 lg:col-span-4" onClick={() => setMoreInvoice(true)}>
              + More details
            </button>
          )}
        </CardContent>
      </Card>

      {/* 2-3. Lines and scooter grid */}
      <Card className="mb-4">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2 pb-3">
          <CardTitle className="text-lg">2. What came in</CardTitle>
          <div className="flex flex-wrap gap-2">
            <input ref={fileRef} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void onImport(e.target.files?.[0])} />
            {lines.length > 0 && (
              <>
                <Button variant="ghost" className="text-muted-foreground" onClick={() => void downloadStockInTemplate(models)}>
                  <Download className="h-4 w-4" /> Template
                </Button>
                <Button variant="outline" onClick={() => fileRef.current?.click()}>
                  <FileSpreadsheet className="h-4 w-4" /> Import Excel
                </Button>
                <Button variant="outline" onClick={() => addPartLine()}>
                  <Wrench className="h-4 w-4" /> Add parts
                </Button>
                <Button onClick={() => addModelLine()}>
                  <Bike className="h-4 w-4" /> Add scooters
                </Button>
              </>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {lines.length === 0 && (
            // Three ways to fill the bill: type the scooters, bring them all from Excel, or add parts.
            <div className="grid gap-3 md:grid-cols-3">
              <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/[0.03] p-5">
                <IconChip className="h-11 w-11 rounded-xl">
                  <Bike />
                </IconChip>
                <div>
                  <p className="text-[15.5px] font-semibold">Type the scooters</p>
                  <p className="mt-0.5 text-[13.5px] text-muted-foreground">Choose the model, then each chassis, motor and battery number.</p>
                </div>
                <Button className="mt-auto" onClick={() => addModelLine()}>
                  <Bike className="h-4 w-4" /> Add scooters
                </Button>
              </div>
              <div className="flex flex-col gap-3 rounded-xl border bg-card p-5">
                <IconChip tone="good" className="h-11 w-11 rounded-xl">
                  <FileSpreadsheet />
                </IconChip>
                <div>
                  <p className="text-[15.5px] font-semibold">Import from Excel</p>
                  <p className="mt-0.5 text-[13.5px] text-muted-foreground">Fill every scooter at once from the Excel template.</p>
                </div>
                <div className="mt-auto flex flex-wrap gap-2">
                  <Button variant="outline" className="flex-1" onClick={() => fileRef.current?.click()}>
                    <FileSpreadsheet className="h-4 w-4" /> Choose file
                  </Button>
                  <Button variant="ghost" className="text-muted-foreground" onClick={() => void downloadStockInTemplate(models)}>
                    <Download className="h-4 w-4" /> Template
                  </Button>
                </div>
              </div>
              <div className="flex flex-col gap-3 rounded-xl border bg-card p-5">
                <IconChip tone="warn" className="h-11 w-11 rounded-xl">
                  <Wrench />
                </IconChip>
                <div>
                  <p className="text-[15.5px] font-semibold">Add parts</p>
                  <p className="mt-0.5 text-[13.5px] text-muted-foreground">Chargers, tyres, helmets and other parts.</p>
                </div>
                <Button variant="outline" className="mt-auto" onClick={() => addPartLine()}>
                  <Wrench className="h-4 w-4" /> Add parts
                </Button>
              </div>
            </div>
          )}
          {lines.map((l, li) =>
            l.kind === 'model' ? (
              <ScooterLineCard
                key={l.key}
                index={li}
                line={l}
                models={models}
                colours={settings.colors}
                shares={shares}
                dupMotor={dupMotor}
                dupChassis={dupChassis}
                moreNumbers={moreNumbers}
                onMoreNumbers={() => setMoreNumbers((v) => !v)}
                onModel={(id) => setModel(l.key, id)}
                onQty={(n) => setQty(l.key, n)}
                onCost={(n) => updateLine(l.key, (x) => ({ ...x, unitCost: n }))}
                onRow={(i, patch) => setRow(l.key, i, patch)}
                onRemoveRow={(i) => updateLine(l.key, (x) => (x.kind === 'model' ? { ...x, rows: x.rows.filter((_, j) => j !== i) } : x))}
                onRemove={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                onPaste={(e, i, col) => onPaste(e, l, i, col)}
                onNewModel={() => setAddingModel(l.key)}
              />
            ) : (
              <div key={l.key} className="grid items-end gap-2 rounded-lg border p-3 sm:grid-cols-[1fr_100px_140px_140px_auto]">
                <Field label="Part">
                  <div className="flex gap-2">
                    <Select
                      value={l.partId}
                      onValueChange={(v) => updateLine(l.key, (x) => (x.kind === 'part' ? { ...x, partId: v, unitCost: x.unitCost || derived.partById.get(v)?.unitCost || 0 } : x))}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Choose part" />
                      </SelectTrigger>
                      <SelectContent>
                        {parts.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name} ({p.sku}) · {derived.partQty.get(p.id) || 0} in stock
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button type="button" variant="outline" size="icon" title="New part" onClick={() => setAddingPart(l.key)}>
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                </Field>
                <Field label="How many">
                  <NumberInput value={l.qty} onChange={(n) => updateLine(l.key, (x) => (x.kind === 'part' ? { ...x, qty: n } : x))} min={1} />
                </Field>
                <Field label="Cost of one (Rs)">
                  <NumberInput value={l.unitCost} onChange={(n) => updateLine(l.key, (x) => ({ ...x, unitCost: n }))} min={0} />
                </Field>
                <div className="pb-2 text-right text-sm font-semibold tabular-nums">{rs(l.qty * l.unitCost)}</div>
                <Button variant="ghost" size="icon" onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} title="Remove line">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            )
          )}
          {dupCount > 0 && (
            <p className="flex items-center gap-1.5 text-sm text-destructive">
              <AlertTriangle className="h-4 w-4" /> {dupCount} row(s) have a motor or chassis number that already exists or repeats (marked red).
            </p>
          )}
        </CardContent>
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* 4. Extra costs */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between pb-3">
            <CardTitle className="text-lg">3. Extra costs</CardTitle>
            <Button variant="outline" size="sm" onClick={() => setExtraCosts((x) => [...x, { label: x.length ? 'Loading' : 'Freight', amount: 0 }])}>
              <Plus className="h-4 w-4" /> Add a cost
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {extraCosts.length === 0 && <p className="text-[15px] text-muted-foreground">Freight, loading or other costs (optional). They are shared over the scooters.</p>}
            {extraCosts.map((x, i) => (
              <div key={i} className="grid grid-cols-[1fr_140px_36px] gap-2">
                <Input value={x.label} onChange={(e) => setExtraCosts((list) => list.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)))} placeholder="Label" />
                <NumberInput value={x.amount || ''} onChange={(n) => setExtraCosts((list) => list.map((y, j) => (j === i ? { ...y, amount: n } : y)))} min={0} placeholder="Amount" />
                <Button variant="ghost" size="icon" onClick={() => setExtraCosts((list) => list.filter((_, j) => j !== i))}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {extraTotal > 0 && (
              <>
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">Spread over the scooters</p>
                  <RadioGroup value={spread} onValueChange={(v) => setSpread(v as 'value' | 'equal')} className="flex gap-4">
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="value" /> By cost (dearer scooter takes more)
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="equal" /> Equally
                    </label>
                  </RadioGroup>
                </div>
                <div className="space-y-1.5">
                  <p className="text-xs font-medium">Who was paid</p>
                  <RadioGroup value={paidTo} onValueChange={(v) => setPaidTo(v as 'supplier' | 'separately')} className="space-y-1">
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="supplier" /> On the supplier's bill
                    </label>
                    <label className="flex items-center gap-2 text-sm">
                      <RadioGroupItem value="separately" /> Paid separately now (transporter, labour)
                    </label>
                  </RadioGroup>
                  {paidTo === 'separately' && (
                    <Select value={extraAccountId} onValueChange={setExtraAccountId}>
                      <SelectTrigger className="w-60">
                        <SelectValue placeholder="Paid from account" />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
                {scooterCount > 0 && (
                  <p className="text-xs text-muted-foreground">
                    {spread === 'equal' ? `${rs(extraTotal / scooterCount)} per scooter` : 'Shown in each row.'}
                  </p>
                )}
              </>
            )}
          </CardContent>
        </Card>

        {/* 5-6. Totals and payment */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-lg">4. Total and payment</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1 text-sm">
              <div className="flex justify-between">
                <span>
                  {scooterCount} scooter(s){partQty ? `, ${partQty} part(s)` : ''}
                </span>
                <span className="tabular-nums">{rs(subtotal)}</span>
              </div>
              {extraTotal > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>Extra costs {paidTo === 'separately' ? '(paid separately, not on bill)' : ''}</span>
                  <span className="tabular-nums">{rs(extraTotal)}</span>
                </div>
              )}
              <div className="flex justify-between border-t pt-2 text-base font-bold">
                <span>Total bill</span>
                <span className="tabular-nums">{rs(invoiceTotal)}</span>
              </div>
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={payNow}
                onCheckedChange={(v) => {
                  setPayNow(!!v);
                  if (v && !splits.length) setSplits([defaultSplit(accounts, 0)]);
                }}
              />
              Pay the supplier now
            </label>
            {payNow && <PaymentSplitsEditor value={splits} onChange={setSplits} target={invoiceTotal} compact moneyOut />}
            <Button className="h-14 w-full text-[17px] font-bold" onClick={() => void save()} disabled={busy || !lines.length}>
              Save {scooterCount ? `${scooterCount} scooter${scooterCount === 1 ? '' : 's'}` : 'stock'}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Import errors */}
      <Dialog open={!!importErrors} onOpenChange={(o) => !o && setImportErrors(null)}>
        <DialogContent className="max-h-[85vh] max-w-2xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>The file has {importErrors?.length} problem(s)</DialogTitle>
            <DialogDescription>Nothing was added. Fix these in Excel and import again.</DialogDescription>
          </DialogHeader>
          <ul className="ml-4 list-disc space-y-1 text-sm">
            {importErrors?.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button onClick={() => setImportErrors(null)}>OK</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Saved */}
      <Dialog open={!!done} onOpenChange={(o) => !o && reset()}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stock {done?.number} saved</DialogTitle>
            <DialogDescription>
              {done && `${done.lines.filter((l) => l.kind === 'model').reduce((t, l) => t + l.qty, 0)} scooter(s) now in stock. Total ${rs(done.total)}.`}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button variant="outline" onClick={() => done && printPurchaseInvoice({ ...ctx, ...fresh() }, done)}>
              <Printer className="mr-1.5 h-4 w-4" /> Print invoice
            </Button>
            <Button variant="outline" disabled={!done || !newUnits(done).length} onClick={() => done && setStickers(newUnits(done))}>
              <QrCode className="mr-1.5 h-4 w-4" /> QR stickers
            </Button>
            <Button variant="outline" onClick={() => done && navigate(`/purchases/${done.id}`)}>
              <Eye className="mr-1.5 h-4 w-4" /> View invoice
            </Button>
            <Button onClick={reset}>
              <Plus className="h-4 w-4" /> Add more stock
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <QrStickerDialog units={stickers || []} open={!!stickers} onOpenChange={(o) => !o && setStickers(null)} />
      <SupplierQuickDialog open={addingSupplier} onOpenChange={setAddingSupplier} onSaved={(s) => setSupplierId(s.id)} />
      <ModelFormDialog
        open={!!addingModel}
        onOpenChange={(o) => !o && setAddingModel(null)}
        onSaved={(m) => {
          if (addingModel) setModel(addingModel, m.id);
        }}
      />
      <PartFormDialog
        open={!!addingPart}
        onOpenChange={(o) => !o && setAddingPart(null)}
        onSaved={(p) => {
          if (addingPart) updateLine(addingPart, (x) => (x.kind === 'part' ? { ...x, partId: p.id, unitCost: x.unitCost || p.unitCost } : x));
        }}
      />
    </Page>
  );
}

function ScooterLineCard({
  index,
  line,
  models,
  colours,
  shares,
  dupMotor,
  dupChassis,
  moreNumbers,
  onMoreNumbers,
  onModel,
  onQty,
  onCost,
  onRow,
  onRemoveRow,
  onRemove,
  onPaste,
  onNewModel,
}: {
  index: number;
  line: ModelLine;
  models: ScooterModel[];
  colours: string[];
  shares: Map<string, number>;
  dupMotor: (v: string) => boolean;
  dupChassis: (v: string) => boolean;
  moreNumbers: boolean;
  onMoreNumbers: () => void;
  onModel: (id: string) => void;
  onQty: (n: number) => void;
  onCost: (n: number) => void;
  onRow: (i: number, patch: Partial<UnitRowInput>) => void;
  onRemoveRow: (i: number) => void;
  onRemove: () => void;
  onPaste: (e: ClipboardEvent<HTMLInputElement>, i: number, col: string) => void;
  onNewModel: () => void;
}) {
  const model = models.find((m) => m.id === line.modelId);
  const batteries = Math.max(1, model?.batteriesPerScooter || 1, ...line.rows.map((r) => r.batterySerials.length));
  const colourList = model?.colors.length ? model.colors : colours;
  const cell = 'h-9 text-sm md:text-sm';
  const serial = cn(cell, 'font-mono uppercase placeholder:font-sans placeholder:normal-case');
  const thisYear = new Date().getFullYear();
  const anyShare = line.rows.some((r) => (shares.get(r.key) || 0) > 0);
  // Controller, charger and key numbers are optional: their columns show on request or once filled.
  const showOptional = moreNumbers || line.rows.some((r) => r.controllerSerial || r.chargerSerial || r.keyNo);
  // Serial numbers get the most room; colour, year and price stay narrow.
  const cols = `repeat(${2 + batteries}, minmax(0, 1.25fr)) minmax(0, 1fr) 84px minmax(0, 1fr)`;

  return (
    <div className="rounded-lg border">
      <div className="grid items-end gap-2 border-b bg-muted/30 p-3 sm:grid-cols-[1fr_100px_150px_auto_auto]">
        <Field label={`Scooter model${index ? ` (line ${index + 1})` : ''}`}>
          <div className="flex gap-2">
            <Select value={line.modelId} onValueChange={onModel}>
              <SelectTrigger>
                <SelectValue placeholder="Choose model" />
              </SelectTrigger>
              <SelectContent>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.brand} {m.name}
                    {m.batteriesPerScooter > 1 ? ` (${m.batteriesPerScooter} batteries)` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button type="button" variant="outline" size="icon" title="New model" onClick={onNewModel}>
              <Plus className="h-4 w-4" />
            </Button>
          </div>
        </Field>
        <Field label="How many">
          <NumberInput value={line.rows.length} onChange={onQty} min={0} step={1} />
        </Field>
        <Field label="Cost of one (Rs)">
          <NumberInput value={line.unitCost} onChange={onCost} min={0} />
        </Field>
        <div className="pb-2 text-right text-sm font-semibold tabular-nums">{rs(line.rows.length * (line.unitCost || 0))}</div>
        <Button variant="ghost" size="icon" onClick={onRemove} title="Remove line">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      {line.rows.length > 0 && (
        <div className="space-y-2 p-3">
          {/* A grid that shrinks to the card, so the page never needs a sideways scroll. Controller,
              charger and key numbers go on a second line under each scooter instead of more columns. */}
          <div className="hidden gap-2 px-1 text-[13px] font-medium text-muted-foreground lg:flex">
            <span className="w-6 shrink-0">#</span>
            <div className="grid min-w-0 flex-1 gap-2" style={{ gridTemplateColumns: cols }}>
              <span>Motor no. *</span>
              <span>Chassis no. *</span>
              {Array.from({ length: batteries }, (_, b) => (
                <span key={b}>Battery {batteries > 1 ? b + 1 : ''} *</span>
              ))}
              <span>Colour *</span>
              <span>Year *</span>
              <span>Sale price</span>
            </div>
            <span className="w-8 shrink-0" />
          </div>
          {line.rows.map((r, i) => (
            <div key={r.key} className="rounded-lg border bg-card p-2">
              <div className="flex items-start gap-2">
                <span className="flex h-9 w-6 shrink-0 items-center justify-center text-[13px] font-semibold text-muted-foreground">{i + 1}</span>
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-2 lg:[grid-template-columns:var(--cols)]" style={{ '--cols': cols } as CSSProperties}>
                  <Input
                    className={cn(serial, dupMotor(r.motorNo) && 'border-destructive bg-destructive/10')}
                    placeholder="Motor no."
                    value={r.motorNo}
                    onChange={(e) => onRow(i, { motorNo: e.target.value })}
                    onPaste={(e) => onPaste(e, i, 'motorNo')}
                    title={dupMotor(r.motorNo) ? 'Already exists or repeated' : undefined}
                  />
                  <Input
                    className={cn(serial, dupChassis(r.chassisNo) && 'border-destructive bg-destructive/10')}
                    placeholder="Chassis no."
                    value={r.chassisNo}
                    onChange={(e) => onRow(i, { chassisNo: e.target.value })}
                    onPaste={(e) => onPaste(e, i, 'chassisNo')}
                    title={dupChassis(r.chassisNo) ? 'Already exists or repeated' : undefined}
                  />
                  {Array.from({ length: batteries }, (_, b) => (
                    <Input
                      key={b}
                      className={serial}
                      placeholder={`Battery${batteries > 1 ? ` ${b + 1}` : ''}`}
                      value={r.batterySerials[b] || ''}
                      onChange={(e) => {
                        const next = [...r.batterySerials];
                        next[b] = e.target.value;
                        onRow(i, { batterySerials: next });
                      }}
                      onPaste={(e) => onPaste(e, i, `battery${b}`)}
                    />
                  ))}
                  {model?.colors.length ? (
                    <Select value={r.color} onValueChange={(v) => onRow(i, { color: v })}>
                      <SelectTrigger className={cn(cell, !r.color && 'border-warning')}>
                        <SelectValue placeholder="Colour" />
                      </SelectTrigger>
                      <SelectContent>
                        {colourList.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input className={cell} list="stockin-colours" placeholder="Colour" value={r.color} onChange={(e) => onRow(i, { color: e.target.value })} onPaste={(e) => onPaste(e, i, 'color')} />
                  )}
                  <Input
                    className={cn(cell, (r.year < 2000 || r.year > thisYear + 1) && 'border-destructive')}
                    type="number"
                    placeholder="Year"
                    value={r.year || ''}
                    onChange={(e) => onRow(i, { year: Number(e.target.value) })}
                    onPaste={(e) => onPaste(e, i, 'year')}
                  />
                  <Input
                    className={cell}
                    type="number"
                    placeholder={model ? String(model.salePrice) : 'Sale price'}
                    value={r.salePrice ?? ''}
                    onChange={(e) => onRow(i, { salePrice: e.target.value === '' ? undefined : Number(e.target.value) })}
                    onPaste={(e) => onPaste(e, i, 'salePrice')}
                  />
                </div>
                <Button variant="ghost" size="icon" className="h-9 w-8 shrink-0 text-muted-foreground hover:text-destructive" onClick={() => onRemoveRow(i)} title="Remove row">
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
              {(showOptional || (shares.get(r.key) || 0) > 0) && (
                <div className="mt-2 flex flex-wrap items-center gap-2 pl-8 pr-10">
                  {showOptional && (
                    <div className="grid min-w-0 flex-1 grid-cols-1 gap-2 sm:grid-cols-3">
                      <Input className={serial} placeholder="Controller no." value={r.controllerSerial} onChange={(e) => onRow(i, { controllerSerial: e.target.value })} onPaste={(e) => onPaste(e, i, 'controllerSerial')} />
                      <Input className={serial} placeholder="Charger no." value={r.chargerSerial} onChange={(e) => onRow(i, { chargerSerial: e.target.value })} onPaste={(e) => onPaste(e, i, 'chargerSerial')} />
                      <Input className={cell} placeholder="Key no." value={r.keyNo} onChange={(e) => onRow(i, { keyNo: e.target.value })} onPaste={(e) => onPaste(e, i, 'keyNo')} />
                    </div>
                  )}
                  {anyShare && (
                    <span className="ml-auto whitespace-nowrap text-[13px] text-muted-foreground">
                      Extra cost <span className="font-semibold text-foreground tabular-nums">{rs(shares.get(r.key) || 0)}</span>
                    </span>
                  )}
                </div>
              )}
            </div>
          ))}
          <datalist id="stockin-colours">
            {colours.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
          {!line.rows.some((r) => r.controllerSerial || r.chargerSerial || r.keyNo) && (
            <Button type="button" variant="link" size="sm" className="h-auto px-1" onClick={onMoreNumbers}>
              {moreNumbers ? 'Hide controller, charger and key numbers' : '+ Controller, charger and key numbers'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
