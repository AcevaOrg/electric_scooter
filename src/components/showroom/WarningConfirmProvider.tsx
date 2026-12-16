import { useCallback, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { isWarningError } from '@/lib/showroom/validation';
import { WarningConfirmContext, type WithWarnings } from './warningConfirmContext';

/**
 * Shows the warnings an action found (a payment above the bill, an account going below zero, a
 * price below cost ...) and asks once: go back and fix it, or save anyway. "Go back" is the
 * default button, so a quick Enter never saves a slip.
 */
export function WarningConfirmProvider({ children }: { children: ReactNode }) {
  const [warnings, setWarnings] = useState<string[] | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const answer = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setWarnings(null);
  };

  const ask = useCallback(
    (list: string[]) =>
      new Promise<boolean>((resolve) => {
        resolver.current?.(false);
        resolver.current = resolve;
        setWarnings(list);
      }),
    []
  );

  const withWarnings: WithWarnings = useCallback(
    async (run) => {
      try {
        return await run(false);
      } catch (err) {
        if (!isWarningError(err)) throw err;
        if (!(await ask(err.warnings))) return undefined;
        return run(true);
      }
    },
    [ask]
  );

  return (
    <WarningConfirmContext.Provider value={withWarnings}>
      {children}
      <AlertDialog open={!!warnings} onOpenChange={(o) => !o && answer(false)}>
        <AlertDialogContent className="max-w-lg">
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2 text-xl">
              <AlertTriangle className="h-5 w-5 text-warning" /> Please check before saving
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2 text-[15px] text-foreground">
                {(warnings || []).map((w, i) => (
                  <p key={i} className="rounded-lg border border-warning/40 bg-warning/10 p-3 leading-snug">
                    {w}
                  </p>
                ))}
                <p className="text-sm text-muted-foreground">If the amounts are right, save anyway. Otherwise go back and correct them.</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <Button variant="outline" onClick={() => answer(true)}>
              Save anyway
            </Button>
            <Button autoFocus onClick={() => answer(false)}>
              Go back and fix
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </WarningConfirmContext.Provider>
  );
}
