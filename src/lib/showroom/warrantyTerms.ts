/**
 * Warranty periods: how long each part is covered, and until when.
 *
 * Periods are always stored in months (WarrantyTerm.months + extraMonths). The admin chooses in
 * Settings whether the screens show them in months or in years; only the display and the input
 * boxes change. A sale keeps a copy of the terms it was sold with (on its scooter line), so editing
 * a model later does not change the warranty of scooters already sold.
 */
import type { Sale, SaleLine, ShowroomSettings, WarrantyTerm } from '@/types/showroom';
import { addPeriods } from './installments';

export type WarrantyUnit = 'months' | 'years';

export const warrantyUnitOf = (settings: Pick<ShowroomSettings, 'installment'>): WarrantyUnit =>
  settings.installment?.warrantyUnit === 'years' ? 'years' : 'months';

/** Months of cover for one part, the extra months included. */
export const termMonths = (t: Pick<WarrantyTerm, 'months' | 'extraMonths'>) => (t.months || 0) + (t.extraMonths || 0);

/** Last day of cover for a term that starts on `start` (YYYY-MM-DD), or '' when there is none. */
export function termEnd(start: string, t: Pick<WarrantyTerm, 'months' | 'extraMonths'>): string {
  const m = termMonths(t);
  return start && m > 0 ? addPeriods(start, m, 'monthly') : '';
}

/** The terms only, with blank parts dropped and numbers made whole. */
export function cleanTerms(terms: WarrantyTerm[] | undefined): WarrantyTerm[] {
  return (terms || [])
    .filter((t) => t.part.trim())
    .map((t) => ({
      part: t.part.trim(),
      months: Math.max(0, Math.round(t.months || 0)),
      ...(t.extraMonths ? { extraMonths: Math.max(0, Math.round(t.extraMonths)) } : {}),
      ...(t.km ? { km: Math.max(0, Math.round(t.km)) } : {}),
    }));
}

/**
 * The warranty a sale gave a scooter: the copy saved with the sale, or, for sales saved before
 * copies were kept, the model's current terms. A sale can hold several scooters: `unitId` (or else
 * `modelId`) picks the right one; without them the first scooter is meant.
 */
export function saleWarrantyTerms(
  sale: Pick<Sale, 'lines' | 'bookingModelId'> | undefined,
  modelById: { get(id: string): { warranty?: WarrantyTerm[] } | undefined },
  modelId?: string,
  unitId?: string
): WarrantyTerm[] {
  const lines = (sale?.lines || []).filter((l) => l.kind === 'unit');
  const line =
    (unitId ? lines.find((l) => l.unitId === unitId) : undefined) ||
    (modelId && lines.length > 1 ? lines.find((l) => l.modelId === modelId) : undefined) ||
    lines[0];
  if (line?.warranty) return line.warranty;
  return modelById.get(modelId || line?.modelId || sale?.bookingModelId || '')?.warranty || [];
}

/** The warranty of one scooter line of a sale: its own copy, or the model's terms for old sales. */
export function lineWarrantyTerms(
  line: Pick<SaleLine, 'warranty' | 'modelId'> | undefined,
  modelById: { get(id: string): { warranty?: WarrantyTerm[] } | undefined },
  fallbackModelId?: string
): WarrantyTerm[] {
  if (line?.warranty) return line.warranty;
  return modelById.get(fallbackModelId || line?.modelId || '')?.warranty || [];
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "2 years", "18 months", "1 year + 3 months", following the admin's choice of unit. */
export function periodText(t: Pick<WarrantyTerm, 'months' | 'extraMonths'>, unit: WarrantyUnit, words = { month: 'month', months: 'months', year: 'year', years: 'years' }): string {
  const base = t.months || 0;
  const main =
    unit === 'years' && base > 0 && base % 12 === 0 ? plural(base / 12, words.year, words.years) : plural(base, words.month, words.months);
  return t.extraMonths ? `${main} + ${plural(t.extraMonths, words.month, words.months)}` : main;
}

/** Value shown in an input box for a stored number of months. */
export const toUnitValue = (months: number, unit: WarrantyUnit) => (unit === 'years' ? Math.round((months / 12) * 100) / 100 : months);

/** Months to store for a number typed in the admin's unit. */
export const fromUnitValue = (value: number, unit: WarrantyUnit) => Math.max(0, Math.round(unit === 'years' ? (value || 0) * 12 : value || 0));
