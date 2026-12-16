import { useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Bike, Boxes, CalendarClock, CalendarPlus, HandCoins, Pencil, Plus, QrCode, Search, ShoppingCart, SlidersHorizontal, Trash2, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import { ALL_BRANCHES, BranchSelect, EmptyState, IconChip, Page, PageHeader, StatTile, UnitStatusBadge, inBranch } from '@/components/showroom/common';
import { ModelFormDialog } from '@/components/showroom/stock/ModelFormDialog';
import { AdjustStockDialog, PartFormDialog } from '@/components/showroom/stock/PartDialogs';
import { QrStickerDialog } from '@/components/showroom/stock/QrStickerDialog';
import { UnitEditDialog } from '@/components/showroom/stock/UnitEditDialog';
import { UNIT_STATUS_LABEL, unitStatusOf } from '@/lib/showroom/derive';
import { cmpName, cmpText, normSerial, num, rs } from '@/lib/showroom/format';
import { daysInStock } from '@/components/showroom/stock/stockUtils';
import { cn } from '@/lib/utils';
import type { Part, ScooterModel, ScooterUnit, UnitStatus } from '@/types/showroom';
import { useShowMore } from '@/components/showroom/showMore';

const ANY = '__any__';
type Tab = 'scooters' | 'models' | 'parts';

export default function Stock() {
  const [params, setParams] = useSearchParams();
  const { can } = useAuth();
  const navigate = useNavigate();
  const tab = (params.get('tab') as Tab) || 'scooters';
  const setTab = (t: string) => {
    const next = new URLSearchParams(params);
    next.set('tab', t);
    setParams(next, { replace: true });
  };

  return (
    <Page>
      <PageHeader
        title="Stock"
        icon={<Bike className="h-5 w-5" />}
        actions={
          can.purchase && (
            <Button onClick={() => navigate('/purchases/new')}>
              <Plus className="h-4 w-4" /> Add stock
            </Button>
          )
        }
      />
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="scooters">Scooters</TabsTrigger>
          <TabsTrigger value="parts">Parts & accessories</TabsTrigger>
          <TabsTrigger value="models">Models</TabsTrigger>
        </TabsList>
        <TabsContent value="scooters">
          <ScootersTab />
        </TabsContent>
        <TabsContent value="models">
          <ModelsTab />
        </TabsContent>
        <TabsContent value="parts">
          <PartsTab />
        </TabsContent>
      </Tabs>
    </Page>
  );
}

// ------------------------------------------------------------------
// Scooters
// ------------------------------------------------------------------

function ScootersTab() {
  const { data, derived, settings } = useShowroom();
  const { can } = useAuth();
  const navigate = useNavigate();
  const [status, setStatus] = useState<UnitStatus | typeof ANY>('in_stock');
  const [modelId, setModelId] = useState(ANY);
  const [colour, setColour] = useState(ANY);
  const [condition, setCondition] = useState(ANY);
  const [branch, setBranch] = useState(ALL_BRANCHES);
  const [aging, setAging] = useState(false);
  const [showFilters, setShowFilters] = useState(false);
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<ScooterUnit | null>(null);
  const [stickers, setStickers] = useState<ScooterUnit[] | null>(null);
  const today = derived.today;

  const units = useMemo(() => data.units.filter((u) => !u.isDeleted), [data.units]);
  const inStock = units.filter((u) => u.status === 'in_stock');
  const stockValue = inStock.reduce((t, u) => t + (derived.unitCost.get(u.id)?.total || 0), 0);
  const booked = units.filter((u) => u.status === 'booked').length;
  const soldDue = units.filter((u) => unitStatusOf(u, derived) === 'sold_due').length;
  const usedInStock = inStock.filter((u) => u.condition === 'used').length;
  const agedCount = inStock.filter((u) => daysInStock(u, today) > settings.agingDays).length;

  const colours = useMemo(() => Array.from(new Set(units.map((u) => u.color))).sort(), [units]);
  const models = useMemo(() => data.models.filter((m) => !m.isDeleted).sort((a, b) => `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`)), [data.models]);

  const rows = useMemo(() => {
    const t = normSerial(q);
    return units
      .filter((u) => status === ANY || unitStatusOf(u, derived) === status)
      .filter((u) => modelId === ANY || u.modelId === modelId)
      .filter((u) => colour === ANY || u.color === colour)
      .filter((u) => condition === ANY || u.condition === condition)
      .filter((u) => inBranch(u.branchId, branch))
      .filter((u) => !aging || (u.status === 'in_stock' && daysInStock(u, today) > settings.agingDays))
      .filter((u) => !t || u.chassisNo.includes(t) || u.motorNo.includes(t) || u.batterySerials.some((b) => b.includes(t)) || (u.keyNo || '').toUpperCase().includes(t))
      .sort((a, b) => cmpText(b.stockInDate, a.stockInDate) || cmpName(a.chassisNo, b.chassisNo));
  }, [units, status, modelId, colour, condition, branch, aging, q, derived, today, settings.agingDays]);

  const allSelected = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const selectedUnits = units.filter((u) => selected.has(u.id));

  const { visible, more } = useShowMore(rows);
  const extraFilters = (colour !== ANY ? 1 : 0) + (condition !== ANY ? 1 : 0) + (branch !== ALL_BRANCHES ? 1 : 0) + (aging ? 1 : 0);
  const clearFilters = () => {
    setStatus('in_stock');
    setModelId(ANY);
    setColour(ANY);
    setCondition(ANY);
    setBranch(ALL_BRANCHES);
    setAging(false);
    setQ('');
  };
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Ready to sell" icon={<Bike />} value={inStock.length} hint={`Cost value ${rs(stockValue)}`} tone="primary" onClick={() => setStatus('in_stock')} />
        <StatTile label="Booked for customers" icon={<CalendarClock />} value={booked} tone="warn" onClick={() => setStatus('booked')} />
        <StatTile label="Sold, money still due" icon={<HandCoins />} value={soldDue} tone="bad" onClick={() => setStatus('sold_due')} />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[240px] flex-1 md:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search chassis, motor or battery no." value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={status} onValueChange={(v) => setStatus(v as UnitStatus)}>
          <SelectTrigger className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All scooters</SelectItem>
            {(Object.keys(UNIT_STATUS_LABEL) as UnitStatus[]).map((s) => (
              <SelectItem key={s} value={s}>
                {UNIT_STATUS_LABEL[s]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={modelId} onValueChange={setModelId}>
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All models</SelectItem>
            {models.map((m) => (
              <SelectItem key={m.id} value={m.id}>
                {m.brand} {m.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant={showFilters || extraFilters ? 'secondary' : 'outline'} onClick={() => setShowFilters((v) => !v)}>
          <SlidersHorizontal className="h-4 w-4" /> More filters{extraFilters ? ` (${extraFilters})` : ''}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          {selected.size > 0 && (
            <Button variant="outline" onClick={() => setStickers(selectedUnits)}>
              <QrCode className="h-4 w-4" /> Print QR stickers ({selected.size})
            </Button>
          )}
        </div>
      </div>

      {showFilters && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/30 p-3">
          <Select value={colour} onValueChange={setColour}>
            <SelectTrigger className="w-40 bg-card">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>All colours</SelectItem>
              {colours.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={condition} onValueChange={setCondition}>
            <SelectTrigger className="w-40 bg-card">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY}>New & used</SelectItem>
              <SelectItem value="new">New only</SelectItem>
              <SelectItem value="used">Used only ({usedInStock} in stock)</SelectItem>
            </SelectContent>
          </Select>
          <BranchSelect value={branch} onChange={setBranch} className="bg-card" />
          <Button variant={aging ? 'default' : 'outline'} onClick={() => setAging(!aging)}>
            In stock over {settings.agingDays} days ({agedCount})
          </Button>
          <Button variant="ghost" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      )}

      {rows.length === 0 ? (
        <EmptyState
          icon={<Bike className="h-10 w-10" />}
          title={units.length ? 'No scooters match' : 'No scooters yet'}
          text={units.length ? 'Change the search or filters above.' : 'Use Add stock to bring in scooters.'}
          action={
            can.purchase && !units.length ? (
              <Button onClick={() => navigate('/purchases/new')}>
                <Plus className="h-4 w-4" /> Add stock
              </Button>
            ) : units.length ? (
              <Button variant="outline" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <Checkbox
                    checked={allSelected}
                    onCheckedChange={(v) => setSelected(v ? new Set(rows.map((r) => r.id)) : new Set())}
                    aria-label="Select all"
                  />
                </TableHead>
                <TableHead>Scooter</TableHead>
                <TableHead>Chassis / motor no.</TableHead>
                {can.seeCost && <TableHead className="text-right">Cost</TableHead>}
                <TableHead className="text-right">Sale price</TableHead>
                <TableHead className="text-right">Days in stock</TableHead>
                {/* When one status is chosen, every row has it: the column would only repeat it. */}
                {status === ANY && <TableHead>Status</TableHead>}
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((u) => {
                const m = derived.modelById.get(u.modelId);
                const days = daysInStock(u, today);
                const old = u.status === 'in_stock' && days > settings.agingDays;
                return (
                  <TableRow key={u.id} className="cursor-pointer" onClick={() => navigate(`/stock/units/${u.id}`)}>
                    <TableCell onClick={(e) => e.stopPropagation()}>
                      <Checkbox checked={selected.has(u.id)} onCheckedChange={() => toggle(u.id)} aria-label="Select" />
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <div className="flex items-center gap-3">
                        <IconChip>
                          <Bike />
                        </IconChip>
                        <div className="min-w-0">
                          <div className="font-semibold">
                            {m ? `${m.brand} ${m.name}` : '-'}
                            {u.condition === 'used' && (
                              <Badge variant="outline" className="ml-2 border-warning/40 text-warning">
                                Used
                              </Badge>
                            )}
                          </div>
                          <div className="text-[13px] text-muted-foreground">
                            {u.color} · {u.year}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-[13px]">
                      <div>{u.chassisNo}</div>
                      <div className="text-muted-foreground">{u.motorNo}</div>
                    </TableCell>
                    {can.seeCost && <TableCell className="text-right tabular-nums text-muted-foreground">{rs(derived.unitCost.get(u.id)?.total || 0)}</TableCell>}
                    <TableCell className="text-right font-semibold tabular-nums">{rs(u.salePrice)}</TableCell>
                    <TableCell className={cn('text-right tabular-nums', old && 'font-semibold text-warning')}>{u.status === 'in_stock' ? days : '-'}</TableCell>
                    {status === ANY && (
                      <TableCell>
                        <UnitStatusBadge status={unitStatusOf(u, derived)} />
                      </TableCell>
                    )}
                    <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="flex justify-end gap-1.5">
                        {u.status === 'in_stock' && can.sell && (
                          <>
                            <Button size="sm" onClick={() => navigate(`/sale?unit=${u.id}`)}>
                              <ShoppingCart className="h-4 w-4" /> Sell
                            </Button>
                            <Button size="sm" variant="outline" onClick={() => navigate(`/sale?unit=${u.id}&mode=booking`)} title="Book for a customer">
                              <CalendarPlus className="h-4 w-4" /> Book
                            </Button>
                          </>
                        )}
                        {can.editUnit && (
                          <Button size="icon" variant="ghost" className="h-9 w-9" onClick={() => setEditing(u)} title="Edit">
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {more}
        </div>
      )}

      <UnitEditDialog unit={editing} onOpenChange={(o) => !o && setEditing(null)} />
      <QrStickerDialog units={stickers || []} open={!!stickers} onOpenChange={(o) => !o && setStickers(null)} />
    </div>
  );
}

// ------------------------------------------------------------------
// Models
// ------------------------------------------------------------------

function ModelsTab() {
  const { data, deleteModel } = useShowroom();
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [editing, setEditing] = useState<ScooterModel | undefined>();
  const [open, setOpen] = useState(false);
  const [deleting, setDeleting] = useState<ScooterModel | null>(null);

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const u of data.units) if (!u.isDeleted && u.status === 'in_stock') m.set(u.modelId, (m.get(u.modelId) || 0) + 1);
    return m;
  }, [data.units]);

  const t = q.trim().toLowerCase();
  const models = data.models
    .filter((m) => !m.isDeleted && (showInactive || m.isActive !== false))
    .filter((m) => !t || `${m.brand} ${m.name} ${m.category}`.toLowerCase().includes(t))
    .sort((a, b) => `${a.brand} ${a.name}`.localeCompare(`${b.brand} ${b.name}`));

  const remove = async () => {
    if (!deleting) return;
    try {
      await deleteModel(deleting.id);
      toast.success('Model deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[220px] flex-1 md:max-w-xs">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Brand, model or category" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={showInactive} onCheckedChange={(v) => setShowInactive(!!v)} /> Show inactive
        </label>
        {can.editMasterData && (
          <Button
            size="sm"
            className="ml-auto"
            onClick={() => {
              setEditing(undefined);
              setOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" /> New model
          </Button>
        )}
      </div>

      {models.length === 0 ? (
        <EmptyState icon={<Bike className="h-10 w-10" />} title="No models yet" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {models.map((m) => {
            const stock = counts.get(m.id) || 0;
            return (
              <Card key={m.id} className={cn(m.isActive === false && 'opacity-60')}>
                <CardContent className="space-y-3 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="text-xs uppercase tracking-wide text-muted-foreground">
                        {m.brand} · {m.category}
                      </p>
                      <p className="text-lg font-semibold">{m.name}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-lg font-bold tabular-nums text-primary">{rs(m.salePrice)}</p>
                      <Badge variant="outline" className={cn(stock ? 'border-success/40 text-success' : 'text-muted-foreground')}>
                        {stock} in stock
                      </Badge>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
                    <Spec label="Motor" value={m.motorPowerW ? `${num(m.motorPowerW)} W${m.motorType ? ` ${m.motorType}` : ''}` : undefined} />
                    <Spec
                      label="Battery"
                      value={
                        m.batteryVoltageV || m.batteryChemistry
                          ? `${m.batteryVoltageV ? `${m.batteryVoltageV}V ` : ''}${m.batteryCapacityAh ? `${m.batteryCapacityAh}Ah ` : ''}${m.batteryChemistry || ''}${m.batteriesPerScooter > 1 ? ` ×${m.batteriesPerScooter}` : ''}`
                          : undefined
                      }
                    />
                    <Spec label="Range" value={m.rangeKm ? `${m.rangeKm} km` : undefined} />
                    <Spec label="Top speed" value={m.topSpeedKmh ? `${m.topSpeedKmh} km/h` : undefined} />
                    <Spec label="Charging" value={m.chargingHours ? `${m.chargingHours} h` : undefined} />
                    <Spec label="Max load" value={m.maxLoadKg ? `${m.maxLoadKg} kg` : undefined} />
                  </div>
                  {m.colors.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {m.colors.map((c) => (
                        <Badge key={c} variant="secondary" className="font-normal">
                          {c}
                        </Badge>
                      ))}
                    </div>
                  )}
                  {m.warranty.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      Warranty: {m.warranty.map((w) => `${w.part} ${w.months}${w.extraMonths ? `+${w.extraMonths}` : ''}m${w.km ? `/${num(w.km)}km` : ''}`).join(', ')}
                    </p>
                  )}
                  <div className="flex items-center justify-between border-t pt-2">
                    <span className="text-xs text-muted-foreground">{m.defaultPurchasePrice ? `Usual cost ${rs(m.defaultPurchasePrice)}` : ''}</span>
                    <div className="flex gap-1">
                      {can.editMasterData && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            setEditing(m);
                            setOpen(true);
                          }}
                        >
                          <Pencil className="mr-1 h-3.5 w-3.5" /> Edit
                        </Button>
                      )}
                      {can.deleteMasterData && (
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(m)} title="Delete">
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      <ModelFormDialog open={open} onOpenChange={setOpen} model={editing} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete {deleting?.brand} {deleting?.name}?
            </AlertDialogTitle>
            <AlertDialogDescription>A model with scooters in the system cannot be deleted; mark it inactive instead.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function Spec({ label, value }: { label: string; value?: string }) {
  if (!value) return null;
  return (
    <div className="min-w-0">
      <span className="text-muted-foreground">{label}: </span>
      <span className="font-medium">{value}</span>
    </div>
  );
}

// ------------------------------------------------------------------
// Parts
// ------------------------------------------------------------------

function PartsTab() {
  const { data, derived, deletePart } = useShowroom();
  const { can } = useAuth();
  const [q, setQ] = useState('');
  const [category, setCategory] = useState(ANY);
  const [lowOnly, setLowOnly] = useState(false);
  const [editing, setEditing] = useState<Part | undefined>();
  const [open, setOpen] = useState(false);
  const [adjusting, setAdjusting] = useState<Part | null>(null);
  const [deleting, setDeleting] = useState<Part | null>(null);

  // The list, sorted once per save; typing in the search box only filters it. (`derived` is new
  // after every save, while the stock map inside it is updated in place.)
  const { parts, categories, lowCount, value } = useMemo(() => {
    const parts = data.parts.filter((p) => !p.isDeleted).sort((a, b) => a.name.localeCompare(b.name));
    const qty = (p: Part) => derived.partQty.get(p.id) || 0;
    return {
      parts,
      categories: Array.from(new Set(parts.map((p) => p.category))).sort(),
      lowCount: parts.filter((p) => p.isActive !== false && qty(p) <= p.minQty).length,
      value: parts.reduce((s, p) => s + Math.max(0, qty(p)) * p.unitCost, 0),
    };
  }, [data.parts, derived]);
  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return parts.filter(
      (p) =>
        (category === ANY || p.category === category) &&
        (!t || `${p.name} ${p.sku} ${p.barcode || ''}`.toLowerCase().includes(t)) &&
        (!lowOnly || (derived.partQty.get(p.id) || 0) <= p.minQty)
    );
  }, [parts, q, category, lowOnly, derived]);

  const remove = async () => {
    if (!deleting) return;
    try {
      await deletePart(deleting.id);
      toast.success('Part deleted');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setDeleting(null);
    }
  };

  const { visible, more } = useShowMore(rows);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <StatTile label="Different parts" value={parts.length} icon={<Boxes className="h-4 w-4" />} />
        {can.seeCost && <StatTile label="Stock value (at cost)" value={rs(value)} />}
        <StatTile label="Running low" value={lowCount} tone={lowCount ? 'warn' : undefined} onClick={() => setLowOnly(true)} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[240px] flex-1 md:max-w-sm">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-9" placeholder="Search part name, SKU or barcode" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ANY}>All categories</SelectItem>
            {categories.map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant={lowOnly ? 'default' : 'outline'} onClick={() => setLowOnly(!lowOnly)}>
          Only running low
        </Button>
        {can.editMasterData && (
          <Button
            className="ml-auto"
            onClick={() => {
              setEditing(undefined);
              setOpen(true);
            }}
          >
            <Plus className="h-4 w-4" /> New part
          </Button>
        )}
      </div>

      {rows.length === 0 ? (
        <EmptyState icon={<Wrench className="h-10 w-10" />} title={parts.length ? 'No parts match' : 'No parts yet'} />
      ) : (
        <div className="overflow-x-auto rounded-xl border bg-card shadow-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Part</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">In stock</TableHead>
                {can.seeCost && <TableHead className="text-right">Cost</TableHead>}
                <TableHead className="text-right">Sale price</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((p) => {
                const qty = derived.partQty.get(p.id) || 0;
                const low = qty <= p.minQty;
                return (
                  <TableRow key={p.id} className={cn(p.isActive === false && 'opacity-60')}>
                    <TableCell>
                      <div className="font-semibold">{p.name}</div>
                      <div className="font-mono text-[13px] text-muted-foreground">
                        {p.sku}
                        {p.barcode ? ` · ${p.barcode}` : ''}
                      </div>
                    </TableCell>
                    <TableCell>{p.category}</TableCell>
                    <TableCell className={cn('text-right tabular-nums', low && 'text-destructive')}>
                      <div className="text-base font-bold">{num(qty, 2)}</div>
                      {low ? <div className="text-sm font-medium">Low (alert at {p.minQty})</div> : <div className="text-sm text-muted-foreground">alert at {p.minQty}</div>}
                    </TableCell>
                    {can.seeCost && <TableCell className="text-right tabular-nums text-muted-foreground">{rs(p.unitCost)}</TableCell>}
                    <TableCell className="text-right font-semibold tabular-nums">{rs(p.salePrice)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        {can.adjustStock && (
                          <Button size="sm" variant="outline" onClick={() => setAdjusting(p)}>
                            Change quantity
                          </Button>
                        )}
                        {can.editMasterData && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => {
                              setEditing(p);
                              setOpen(true);
                            }}
                            title="Edit"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                        )}
                        {can.deleteMasterData && (
                          <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(p)} title="Delete">
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        )}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {more}
        </div>
      )}

      <PartFormDialog open={open} onOpenChange={setOpen} part={editing} />
      <AdjustStockDialog part={adjusting} onOpenChange={(o) => !o && setAdjusting(null)} />
      <AlertDialog open={!!deleting} onOpenChange={(o) => !o && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {deleting?.name}?</AlertDialogTitle>
            <AlertDialogDescription>Past sales and purchases keep its name. It will no longer be offered for sale.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void remove()}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
