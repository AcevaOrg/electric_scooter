/**
 * One-tap choice group (period, view, filter): a soft grey track with the chosen option as a raised
 * white pill. Shared by Chips, ToggleGroup and the dashboard chart so every switch looks the same.
 */
export const SEG_GROUP = 'inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-muted p-1';
export const SEG_ITEM =
  'inline-flex h-8 items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13.5px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25 disabled:pointer-events-none disabled:opacity-50';
export const SEG_ON = 'bg-card text-foreground shadow-card';
export const SEG_OFF = 'text-muted-foreground hover:text-foreground';
