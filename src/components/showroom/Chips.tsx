import { cn } from '@/lib/utils';
import { SEG_GROUP, SEG_ITEM, SEG_OFF, SEG_ON } from '@/components/ui/segmented';

/** One-tap choice buttons (period, view): every option is visible, the chosen one is raised. */
export function Chips<T extends string>({
  value,
  onChange,
  options,
  label,
}: {
  value: T;
  /** The choice type comes from `value`, so a state setter fits here. */
  onChange: (value: NoInfer<T>) => void;
  options: { value: NoInfer<T>; label: string }[];
  label?: string;
}) {
  return (
    <div className={SEG_GROUP} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} className={cn(SEG_ITEM, o.value === value ? SEG_ON : SEG_OFF)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
