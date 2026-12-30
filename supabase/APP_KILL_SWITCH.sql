-- ============================================================================
-- Vendor ON / OFF switch (remote kill switch)
-- ============================================================================
-- Lets the vendor (the owner of this Supabase project) turn the whole showroom system OFF, for
-- example when a client has not paid, and ON again later. OFF hides all showroom data behind Row
-- Level Security and signs everybody out; ON brings everything back. NOTHING is deleted.
--
-- INSTALL (once per customer project, after SHOWROOM_SETUP.sql):
--   1. Supabase dashboard > SQL Editor > New query > paste this whole file > Run.
--   2. Set your password in a NEW query (do not save it in this file: the repository is public).
--      Change MyPassword123 (at least 6 characters, keep the quotes) and Run:
--
--        insert into private.vendor_secret (id, password_hash)
--        values (1, extensions.crypt('MyPassword123', extensions.gen_salt('bf', 10)))
--        on conflict (id) do update set password_hash = excluded.password_hash;
--
--      Check: select count(*) from private.vendor_secret;   -- shows 1
--      Forgot it? Run the same query again with a new password.
--   3. Deploy the updated supabase/functions/manage-users, so adding or changing users is
--      refused while the system is OFF.
--
-- TURN OFF / ON:
--   In the app, on any screen, press Ctrl + Shift + F12 (or Ctrl + Shift + Alt + L), type the
--   password, press "Turn OFF" or "Turn ON". "Check status" shows the state, "Change password"
--   changes the password.
--   Backup (always works): Table Editor > app_control > is_enabled = false (OFF) / true (ON).
--   Locked after 5 wrong tries? Wait 15 minutes, or run: delete from private.vendor_attempts;
--
-- The client cannot change the switch: there is no write rule for it, and the Supabase login
-- and service key stay with the vendor. Safe to run again. SHOWROOM_SETUP.sql locks tables added
-- by later updates by itself (it calls private.app_lock_tables() when this file has been run).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. The switch (exactly one row). Everybody may read it, even before signing in, so the
--    sign-in screen can show the message. Nobody may change it from the app.
-- ---------------------------------------------------------------------------
create table if not exists public.app_control (
  id integer primary key default 1,
  is_enabled boolean not null default true,
  message text not null default 'This system is turned off. Please contact the vendor.',
  updated_at timestamptz not null default now(),
  constraint app_control_single_row check (id = 1)
);

insert into public.app_control (id, is_enabled) values (1, true)
on conflict (id) do nothing;

alter table public.app_control enable row level security;

drop policy if exists "Anyone can read app_control" on public.app_control;
create policy "Anyone can read app_control" on public.app_control
  for select to anon, authenticated using (true);

-- Deliberately no insert / update / delete policy, and no write grants either.
revoke insert, update, delete, truncate on public.app_control from anon, authenticated;
grant select on public.app_control to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. What the lock asks. In the private schema (not reachable through the API). SECURITY DEFINER,
--    so it can read the switch whoever asks. Signed-in users already have USAGE on the schema
--    (SHOWROOM_SETUP.sql); anon has no showroom rows to lock, so it gets nothing here.
-- ---------------------------------------------------------------------------
create schema if not exists private;

create or replace function private.app_enabled()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select is_enabled from public.app_control where id = 1), true);
$$;

