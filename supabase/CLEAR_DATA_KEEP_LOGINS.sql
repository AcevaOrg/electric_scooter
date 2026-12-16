-- =============================================================================
-- CLEAR ALL SHOWROOM DATA, KEEP LOGINS AND STORE SETTINGS
-- =============================================================================
-- WARNING: this deletes data for good. It cannot be undone.
--
-- Deletes: scooter models, scooters, parts, stock adjustments, suppliers, customers,
--          purchase invoices and returns, sales and bookings, installments, trade-ins,
--          registrations, warranty claims, receipts and payments, expenses, recurring
--          expenses, WhatsApp/SMS log, photos and documents, activity log.
-- Keeps:   every login (auth.users) and staff role (public.user_roles),
--          store settings (name, logo, printing, lists), branches,
--          cash / bank / wallet accounts (their opening balance is set to 0).
--
-- BEFORE running:
--   1. On one PC: Settings > Data & sync > download a backup (keep it safe).
--   2. Close the app on EVERY PC. A PC left open can send old rows back after the wipe.
-- Run: Supabase dashboard > SQL Editor > New query > paste this whole file > Run.
-- AFTER running: on every PC, empty the app's own copy before opening it again
--   (close the app, delete the folder  %APPDATA%\escooter-showroom-pos\IndexedDB ,
--   then open the app; it downloads the empty data). Do not delete the whole folder:
--   it also holds the sign-in and this PC's letter in document numbers.
-- =============================================================================

begin;

truncate table
  public.models,
  public.units,
  public.parts,
  public.part_adjustments,
  public.suppliers,
  public.customers,
  public.purchase_invoices,
  public.purchase_returns,
  public.sales,
  public.installments,
  public.trade_ins,
  public.registrations,
  public.warranty_claims,
  public.payments,
  public.expenses,
  public.recurring_expenses,
  public.messages,
  public.attachments,
  public.audit_log;

-- Start the money accounts from zero (the trigger stamps updated_at, so every PC picks this up).
update public.accounts set opening_balance = 0 where coalesce(opening_balance, 0) <> 0;

commit;

-- Check: every data table shows 0, and the logins are still there.
select 'logins (auth.users)' as what, count(*) as how_many from auth.users
union all select 'staff roles (user_roles)', count(*) from public.user_roles
union all select 'branches (kept)', count(*) from public.branches
union all select 'accounts (kept)', count(*) from public.accounts
union all select 'settings (kept)', count(*) from public.settings
union all select 'customers', count(*) from public.customers
union all select 'suppliers', count(*) from public.suppliers
union all select 'models', count(*) from public.models
union all select 'units', count(*) from public.units
union all select 'parts', count(*) from public.parts
union all select 'sales', count(*) from public.sales
union all select 'payments', count(*) from public.payments
union all select 'expenses', count(*) from public.expenses
union all select 'registrations', count(*) from public.registrations;
