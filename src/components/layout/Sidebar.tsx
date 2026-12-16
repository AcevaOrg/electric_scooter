import { memo, useEffect, useMemo, useState, type ReactElement } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Banknote,
  BarChart3,
  Bike,
  CalendarClock,
  ChevronDown,
  FileSpreadsheet,
  FileText,
  History,
  LayoutDashboard,
  MoreHorizontal,
  Package,
  PanelLeftClose,
  PanelLeftOpen,
  ReceiptText,
  SearchCheck,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Truck,
  Users,
  X,
  type LucideIcon,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useAuth } from '@/contexts/useAuth';
import { useShowroom } from '@/contexts/useShowroom';
import type { Permissions } from '@/lib/showroom/permissions';
import { cn } from '@/lib/utils';
import appIcon from '@/assets/scooter-icon.svg';

interface NavItem {
  path: string;
  icon: LucideIcon;
  label: string;
  allow?: keyof Permissions;
  badge?: 'overdue' | 'registrations' | 'claims';
  end?: boolean;
}

/** What staff use every day: always on screen. */
const MAIN: NavItem[] = [
  { path: '/dashboard', icon: LayoutDashboard, label: 'Dashboard' },
  { path: '/sales', icon: ReceiptText, label: 'Sales & bookings', end: true },
  { path: '/installments', icon: CalendarClock, label: 'Installments', badge: 'overdue' },
  { path: '/stock', icon: Bike, label: 'Stock', end: true },
  { path: '/customers', icon: Users, label: 'Customers' },
  { path: '/expenses', icon: Banknote, label: 'Expenses', allow: 'addExpense' },
  { path: '/reports', icon: BarChart3, label: 'Reports', allow: 'viewReports' },
];

/** Needed now and then: folded away under "More" so the menu stays short. */
const MORE: NavItem[] = [
  { path: '/purchases', icon: Package, label: 'Purchases', allow: 'purchase' },
  { path: '/suppliers', icon: Truck, label: 'Suppliers', allow: 'purchase' },
  { path: '/registrations', icon: FileText, label: 'Registrations', badge: 'registrations' },
  { path: '/warranty', icon: ShieldCheck, label: 'Warranty claims', badge: 'claims' },
  { path: '/import', icon: FileSpreadsheet, label: 'Excel import', allow: 'importData' },
  { path: '/data-check', icon: SearchCheck, label: 'Check data', allow: 'editMasterData' },
  { path: '/activity', icon: History, label: 'Activity log', allow: 'viewActivityLog' },
  { path: '/settings', icon: Settings, label: 'Settings' },
];

const MORE_KEY = 'nav_more_open';

/**
 * Ink-navy navigation rail. On phones and tablets it slides in from the left. On a big screen it
 * can be folded to a narrow strip of icons (`collapsed`); hovering an icon shows its name.
 */
