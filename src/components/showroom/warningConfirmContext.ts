import { createContext, useContext } from 'react';

/**
 * Runs an action that may answer with warnings (see WarningError in validation.ts). The first try
 * goes with `confirmed` false; if the action has warnings, they are shown and, only when the user
 * picks "Save anyway", the action runs again with `confirmed` true. Resolves to undefined when the
 * user goes back to fix the values. Other errors are thrown as before.
 */
export type WithWarnings = <T>(run: (confirmed: boolean) => Promise<T>) => Promise<T | undefined>;

export const WarningConfirmContext = createContext<WithWarnings | null>(null);

export function useWithWarnings(): WithWarnings {
  const v = useContext(WarningConfirmContext);
  if (!v) throw new Error('useWithWarnings must be used within WarningConfirmProvider');
  return v;
}
