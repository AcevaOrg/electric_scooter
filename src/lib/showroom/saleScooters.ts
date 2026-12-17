/**
 * The scooters of a sale. One sale (one bill) can hold several scooters: each is its own line of
 * kind 'unit', with its own price, warranty copy and registration. Use these helpers instead of
 * looking only at the first scooter line.
 */
import type { Registration, Sale, SaleLine, ScooterModel, ScooterUnit } from '@/types/showroom';

interface Maps {
  unitById: { get(id: string): ScooterUnit | undefined };
  modelById: { get(id: string): ScooterModel | undefined };
}

/** One scooter of a sale: its line, the scooter itself (missing on a booking by model) and its model. */
export interface SaleScooter {
  line: SaleLine;
  unit?: ScooterUnit;
  model?: ScooterModel;
}

/** The scooter lines of a sale, in the order they were added. */
export const scooterLines = (sale: Pick<Sale, 'lines'> | undefined): SaleLine[] => (sale?.lines || []).filter((l) => l.kind === 'unit');

export function saleScooters(sale: Pick<Sale, 'lines'> | undefined, d: Maps): SaleScooter[] {
  return scooterLines(sale).map((line) => {
    const unit = line.unitId ? d.unitById.get(line.unitId) : undefined;
    return { line, unit, model: d.modelById.get(unit?.modelId || line.modelId || '') };
  });
}

export const modelText = (m: Pick<ScooterModel, 'brand' | 'name'> | undefined) => (m ? `${m.brand} ${m.name}` : '');

/**
 * A short name for the scooters of a sale, for lists: "Evee C1 Air", "2 × Evee C1 Air",
 * "Evee C1 Air, Yadea T5" or "2 × Evee C1 Air, Yadea T5 + 1 more".
 */
export function scootersLabel(list: SaleScooter[]): string {
  if (!list.length) return '';
  const counts = new Map<string, number>();
  for (const s of list) {
    const name = modelText(s.model) || s.line.description;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  const parts = [...counts].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name));
  return parts.length > 2 ? `${parts.slice(0, 2).join(', ')} + ${parts.length - 2} more` : parts.join(', ');
}

/** The chassis numbers of the scooters already chosen, joined. */
export const chassisText = (list: SaleScooter[]) =>
  list
    .map((s) => s.unit?.chassisNo)
    .filter(Boolean)
    .join(', ');

/** The registrations made with a sale (one per registered scooter). */
export function saleRegistrations(sale: Pick<Sale, 'id' | 'registrationId'>, registrations: Registration[]): Registration[] {
  return registrations.filter((r) => !r.isDeleted && (r.saleId === sale.id || r.id === sale.registrationId));
}
