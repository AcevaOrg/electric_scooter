import { Input } from '@/components/ui/input';
import type { DateRange } from '@/lib/showroom/reports';
import { Chips } from './ReportTable';
import { PRESET_LABEL, presetRange, type Preset } from './range';

const PRESETS: Preset[] = ['today', 'week', 'month', 'last_month', 'year', 'all', 'custom'];

/** Period picker: one tap for the usual periods; "Pick dates" opens from/to dates. */
export function RangeFilter({
  preset,
  range,
  onChange,
}: {
  preset: Preset;
  range: DateRange;
  onChange: (preset: Preset, range: DateRange) => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Chips
        label="Period"
        value={preset}
        options={PRESETS.map((p) => ({ value: p, label: p === 'custom' ? 'Pick dates' : PRESET_LABEL[p] }))}
        onChange={(p) => onChange(p, p === 'custom' ? range : presetRange(p))}
      />
      {preset === 'custom' && (
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="date"
            className="w-40"
            value={range.from || ''}
            onChange={(e) => onChange('custom', { ...range, from: e.target.value || undefined })}
            aria-label="From date"
          />
          <span className="text-sm text-muted-foreground">to</span>
          <Input
            type="date"
            className="w-40"
            value={range.to || ''}
            onChange={(e) => onChange('custom', { ...range, to: e.target.value || undefined })}
            aria-label="To date"
          />
        </div>
      )}
    </div>
  );
}