export const Sidebar = memo(function Sidebar({
  open,
  onClose,
  collapsed,
  onToggleCollapsed,
}: {
  open: boolean;
  onClose: () => void;
  collapsed: boolean;
  onToggleCollapsed: () => void;
}) {
  const { can } = useAuth();
  const { settings, derived, data, branches, branchId } = useShowroom();
  const { pathname } = useLocation();
  const navigate = useNavigate();

  // Only installments still to be paid are counted, not every installment ever made.
  const overdue = useMemo(() => {
    let n = 0;
    for (const i of derived.openInstallments.values()) if (derived.instFin.get(i.id)?.state === 'overdue') n++;
    return n;
  }, [derived]);
  const pendingRegs = useMemo(
    () => data.registrations.filter((r) => !r.isDeleted && r.status !== 'handed' && derived.saleById.get(r.saleId)?.status !== 'returned').length,
    [data.registrations, derived]
  );
  const openClaimCount = useMemo(() => data.warranty_claims.filter((c) => !c.isDeleted && c.status !== 'closed').length, [data.warranty_claims]);
  const badge = (b?: NavItem['badge']) => (b === 'overdue' ? overdue : b === 'registrations' ? pendingRegs : b === 'claims' ? openClaimCount : 0);
  const branchName = branches.find((b) => b.id === branchId)?.name;

  const allowed = (items: NavItem[]) => items.filter((i) => !i.allow || can[i.allow]);
  const main = allowed(MAIN);
  const more = allowed(MORE);
  const onMorePage = more.some((i) => pathname === i.path || pathname.startsWith(`${i.path}/`));
  const [moreOpen, setMoreOpen] = useState(() => {
    try {
      return localStorage.getItem(MORE_KEY) === '1';
    } catch {
      return false;
    }
  });
  // Opening a page that lives under "More" unfolds it, so the user sees where they are.
  useEffect(() => {
    if (onMorePage) setMoreOpen(true);
  }, [onMorePage]);
  const toggleMore = () =>
    setMoreOpen((o) => {
      try {
        localStorage.setItem(MORE_KEY, o ? '0' : '1');
      } catch {
        /* storage blocked: the menu just does not remember */
      }
      return !o;
    });
  const moreBadge = more.reduce((t, i) => t + badge(i.badge), 0);

  return (
    <>
      {open && <div className="fixed inset-0 z-40 bg-slate-950/50 backdrop-blur-[2px] lg:hidden" onClick={onClose} />}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[264px] flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[transform,width] duration-200 lg:static lg:translate-x-0',
          open ? 'translate-x-0' : '-translate-x-full',
          collapsed && 'lg:w-[76px]'
        )}
      >
        {/* Brand */}
        <div className={cn('flex h-16 shrink-0 items-center gap-3 border-b border-sidebar-border px-5', collapsed && 'lg:justify-center lg:px-0')}>
          <div className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-white/5 ring-1 ring-white/10">
            <img src={settings.logo || appIcon} alt="" className="h-full w-full object-contain" />
          </div>
          <div className={cn('min-w-0 flex-1', collapsed && 'lg:hidden')}>
            <p className="truncate text-[15px] font-semibold leading-tight text-white">{settings.storeName}</p>
            <p className="truncate text-[13px] text-sidebar-muted">{branchName || 'Showroom POS'}</p>
          </div>
          <button type="button" onClick={onClose} className="rounded-md p-1 text-sidebar-muted hover:bg-white/5 hover:text-white lg:hidden" aria-label="Close menu">
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* The one job done most: always one click away. */}
        {can.sell && (
          <div className={cn('shrink-0 px-3 pt-4', collapsed && 'lg:px-3.5')}>
            <RailTip label="New sale" show={collapsed}>
              <button
                type="button"
                aria-label="New sale"
                onClick={() => {
                  navigate('/sale');
                  onClose();
                }}
                className={cn(
                  'flex h-12 w-full items-center justify-center gap-2.5 rounded-xl text-[16px] font-semibold text-white shadow-lg transition-colors',
                  pathname === '/sale' ? 'bg-primary ring-2 ring-white/40' : 'bg-primary hover:bg-primary/90'
                )}
              >
                <ShoppingCart className="h-5 w-5 shrink-0" /> <span className={cn(collapsed && 'lg:hidden')}>New sale</span>
              </button>
            </RailTip>
          </div>
        )}

        {/* Navigation */}
        <nav className="flex-1 space-y-1 overflow-y-auto px-3 py-4 [scrollbar-color:rgb(255_255_255/0.15)_transparent]">
          {main.map((item) => (
            <NavRow key={item.path} item={item} count={badge(item.badge)} onClick={onClose} collapsed={collapsed} />
          ))}

          {more.length > 0 && (
            <div className="pt-3">
              <RailTip label={moreOpen ? 'Fewer' : 'More'} show={collapsed}>
                <button
                  type="button"
                  onClick={toggleMore}
                  aria-expanded={moreOpen}
                  aria-label="More"
                  className={cn(
                    'relative flex h-10 w-full items-center gap-3 rounded-lg px-3 text-left text-[13px] font-semibold uppercase tracking-[0.08em] text-sidebar-muted transition-colors hover:bg-white/[0.04] hover:text-white',
                    collapsed && 'lg:justify-center lg:px-0'
                  )}
                >
                  <span className={cn('flex-1', collapsed && 'lg:hidden')}>More</span>
                  {collapsed && <MoreHorizontal className="hidden h-5 w-5 lg:block" />}
                  {!moreOpen && moreBadge > 0 && (
                    <span
                      className={cn(
                        'min-w-[22px] rounded-full bg-amber-400/90 px-1.5 py-px text-center text-[12px] font-bold normal-case tracking-normal text-slate-950',
                        collapsed && 'lg:absolute lg:right-2 lg:top-0.5 lg:h-2.5 lg:w-2.5 lg:min-w-0 lg:p-0 lg:text-[0px]'
                      )}
                    >
                      {moreBadge}
                    </span>
                  )}
                  <ChevronDown className={cn('h-4 w-4 transition-transform', moreOpen && 'rotate-180', collapsed && 'lg:hidden')} />
                </button>
              </RailTip>
              {moreOpen && (
                <div className="mt-1 space-y-1">
                  {more.map((item) => (
                    <NavRow key={item.path} item={item} count={badge(item.badge)} onClick={onClose} collapsed={collapsed} />
                  ))}
                </div>
              )}
            </div>
          )}
        </nav>

        {/* Fold / unfold the menu (big screens), and the version. */}
        <div className={cn('flex shrink-0 items-center gap-2 border-t border-sidebar-border px-3 py-2.5', collapsed && 'lg:justify-center')}>
          <RailTip label="Open menu" show={collapsed}>
            <button
              type="button"
              onClick={onToggleCollapsed}
              aria-label={collapsed ? 'Open menu' : 'Fold menu'}
              className="hidden h-9 items-center gap-2 rounded-lg px-2.5 text-[13.5px] font-medium text-sidebar-muted transition-colors hover:bg-white/[0.05] hover:text-white lg:flex"
            >
              {collapsed ? <PanelLeftOpen className="h-[18px] w-[18px]" /> : <PanelLeftClose className="h-[18px] w-[18px]" />}
              <span className={cn(collapsed && 'lg:hidden')}>Fold menu</span>
            </button>
          </RailTip>
          <span className={cn('ml-auto px-2 text-[12.5px] text-sidebar-muted/70', collapsed && 'lg:hidden')}>v2.0</span>
        </div>
      </aside>
    </>
  );
});

