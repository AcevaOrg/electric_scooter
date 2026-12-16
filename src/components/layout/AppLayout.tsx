import { ReactNode, useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { CloudOff } from 'lucide-react';
import { useAuth } from '@/contexts/useAuth';
import { useShowroomSync } from '@/contexts/useShowroom';
import { AUTO_BACKUP } from '@/lib/desktopBackup';
import { IdleLock } from './IdleLock';
import { AutoBackup } from './AutoBackup';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

const COLLAPSED_KEY = 'nav_collapsed';

export function AppLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const { pathname } = useLocation();

  useEffect(() => setMenuOpen(false), [pathname]);

  const openMenu = useCallback(() => setMenuOpen(true), []);
  const closeMenu = useCallback(() => setMenuOpen(false), []);

  // Big screens: the menu can be folded to icons. Remembered on this computer.
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1';
    } catch {
      return false;
    }
  });
  const toggleCollapsed = useCallback(
    () =>
      setCollapsed((c) => {
        try {
          localStorage.setItem(COLLAPSED_KEY, c ? '0' : '1');
        } catch {
          /* storage blocked: the choice is just not remembered */
        }
        return !c;
      }),
    []
  );

  if (!user) return <>{children}</>;

  return (
    <div className="flex h-screen overflow-hidden bg-background">
      {AUTO_BACKUP && <AutoBackup />}
      <IdleLock />
      <Sidebar open={menuOpen} onClose={closeMenu} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={openMenu} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
        <main className="flex-1 overflow-y-auto overflow-x-hidden">
          <FirstSyncBanner />
          {children}
        </main>
      </div>
    </div>
  );
}

/** Shown until this device has downloaded the showroom data once. Reads the sync status itself, so the page is not re-drawn with it. */
function FirstSyncBanner() {
  const { sync } = useShowroomSync();
  if (sync.mode !== 'cloud' || !sync.neverSynced) return null;
  return (
    <div className="flex items-center gap-2 border-b border-warning/20 bg-warning/10 px-6 py-2 text-[13px] font-medium text-warning">
      <CloudOff className="h-4 w-4" />
      {sync.server === 'needs-setup'
        ? 'The cloud database is not set up yet: run SHOWROOM_SETUP.sql in Supabase.'
        : 'First start on this device: connect to the internet once to download the showroom data.'}
    </div>
  );
}
