import { memo, useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { formatDistanceToNow } from 'date-fns';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  CloudUpload,
  HardDrive,
  LogOut,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  Sun,
  UserRound,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom, useShowroomSync } from '@/contexts/useShowroom';
import { useTheme } from '@/contexts/ThemeContext';
import type { SyncState } from '@/contexts/ShowroomContext';
import { ROLE_LABEL } from '@/lib/showroom/permissions';
import { UnitScanInput } from '@/components/showroom/UnitScanInput';
import { cn } from '@/lib/utils';

export const TopBar = memo(function TopBar({ onMenu, collapsed, onToggleCollapsed }: { onMenu: () => void; collapsed: boolean; onToggleCollapsed: () => void }) {
  const { user, logout, can } = useAuth();
  const { branches, branchId } = useShowroom();
  const { theme, toggle } = useTheme();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const initials = (user?.fullName || user?.email || '?')
    .replace(/[^A-Za-z\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const branchName = branches.length > 1 ? branches.find((b) => b.id === branchId)?.name : undefined;

  // Ctrl+K (Cmd+K on a Mac) jumps to the scooter search from any screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.querySelector<HTMLInputElement>('[data-topbar-search] input')?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <header className="sticky top-0 z-30 flex h-16 shrink-0 items-center gap-3 border-b bg-card/85 px-4 backdrop-blur-md supports-[backdrop-filter]:bg-card/75 md:px-6">
      <Button variant="ghost" size="icon" className="lg:hidden" onClick={onMenu} aria-label="Open menu">
        <Menu className="h-5 w-5" />
      </Button>
      {/* Big screens: fold the menu to icons, or open it again. */}
      <Button
        variant="ghost"
        size="icon"
        className="hidden text-muted-foreground hover:text-foreground lg:inline-flex"
        onClick={onToggleCollapsed}
        title={collapsed ? 'Open menu' : 'Fold menu'}
        aria-label={collapsed ? 'Open menu' : 'Fold menu'}
      >
        {collapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
      </Button>

      <div data-topbar-search className="relative min-w-0 flex-1 md:max-w-lg [&:focus-within_kbd]:hidden">
        <UnitScanInput
          statuses={['in_stock', 'booked', 'sold_due', 'sold_paid', 'returned']}
          placeholder="Search a scooter: chassis or motor no."
          onSelect={(u) => navigate(`/stock/units/${u.id}`)}
          className="[&_input]:h-10 [&_input]:rounded-xl [&_input]:border-transparent [&_input]:bg-muted/70 [&_input]:pr-16 [&_input]:font-sans [&_input]:normal-case [&_input]:shadow-none [&_input:focus]:border-primary/40 [&_input:focus]:bg-card"
        />
        <kbd className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 items-center gap-0.5 rounded-md border bg-card px-1.5 py-0.5 font-sans text-[11px] font-semibold text-muted-foreground shadow-card md:flex">
          Ctrl K
        </kbd>
      </div>

      <div className="ml-auto flex items-center gap-2">
        <SyncStatus />
        <button
          type="button"
          onClick={toggle}
          title={theme === 'dark' ? 'Light screen' : 'Dark screen'}
          aria-label={theme === 'dark' ? 'Light screen' : 'Dark screen'}
          className="hidden h-9 w-9 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-card transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25 sm:flex"
        >
          {theme === 'dark' ? <Sun className="h-[18px] w-[18px]" /> : <Moon className="h-[18px] w-[18px]" />}
        </button>
        <span className="mx-1 hidden h-6 w-px bg-border sm:block" aria-hidden />
        {/* Big screens have New sale at the top of the menu; tablets and phones get it here. */}
        {can.sell && pathname !== '/sale' && (
          <Button className="hidden sm:inline-flex lg:hidden" onClick={() => navigate('/sale')}>
            <Plus className="h-4 w-4" /> New sale
          </Button>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex items-center gap-2.5 rounded-full border bg-card py-1 pl-1 pr-1 text-left shadow-card transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25 md:pr-3"
            >
              <span className="flex h-8 w-8 items-center justify-center rounded-full bg-gradient-to-br from-blue-600 to-emerald-500 text-[12px] font-semibold text-white ring-2 ring-primary/15">
                {initials}
              </span>
              <span className="hidden min-w-0 md:block">
                <span className="block max-w-[160px] truncate text-[14px] font-semibold leading-tight">{user?.fullName}</span>
                <span className="block text-[13px] leading-tight text-muted-foreground">
                  {user ? ROLE_LABEL[user.role] : ''}
                  {branchName ? ` · ${branchName}` : ''}
                </span>
              </span>
              <ChevronDown className="hidden h-3.5 w-3.5 text-muted-foreground md:block" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel className="font-normal">
              <p className="text-sm font-semibold">{user?.fullName}</p>
              <p className="truncate text-xs text-muted-foreground">{user?.email}</p>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => navigate('/settings?tab=account')}>
              <UserRound className="mr-2 h-4 w-4" /> My account
            </DropdownMenuItem>
            {/* The top bar has a light/dark button from tablet size up; phones keep it here. */}
            <DropdownMenuItem onSelect={toggle} className="sm:hidden">
              {theme === 'dark' ? <Sun className="mr-2 h-4 w-4" /> : <Moon className="mr-2 h-4 w-4" />}
              {theme === 'dark' ? 'Light screen' : 'Dark screen'}
            </DropdownMenuItem>
            {can.manageSettings && (
              <DropdownMenuItem onSelect={() => navigate('/settings')}>
                <Settings className="mr-2 h-4 w-4" /> Settings
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={logout} className="text-destructive focus:bg-destructive/10 focus:text-destructive">
              <LogOut className="mr-2 h-4 w-4" /> Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
});

/** Reads the sync status itself, so the top bar is not re-drawn every time a sync starts or ends. */
function SyncStatus() {
  const { sync, syncNow } = useShowroomSync();
  return <SyncPill status={sync} onSync={() => void syncNow()} />;
}

/** Where cloud sync stands, with details and "Sync now". */
function SyncPill({ status, onSync }: { status: SyncState; onSync: () => void }) {
  const n = (count: number) => `${count} change${count === 1 ? '' : 's'}`;
  let tone = 'text-success bg-success/10';
  let dot = 'bg-success ring-success/20';
  let icon = <Cloud className="h-3.5 w-3.5" />;
  let label = 'Online';
  let detail = status.live
    ? 'Live with other devices'
    : status.lastSyncedAt
      ? `Updated ${formatDistanceToNow(new Date(status.lastSyncedAt), { addSuffix: true })}`
      : 'Syncs automatically';

  if (status.mode === 'local') {
    tone = 'text-muted-foreground bg-muted';
    dot = 'bg-muted-foreground/70 ring-muted-foreground/15';
    icon = <HardDrive className="h-3.5 w-3.5" />;
    label = 'Saved on this PC';
    detail = 'All data is on this computer and is backed up every day.';
  } else if (status.server === 'needs-setup') {
    tone = 'text-warning bg-warning/10';
    dot = 'bg-warning ring-warning/20';
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    label = 'Setup needed';
    detail = 'Run SHOWROOM_SETUP.sql in the Supabase SQL editor. Changes are kept on this device until then.';
  } else if (status.syncing) {
    tone = 'text-primary bg-primary/10';
    dot = 'bg-primary ring-primary/20';
    icon = <RefreshCw className="h-3.5 w-3.5 animate-spin" />;
    label = 'Saving online';
    detail = status.pending > 0 ? `Uploading ${n(status.pending)}` : 'Checking for updates';
  } else if (!status.online || status.server === 'unreachable') {
    tone = 'text-warning bg-warning/10';
    dot = 'bg-warning ring-warning/20';
    icon = <CloudOff className="h-3.5 w-3.5" />;
    label = 'Offline';
    detail = status.pending > 0 ? `${n(status.pending)} saved here, will upload when online` : 'Working on this device';
  } else if (status.failed > 0) {
    tone = 'text-destructive bg-destructive/10';
    dot = 'bg-destructive ring-destructive/20';
    icon = <AlertTriangle className="h-3.5 w-3.5" />;
    label = `${status.failed} not saved online`;
    detail = 'The server refused some changes. See Settings > Data & sync.';
  } else if (status.pending > 0) {
    tone = 'text-warning bg-warning/10';
    dot = 'bg-warning ring-warning/20';
    icon = <CloudUpload className="h-3.5 w-3.5" />;
    label = `${status.pending} waiting to upload`;
    detail = 'Uploading automatically';
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="hidden h-9 items-center gap-2 rounded-full border bg-card px-3.5 text-[13px] font-semibold text-foreground shadow-card transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/25 sm:flex"
        >
          {status.syncing ? <RefreshCw className="h-3.5 w-3.5 animate-spin text-primary" /> : <span className={cn('h-2 w-2 rounded-full ring-4', dot)} />}
          {label}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="flex items-start gap-3">
          <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', tone)}>{icon}</span>
          <div className="min-w-0 space-y-1">
            <p className="text-sm font-semibold">{status.mode === 'local' ? 'This computer' : 'Cloud sync'}</p>
            <p className="text-xs text-muted-foreground">{detail}</p>
            {status.lastError && status.mode === 'cloud' && <p className="break-words text-xs text-destructive">{status.lastError}</p>}
          </div>
        </div>
        {status.mode === 'cloud' && (
          <Button size="sm" variant="outline" className="mt-3 w-full" onClick={onSync} disabled={status.syncing}>
            {status.syncing ? <RefreshCw className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Sync now
          </Button>
        )}
      </PopoverContent>
    </Popover>
  );
}