/** On the folded rail, the name shows beside the icon on hover. Elsewhere it is just the child. */
function RailTip({ label, show, children }: { label: string; show: boolean; children: ReactElement }) {
  if (!show) return children;
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" className="hidden lg:block">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}

function NavRow({ item, count, onClick, collapsed }: { item: NavItem; count: number; onClick: () => void; collapsed: boolean }) {
  return (
    <RailTip label={count > 0 ? `${item.label} (${count})` : item.label} show={collapsed}>
    <NavLink
      to={item.path}
      end={item.end}
      onClick={onClick}
      aria-label={item.label}
      className={({ isActive }) =>
        cn(
          'group relative flex h-11 items-center gap-3 rounded-lg px-3 text-[15px] font-medium transition-colors',
          collapsed && 'lg:justify-center lg:px-0',
          isActive
            ? 'bg-sidebar-accent text-white before:absolute before:left-0 before:top-2.5 before:h-6 before:w-[3px] before:rounded-r-full before:bg-sidebar-primary'
            : 'text-sidebar-foreground/80 hover:bg-white/[0.05] hover:text-white'
        )
      }
    >
      {({ isActive }) => (
        <>
          <item.icon
            className={cn('h-[19px] w-[19px] shrink-0', isActive ? 'text-sidebar-primary' : 'text-sidebar-muted group-hover:text-sidebar-foreground')}
            strokeWidth={1.9}
          />
          <span className={cn('flex-1 truncate', collapsed && 'lg:hidden')}>{item.label}</span>
          {count > 0 && (
            <span
              className={cn(
                'min-w-[22px] rounded-full px-1.5 py-px text-center text-[12px] font-bold tabular-nums',
                item.badge === 'overdue' ? 'bg-red-500/90 text-white' : 'bg-amber-400/90 text-slate-950',
                // Folded: a small dot on the icon instead of the number.
                collapsed && 'lg:absolute lg:right-3 lg:top-2 lg:h-2.5 lg:w-2.5 lg:min-w-0 lg:p-0 lg:text-[0px] lg:ring-2 lg:ring-sidebar'
              )}
            >
              {count}
            </span>
          )}
        </>
      )}
    </NavLink>
    </RailTip>
  );
}