revoke execute on function private.app_enabled() from public, anon;
grant execute on function private.app_enabled() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The real lock: a RESTRICTIVE policy on every public table with RLS. Restrictive policies are
--    ANDed with the table's own rules, so those stay as they are, plus "and the system is ON".
--    user_roles stays readable, so signing in can still tell who someone is (the app then signs
--    them out with the vendor's message). The showroom_push upload runs as the user
--    (security invoker), so it is locked by the same policy.
-- ---------------------------------------------------------------------------
create or replace function private.app_lock_tables()
returns void
language plpgsql
set search_path = ''
as $$
declare
  t record;
  skip text[] := array['app_control', 'user_roles'];
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity and c.relname <> all (skip)
  loop
    execute format('drop policy if exists %I on public.%I', 'App must be enabled', t.relname);
    execute format(
      'create policy %I on public.%I as restrictive for all to authenticated '
      || 'using ((select private.app_enabled())) with check ((select private.app_enabled()))',
      'App must be enabled', t.relname
    );
  end loop;

  -- Tables without RLS are open to anyone with the public key and cannot be locked this way.
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity
  loop
    raise warning 'Table public.% has Row Level Security turned off: it is NOT locked by the switch.', t.relname;
  end loop;
end;
$$;

revoke execute on function private.app_lock_tables() from public, anon, authenticated;

select private.app_lock_tables();

-- ---------------------------------------------------------------------------
-- 4. Turning the system ON / OFF from the app, with the vendor's password. Only a bcrypt hash is
--    stored, here in the database, never in the app. After 5 wrong tries in 15 minutes the panel
--    is locked for 15 minutes (the dashboard always works).
-- ---------------------------------------------------------------------------
create extension if not exists pgcrypto with schema extensions;

create table if not exists private.vendor_secret (
  id integer primary key default 1,
  password_hash text not null,
  constraint vendor_secret_single_row check (id = 1)
);

create table if not exists private.vendor_attempts (
  id bigserial primary key,
  attempted_at timestamptz not null default now(),
  success boolean not null
);

revoke all on private.vendor_secret from public, anon, authenticated;
revoke all on private.vendor_attempts from public, anon, authenticated;

-- Null when the password is right, otherwise 'locked', 'not_configured' or 'wrong_password'.
create or replace function private.vendor_check_password(p_password text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_hash text;
  v_recent_failures integer;
begin
  delete from private.vendor_attempts where attempted_at < now() - interval '1 day';

  select count(*) into v_recent_failures
  from private.vendor_attempts
  where not success and attempted_at > now() - interval '15 minutes';
  if v_recent_failures >= 5 then
    return 'locked';
  end if;

  select password_hash into v_hash from private.vendor_secret where id = 1;
  if v_hash is null then
    return 'not_configured';
  end if;

  if p_password is null or extensions.crypt(p_password, v_hash) <> v_hash then
    insert into private.vendor_attempts (success) values (false);
    return 'wrong_password';
  end if;

  insert into private.vendor_attempts (success) values (true);
  return null;
end;
$$;

revoke execute on function private.vendor_check_password(text) from public, anon, authenticated;

-- Turns the system ON (p_enabled = true) or OFF (false); null only reports the state.
drop function if exists public.vendor_set_app_enabled(text, boolean, text);

create function public.vendor_set_app_enabled(
  p_password text,
  p_enabled boolean default null,
  p_message text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_row public.app_control%rowtype;
begin
  v_error := private.vendor_check_password(p_password);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;

  if p_enabled is not null then
    insert into public.app_control (id, is_enabled)
    values (1, p_enabled)
    on conflict (id) do update
      set is_enabled = excluded.is_enabled,
          message = coalesce(nullif(left(btrim(p_message), 500), ''), public.app_control.message),
          updated_at = now();
  end if;

  select * into v_row from public.app_control where id = 1;
  return jsonb_build_object(
    'ok', true,
    'is_enabled', coalesce(v_row.is_enabled, true),
    'message', v_row.message,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke execute on function public.vendor_set_app_enabled(text, boolean, text) from public;
grant execute on function public.vendor_set_app_enabled(text, boolean, text) to anon, authenticated;

-- Changes the password from the app (needs the current one).
create or replace function public.vendor_change_password(p_password text, p_new_password text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_error text;
begin
  v_error := private.vendor_check_password(p_password);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;

  if p_new_password is null or length(p_new_password) < 6 then
    return jsonb_build_object('ok', false, 'error', 'too_short');
  end if;

  update private.vendor_secret
  set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10))
  where id = 1;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.vendor_change_password(text, text) from public;
grant execute on function public.vendor_change_password(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
