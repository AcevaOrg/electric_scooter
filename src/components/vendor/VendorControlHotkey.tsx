import { Suspense, lazy, useEffect, useState } from 'react';
import { useAuth } from '@/contexts/useAuth';

const VendorControlDialog = lazy(() => import('./VendorControlDialog'));

/**
 * The vendor's hidden System ON / OFF panel opens with Ctrl + Shift + F12 on any screen, signed in
 * or not. Ctrl + Shift + Alt + L does the same, for laptops where F12 needs the Fn key. Mounted
 * once, inside AuthProvider and outside the routes. The panel's code is fetched only when it is
 * first opened, so it costs nothing at start-up.
 */
export function VendorControlHotkey() {
  const { refreshAppStatus } = useAuth();
  const [open, setOpen] = useState(false);
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!e.ctrlKey || !e.shiftKey) return;
      const isF12 = e.key === 'F12' || e.code === 'F12';
      const isAltL = e.altKey && e.code === 'KeyL';
      if (!isF12 && !isAltL) return;
      // Caught first (capture phase) and stopped here, so no screen's own shortcut also reacts.
      e.preventDefault();
      e.stopPropagation();
      setWanted(true);
      setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, []);

  if (!wanted) return null;
  return (
    <Suspense fallback={null}>
      <VendorControlDialog open={open} onOpenChange={setOpen} onChanged={() => void refreshAppStatus()} />
    </Suspense>
  );
}
