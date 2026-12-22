-- =============================================================================
-- Silver Arrow F1 Ticket Booking — Migration 002: Production Architecture Upgrade
-- Non-destructive & idempotent: preserves all existing users, races, and bookings.
-- Run in Supabase Dashboard → SQL Editor → New query → Run
-- =============================================================================

create extension if not exists pgcrypto;

-- ─── 1. Role-Based Access Control (RBAC) ────────────────────────────────────
create table if not exists public.user_roles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  role text not null default 'customer' check (role in ('customer', 'support_agent', 'inventory_manager', 'admin', 'super_admin')),
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now()
);

alter table public.user_roles enable row level security;

create or replace function public.current_user_role()
returns text
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select role from public.user_roles where user_id = auth.uid()), 'customer');
$$;

create or replace function public.has_role(p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role = any(p_roles)
  );
$$;

create or replace function public.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_role(array['support_agent', 'inventory_manager', 'admin', 'super_admin']);
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.has_role(array['admin', 'super_admin']);
$$;

drop policy if exists "user_roles_select_own_or_admin" on public.user_roles;
create policy "user_roles_select_own_or_admin"
  on public.user_roles for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin());

drop policy if exists "user_roles_super_admin_manage" on public.user_roles;
create policy "user_roles_super_admin_manage"
  on public.user_roles for all
  to authenticated
  using (public.has_role(array['super_admin']))
  with check (public.has_role(array['super_admin']));

-- Ensure new signups always receive lowest-privilege 'customer' role
create or replace function public.handle_new_user_role()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.user_roles (user_id, role)
  values (new.id, 'customer')
  on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_role on auth.users;
create trigger on_auth_user_created_role
  after insert on auth.users
  for each row execute function public.handle_new_user_role();

-- Backfill existing users as customers (idempotent)
insert into public.user_roles (user_id, role)
select id, 'customer' from auth.users
on conflict (user_id) do nothing;

-- ─── 2. Seasons, Circuits, Races & Sessions ─────────────────────────────────
create table if not exists public.seasons (
  id text primary key,
  year integer not null unique check (year between 2020 and 2100),
  label text not null,
  is_current boolean not null default false,
  status text not null default 'upcoming' check (status in ('previous', 'current', 'upcoming', 'archived')),
  data_source text not null default 'sample_seed',
  source_attribution text not null default 'Sample seed — verify against official calendar before live sales',
  updated_at timestamptz not null default now()
);

alter table public.seasons enable row level security;

drop policy if exists "seasons_public_read" on public.seasons;
create policy "seasons_public_read" on public.seasons for select to anon, authenticated using (true);

drop policy if exists "seasons_admin_write" on public.seasons;
create policy "seasons_admin_write" on public.seasons for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

insert into public.seasons (id, year, label, is_current, status, data_source, source_attribution)
values
  ('season-2026', 2026, '2026 Season', true, 'current', 'sample_seed', 'Sample catalogue — verify rounds/dates with official calendar provider before live ticket sales'),
  ('season-2027', 2027, '2027 Season', false, 'upcoming', 'pending_official_calendar', 'Awaiting official calendar import')
on conflict (id) do nothing;

create table if not exists public.circuits (
  id text primary key,
  name text not null,
  city text not null,
  country text not null,
  country_code text not null default '',
  continent text not null default 'europe' check (continent in ('asia-pacific', 'europe', 'americas', 'middle-east', 'africa')),
  length_km numeric(6,3),
  timezone text not null default 'UTC',
  airport_info text not null default '',
  transport_info text not null default '',
  parking_info text not null default '',
  travel_guidance text not null default '',
  preview_image_url text,
  preview_360_url text,
  asset_license_note text not null default 'No licensed circuit media configured',
  updated_at timestamptz not null default now()
);

alter table public.circuits enable row level security;

drop policy if exists "circuits_public_read" on public.circuits;
create policy "circuits_public_read" on public.circuits for select to anon, authenticated using (true);

drop policy if exists "circuits_admin_write" on public.circuits;
create policy "circuits_admin_write" on public.circuits for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

-- Non-destructively upgrade existing public.races table
alter table public.races add column if not exists season_id text references public.seasons(id);
alter table public.races add column if not exists season_year integer not null default 2026;
alter table public.races add column if not exists circuit_id text references public.circuits(id);
alter table public.races add column if not exists continent text;
alter table public.races add column if not exists event_start timestamptz;
alter table public.races add column if not exists event_end timestamptz;
alter table public.races add column if not exists timezone text not null default 'UTC';
alter table public.races add column if not exists race_status text not null default 'scheduled';
alter table public.races add column if not exists is_published boolean not null default true;
alter table public.races add column if not exists image_url text;
alter table public.races add column if not exists hospitality_notes text not null default '';
alter table public.races add column if not exists data_source text not null default 'sample_seed';
alter table public.races add column if not exists source_attribution text not null default 'Sample seed — verify dates & schedules with an official calendar source before live sales';
alter table public.races add column if not exists updated_at timestamptz not null default now();

-- Backfill season_id and continent for existing seeded races
update public.races
set
  season_id = coalesce(season_id, 'season-2026'),
  continent = coalesce(continent, region),
  event_start = coalesce(event_start, (iso_date - interval '2 days')::timestamptz),
  event_end = coalesce(event_end, (iso_date + interval '1 day')::timestamptz)
where season_id is null or continent is null or event_start is null;

-- Update races RLS so unpublished races are visible only to staff
drop policy if exists "races_public_read" on public.races;
create policy "races_public_read"
  on public.races for select
  to anon, authenticated
  using (is_published = true or public.is_staff());

drop policy if exists "races_admin_write" on public.races;
create policy "races_admin_write"
  on public.races for all
  to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

create table if not exists public.race_sessions (
  id uuid primary key default gen_random_uuid(),
  race_id text not null references public.races(id) on delete cascade,
  session_type text not null check (session_type in ('FP1', 'FP2', 'FP3', 'SPRINT_QUALI', 'SPRINT', 'QUALIFYING', 'RACE')),
  label text not null,
  starts_at timestamptz,
  ends_at timestamptz,
  status text not null default 'scheduled' check (status in ('scheduled', 'delayed', 'live', 'completed', 'cancelled')),
  data_source text not null default 'sample_seed',
  unique (race_id, session_type)
);

alter table public.race_sessions enable row level security;
drop policy if exists "race_sessions_public_read" on public.race_sessions;
create policy "race_sessions_public_read" on public.race_sessions for select to anon, authenticated using (true);
drop policy if exists "race_sessions_admin_write" on public.race_sessions;
create policy "race_sessions_admin_write" on public.race_sessions for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

-- ─── 3. Relational Inventory, Grandstands, Seats & Holds ────────────────────
create table if not exists public.ticket_categories (
  id text primary key,
  name text not null,
  description text not null default '',
  reserved boolean not null default false,
  prefix text not null default 'GA',
  perks jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  is_active boolean not null default true
);

alter table public.ticket_categories enable row level security;
drop policy if exists "ticket_categories_public_read" on public.ticket_categories;
create policy "ticket_categories_public_read" on public.ticket_categories for select to anon, authenticated using (true);
drop policy if exists "ticket_categories_admin_write" on public.ticket_categories;
create policy "ticket_categories_admin_write" on public.ticket_categories for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

insert into public.ticket_categories (id, name, description, reserved, prefix, perks, sort_order) values
  ('ga', 'General Admission', 'Open banking zones with big-screen viewing', false, 'GA', '["Open banking zones","Trackside giant screens","Fan zone access"]'::jsonb, 1),
  ('grandstand', 'Trackside Grandstand', 'Covered reserved seating along key straights and chicanes', true, 'GS', '["Covered reserved seat","Dedicated concourse","Illustrative seat map"]'::jsonb, 2),
  ('platinum', 'Turn 1 Platinum', 'Elevated sightline overlooking prime braking and overtaking zones', true, 'T1', '["Prime corner sightline","Padded shaded seating","Fast-track entry lane"]'::jsonb, 3),
  ('vip', 'Hospitality Lounge Package', 'Independent hospitality suite package (availability & inclusions verified per event)', true, 'VP', '["Hospitality lounge access","Catering & beverages per terms","Reserved terrace seating"]'::jsonb, 4)
on conflict (id) do nothing;

create table if not exists public.grandstands (
  id uuid primary key default gen_random_uuid(),
  race_id text not null references public.races(id) on delete cascade,
  category_id text not null references public.ticket_categories(id),
  name text not null,
  section_code text not null,
  is_illustrative_map boolean not null default true,
  accessible_available boolean not null default false,
  unique (race_id, section_code)
);

alter table public.grandstands enable row level security;
drop policy if exists "grandstands_public_read" on public.grandstands;
create policy "grandstands_public_read" on public.grandstands for select to anon, authenticated using (true);
drop policy if exists "grandstands_admin_write" on public.grandstands;
create policy "grandstands_admin_write" on public.grandstands for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

create table if not exists public.seats (
  id uuid primary key default gen_random_uuid(),
  race_id text not null references public.races(id) on delete cascade,
  tier_id text not null references public.ticket_categories(id),
  seat_code text not null,
  row_label text not null,
  seat_number integer not null,
  is_accessible boolean not null default false,
  status text not null default 'available' check (status in ('available', 'held', 'sold', 'unavailable')),
  unique (race_id, tier_id, seat_code)
);

alter table public.seats enable row level security;
drop policy if exists "seats_public_read" on public.seats;
create policy "seats_public_read" on public.seats for select to anon, authenticated using (true);
drop policy if exists "seats_admin_write" on public.seats;
create policy "seats_admin_write" on public.seats for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

create table if not exists public.inventory (
  id uuid primary key default gen_random_uuid(),
  race_id text not null references public.races(id) on delete cascade,
  tier_id text not null references public.ticket_categories(id),
  unit_price_cents integer not null check (unit_price_cents >= 0),
  currency text not null default 'USD',
  capacity integer not null check (capacity >= 0),
  sold_count integer not null default 0 check (sold_count >= 0),
  held_count integer not null default 0 check (held_count >= 0),
  is_active boolean not null default true,
  updated_at timestamptz not null default now(),
  unique (race_id, tier_id)
);

alter table public.inventory enable row level security;
drop policy if exists "inventory_public_read" on public.inventory;
create policy "inventory_public_read" on public.inventory for select to anon, authenticated using (true);
drop policy if exists "inventory_admin_write" on public.inventory;
create policy "inventory_admin_write" on public.inventory for all to authenticated
  using (public.has_role(array['inventory_manager', 'admin', 'super_admin']))
  with check (public.has_role(array['inventory_manager', 'admin', 'super_admin']));

create table if not exists public.seat_holds (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  race_id text not null references public.races(id) on delete cascade,
  tier_id text not null,
  seats text[] not null default '{}',
  quantity integer not null check (quantity between 1 and 8),
  status text not null default 'ACTIVE' check (status in ('ACTIVE', 'CONVERTED', 'RELEASED', 'EXPIRED')),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists seat_holds_active_idx on public.seat_holds(race_id, tier_id, status, expires_at);

alter table public.seat_holds enable row level security;
drop policy if exists "seat_holds_select_own_or_staff" on public.seat_holds;
create policy "seat_holds_select_own_or_staff"
  on public.seat_holds for select
  to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- ─── 4. Disable Legacy Unauthorised Demo Promo Codes ────────────────────────
alter table public.promo_codes add column if not exists starts_at timestamptz;
alter table public.promo_codes add column if not exists expires_at timestamptz;
alter table public.promo_codes add column if not exists max_redemptions integer;
alter table public.promo_codes add column if not exists redeemed_count integer not null default 0;
alter table public.promo_codes add column if not exists per_user_limit integer not null default 1;
alter table public.promo_codes add column if not exists race_id text references public.races(id);
alter table public.promo_codes add column if not exists tier_id text;
alter table public.promo_codes add column if not exists is_demo boolean not null default false;

-- Deactivate seeded demo promotions by default per commercial authorisation rule
update public.promo_codes
set active = false, is_demo = true
where code in ('PETRONAS15', 'SILVER10', 'W16VIP');

drop policy if exists "promo_codes_admin_manage" on public.promo_codes;
create policy "promo_codes_admin_manage"
  on public.promo_codes for all
  to authenticated
  using (public.is_admin())
  with check (public.is_admin());

-- ─── 5. Upgrade Bookings State Machine & Add Payments/Tickets/Refunds ───────
alter table public.bookings add column if not exists season_year integer not null default 2026;
alter table public.bookings add column if not exists currency text not null default 'USD';
alter table public.bookings add column if not exists tax_amount integer not null default 0;
alter table public.bookings add column if not exists idempotency_key text;
alter table public.bookings add column if not exists hold_id uuid references public.seat_holds(id) on delete set null;
alter table public.bookings add column if not exists price_breakdown jsonb not null default '{}'::jsonb;
alter table public.bookings add column if not exists is_test_transaction boolean not null default false;
alter table public.bookings add column if not exists payment_verified_at timestamptz;
alter table public.bookings add column if not exists updated_at timestamptz not null default now();

create unique index if not exists bookings_idempotency_key_idx
  on public.bookings(idempotency_key) where idempotency_key is not null;

-- Expand allowed booking statuses non-destructively
alter table public.bookings drop constraint if exists bookings_status_check;
alter table public.bookings add constraint bookings_status_check check (
  status in (
    'PENDING',
    'AWAITING_PAYMENT',
    'PAYMENT_PROCESSING',
    'CONFIRMED',
    'PAYMENT_FAILED',
    'EXPIRED',
    'CANCELLED',
    'REFUND_PENDING',
    'PARTIALLY_REFUNDED',
    'REFUNDED'
  )
);

drop policy if exists "bookings_select_own" on public.bookings;
create policy "bookings_select_own_or_staff"
  on public.bookings for select
  to authenticated
  using (auth.uid() = user_id or public.is_staff());

create table if not exists public.booking_items (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  item_type text not null check (item_type in ('ticket', 'addon', 'fee', 'tax', 'discount')),
  label text not null,
  unit_amount integer not null,
  quantity integer not null default 1,
  total_amount integer not null,
  metadata jsonb not null default '{}'::jsonb
);

alter table public.booking_items enable row level security;
drop policy if exists "booking_items_select_own_or_staff" on public.booking_items;
create policy "booking_items_select_own_or_staff"
  on public.booking_items for select
  to authenticated
  using (
    exists (select 1 from public.bookings b where b.id = booking_id and (b.user_id = auth.uid() or public.is_staff()))
  );

-- Promo redemptions ledger
create table if not exists public.promo_redemptions (
  id uuid primary key default gen_random_uuid(),
  promo_code text not null references public.promo_codes(code),
  user_id uuid not null references auth.users(id) on delete cascade,
  booking_id uuid not null references public.bookings(id) on delete cascade,
  discount_amount integer not null,
  created_at timestamptz not null default now(),
  unique (promo_code, booking_id)
);

alter table public.promo_redemptions enable row level security;
drop policy if exists "promo_redemptions_select_own_or_admin" on public.promo_redemptions;
create policy "promo_redemptions_select_own_or_admin"
  on public.promo_redemptions for select
  to authenticated
  using (user_id = auth.uid() or public.is_admin());

-- Digital tickets with opaque SHA-256 QR token hash (NO PII inside QR!)
create table if not exists public.tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_code text not null unique,
  booking_id uuid not null references public.bookings(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  race_id text not null references public.races(id),
  tier_id text not null,
  tier_name text not null,
  seat_code text not null,
  holder_name text not null,
  qr_token_hash text not null unique,
  status text not null default 'VALID' check (status in ('VALID', 'CHECKED_IN', 'CANCELLED', 'REFUNDED')),
  issued_at timestamptz not null default now(),
  checked_in_at timestamptz,
  checked_in_by uuid references auth.users(id)
);

create index if not exists tickets_booking_idx on public.tickets(booking_id);
create index if not exists tickets_user_idx on public.tickets(user_id);

alter table public.tickets enable row level security;
drop policy if exists "tickets_select_own_or_staff" on public.tickets;
create policy "tickets_select_own_or_staff"
  on public.tickets for select
  to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- Payments ledger (never stores raw card numbers or CVVs!)
create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  provider_order_id text unique,
  provider_payment_id text unique,
  amount_minor integer not null check (amount_minor >= 0),
  currency text not null default 'USD',
  status text not null default 'CREATED' check (status in ('CREATED', 'PENDING', 'AUTHORIZED', 'CAPTURED', 'FAILED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED')),
  is_test boolean not null default false,
  failure_reason text,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.payments enable row level security;
drop policy if exists "payments_select_own_or_staff" on public.payments;
create policy "payments_select_own_or_staff"
  on public.payments for select
  to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- Idempotent webhook event log (service_role writes only)
create table if not exists public.webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  event_id text not null,
  event_type text not null,
  status text not null default 'RECEIVED',
  payload_summary jsonb not null default '{}'::jsonb,
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (provider, event_id)
);

alter table public.webhook_events enable row level security;
drop policy if exists "webhook_events_admin_read" on public.webhook_events;
create policy "webhook_events_admin_read"
  on public.webhook_events for select
  to authenticated
  using (public.is_admin());

-- Refunds table
create table if not exists public.refunds (
  id uuid primary key default gen_random_uuid(),
  booking_id uuid not null references public.bookings(id) on delete cascade,
  payment_id uuid references public.payments(id) on delete set null,
  user_id uuid not null references auth.users(id) on delete cascade,
  provider_refund_id text unique,
  amount_minor integer not null check (amount_minor >= 0),
  currency text not null default 'USD',
  reason text not null default '',
  status text not null default 'REQUESTED' check (status in ('REQUESTED', 'APPROVED', 'PENDING', 'PROCESSED', 'FAILED', 'REJECTED')),
  requested_by uuid references auth.users(id),
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.refunds enable row level security;
drop policy if exists "refunds_select_own_or_staff" on public.refunds;
create policy "refunds_select_own_or_staff"
  on public.refunds for select
  to authenticated
  using (user_id = auth.uid() or public.is_staff());

-- ─── 6. Customer Engagement, Support, Notifications & Audit Tables ──────────
create table if not exists public.wishlists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  race_id text not null references public.races(id) on delete cascade,
  tier_id text,
  created_at timestamptz not null default now(),
  unique (user_id, race_id)
);

alter table public.wishlists enable row level security;
drop policy if exists "wishlists_own" on public.wishlists;
create policy "wishlists_own"
  on public.wishlists for all
  to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  type text not null default 'info',
  title text not null,
  body text not null default '',
  is_read boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.notifications enable row level security;
drop policy if exists "notifications_select_update_own" on public.notifications;
create policy "notifications_select_update_own"
  on public.notifications for select to authenticated using (user_id = auth.uid());
drop policy if exists "notifications_update_own" on public.notifications;
create policy "notifications_update_own"
  on public.notifications for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

create table if not exists public.support_tickets (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  booking_id uuid references public.bookings(id) on delete set null,
  subject text not null,
  category text not null default 'booking',
  status text not null default 'OPEN' check (status in ('OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED')),
  priority text not null default 'NORMAL' check (priority in ('LOW', 'NORMAL', 'HIGH')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.support_tickets enable row level security;
drop policy if exists "support_tickets_select" on public.support_tickets;
create policy "support_tickets_select"
  on public.support_tickets for select to authenticated using (user_id = auth.uid() or public.is_staff());
drop policy if exists "support_tickets_insert" on public.support_tickets;
create policy "support_tickets_insert"
  on public.support_tickets for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "support_tickets_staff_update" on public.support_tickets;
create policy "support_tickets_staff_update"
  on public.support_tickets for update to authenticated using (public.is_staff()) with check (public.is_staff());

create table if not exists public.support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.support_tickets(id) on delete cascade,
  sender_id uuid not null references auth.users(id) on delete cascade,
  sender_role text not null default 'customer',
  body text not null,
  created_at timestamptz not null default now()
);

alter table public.support_messages enable row level security;
drop policy if exists "support_messages_select" on public.support_messages;
create policy "support_messages_select"
  on public.support_messages for select to authenticated
  using (exists (select 1 from public.support_tickets t where t.id = ticket_id and (t.user_id = auth.uid() or public.is_staff())));
drop policy if exists "support_messages_insert" on public.support_messages;
create policy "support_messages_insert"
  on public.support_messages for insert to authenticated
  with check (
    sender_id = auth.uid()
    and exists (select 1 from public.support_tickets t where t.id = ticket_id and (t.user_id = auth.uid() or public.is_staff()))
  );

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid references auth.users(id) on delete set null,
  actor_role text not null default 'system',
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.audit_logs enable row level security;
drop policy if exists "audit_logs_admin_read" on public.audit_logs;
create policy "audit_logs_admin_read" on public.audit_logs for select to authenticated using (public.is_admin());

create table if not exists public.email_logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  recipient text not null,
  template text not null,
  provider text not null default 'unconfigured',
  provider_message_id text,
  status text not null default 'QUEUED' check (status in ('QUEUED', 'SENT', 'FAILED', 'SKIPPED_UNCONFIGURED')),
  error_message text,
  created_at timestamptz not null default now()
);

alter table public.email_logs enable row level security;
drop policy if exists "email_logs_admin_read" on public.email_logs;
create policy "email_logs_admin_read" on public.email_logs for select to authenticated using (public.is_admin());

create table if not exists public.admin_activity (
  id uuid primary key default gen_random_uuid(),
  admin_id uuid not null references auth.users(id) on delete cascade,
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.admin_activity enable row level security;
drop policy if exists "admin_activity_admin_read" on public.admin_activity;
create policy "admin_activity_admin_read" on public.admin_activity for select to authenticated using (public.is_admin());

-- Allow staff to read customer profiles for support/admin tasks
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own_or_staff"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id or public.is_staff());

-- ─── 7. Atomic Seat Hold & Expiration RPCs ──────────────────────────────────
create or replace function public.release_expired_holds()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_released integer;
begin
  update public.seat_holds
  set status = 'EXPIRED'
  where status = 'ACTIVE' and expires_at <= now();
  get diagnostics v_released = row_count;

  -- Expire unpaid bookings whose hold expired (never expire PROCESSING/CONFIRMED)
  update public.bookings b
  set status = 'EXPIRED', updated_at = now()
  from public.seat_holds h
  where b.hold_id = h.id
    and h.status = 'EXPIRED'
    and b.status in ('PENDING', 'AWAITING_PAYMENT');

  return v_released;
end;
$$;

revoke all on function public.release_expired_holds() from public;
grant execute on function public.release_expired_holds() to authenticated, service_role;

create or replace function public.hold_seats(
  p_race_id text,
  p_tier_id text,
  p_quantity integer,
  p_seats text[]
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_race public.races%rowtype;
  v_tier jsonb;
  v_reserved boolean;
  v_prefix text;
  v_clean_seats text[] := '{}';
  v_sold_seats text[] := '{}';
  v_held_seats text[] := '{}';
  v_seat text;
  v_hold public.seat_holds%rowtype;
begin
  if v_uid is null then
    raise exception 'Please sign in to hold seats.' using errcode = '28000';
  end if;
  if p_quantity is null or p_quantity < 1 or p_quantity > 8 then
    raise exception 'Quantity must be between 1 and 8.';
  end if;

  perform public.release_expired_holds();

  -- Release user's prior active hold for same race/tier
  update public.seat_holds
  set status = 'RELEASED'
  where user_id = v_uid and race_id = p_race_id and status = 'ACTIVE';

  select * into v_race from public.races where id = p_race_id for update;
  if not found or not v_race.is_published then
    raise exception 'Race not found or not open for booking.';
  end if;

  select elem into v_tier from jsonb_array_elements(v_race.tiers) elem where elem->>'id' = p_tier_id limit 1;
  if v_tier is null then
    raise exception 'Ticket tier not found.';
  end if;

  v_reserved := coalesce((v_tier->>'reserved')::boolean, false);
  v_prefix := v_tier->>'prefix';

  if v_reserved then
    select coalesce(array_agg(distinct upper(trim(s))), '{}') into v_clean_seats
    from unnest(coalesce(p_seats, '{}')) s where trim(s) <> '';

    if coalesce(array_length(v_clean_seats, 1), 0) <> p_quantity then
      raise exception 'Please select exactly % seat(s).', p_quantity;
    end if;

    select coalesce(array_agg(val), '{}') into v_sold_seats
    from jsonb_array_elements_text(coalesce(v_race.booked_seats->p_tier_id, '[]'::jsonb)) val;

    select coalesce(array_agg(s), '{}') into v_held_seats
    from public.seat_holds h, unnest(h.seats) s
    where h.race_id = p_race_id and h.tier_id = p_tier_id and h.status = 'ACTIVE' and h.expires_at > now() and h.user_id <> v_uid;

    foreach v_seat in array v_clean_seats loop
      if v_seat !~ ('^' || v_prefix || '-[ABCD]0[1-8]$') then
        raise exception 'Invalid seat code: %', v_seat;
      end if;
      if v_seat = any(v_sold_seats) then
        raise exception 'Seat % is already sold.', v_seat;
      end if;
      if v_seat = any(v_held_seats) then
        raise exception 'Seat % is temporarily held by another customer.', v_seat;
      end if;
    end loop;
  else
    if ((v_tier->>'remaining')::integer - coalesce((select sum(quantity) from public.seat_holds where race_id = p_race_id and tier_id = p_tier_id and status = 'ACTIVE' and expires_at > now() and user_id <> v_uid), 0)) < p_quantity then
      raise exception 'Insufficient tickets available for this pass.';
    end if;
    v_clean_seats := array_fill('GA-ZONE'::text, array[p_quantity]);
  end if;

  insert into public.seat_holds (user_id, race_id, tier_id, seats, quantity, status, expires_at)
  values (v_uid, p_race_id, p_tier_id, v_clean_seats, p_quantity, 'ACTIVE', now() + interval '10 minutes')
  returning * into v_hold;

  return to_jsonb(v_hold);
end;
$$;

revoke all on function public.hold_seats(text, text, integer, text[]) from public;
grant execute on function public.hold_seats(text, text, integer, text[]) to authenticated;

-- ─── 8. Create Pending Booking RPC (NEVER confirms without verified payment!) ──
create or replace function public.create_pending_booking(
  p_race_id text,
  p_tier_id text,
  p_pass_id text,
  p_quantity integer,
  p_seats text[],
  p_add_ons text[],
  p_promo_code text,
  p_holder_name text,
  p_holder_email text,
  p_holder_phone text,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.bookings%rowtype;
  v_race public.races%rowtype;
  v_tier jsonb;
  v_hold_json jsonb;
  v_hold_id uuid;
  v_seats text[];
  v_pass_factor numeric;
  v_pass_label text;
  v_unit_price integer;
  v_ticket_subtotal integer;
  v_addon_id text;
  v_addon_total integer := 0;
  v_addons_json jsonb := '[]'::jsonb;
  v_seen_addons text[] := '{}';
  v_subtotal integer;
  v_discount integer := 0;
  v_promo_applied text := null;
  v_promo public.promo_codes%rowtype;
  v_fee integer;
  v_total integer;
  v_ref text;
  v_booking public.bookings%rowtype;
  v_breakdown jsonb;
begin
  if v_uid is null then
    raise exception 'Please sign in to reserve tickets.' using errcode = '28000';
  end if;

  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    select * into v_existing from public.bookings where idempotency_key = trim(p_idempotency_key) and user_id = v_uid;
    if found then
      return jsonb_build_object('booking', to_jsonb(v_existing), 'duplicate', true);
    end if;
  end if;

  -- Atomically validate & hold seats for 10 minutes
  v_hold_json := public.hold_seats(p_race_id, p_tier_id, p_quantity, p_seats);
  v_hold_id := (v_hold_json->>'id')::uuid;
  select coalesce(array_agg(val), '{}') into v_seats from jsonb_array_elements_text(v_hold_json->'seats') val;

  select * into v_race from public.races where id = p_race_id;
  select elem into v_tier from jsonb_array_elements(v_race.tiers) elem where elem->>'id' = p_tier_id limit 1;

  if p_pass_id = 'sun' then
    v_pass_factor := 0.72; v_pass_label := 'Race Day (Sunday)';
  elsif p_pass_id = 'sat' then
    v_pass_factor := 0.45; v_pass_label := 'Qualifying (Saturday)';
  else
    p_pass_id := '3day'; v_pass_factor := 1.00; v_pass_label := '3-Day Weekend Pass';
  end if;

  v_unit_price := round(((v_tier->>'price')::numeric) * v_pass_factor)::integer;
  v_ticket_subtotal := v_unit_price * p_quantity;

  foreach v_addon_id in array coalesce(p_add_ons, '{}') loop
    v_addon_id := lower(trim(v_addon_id));
    if v_addon_id = any(v_seen_addons) then continue; end if;
    v_seen_addons := array_append(v_seen_addons, v_addon_id);
    if v_addon_id = 'pitwalk' then
      v_addon_total := v_addon_total + 85 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'pitwalk', 'label', 'Pit-Lane Walk Access', 'price', 85));
    elsif v_addon_id = 'shuttle' then
      v_addon_total := v_addon_total + 45 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'shuttle', 'label', 'Circuit Shuttle Pass', 'price', 45));
    elsif v_addon_id = 'merch' then
      v_addon_total := v_addon_total + 55 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'merch', 'label', 'Team Cap Bundle', 'price', 55));
    end if;
  end loop;

  v_subtotal := v_ticket_subtotal + v_addon_total;

  if length(trim(coalesce(p_promo_code, ''))) > 0 then
    select * into v_promo from public.promo_codes where code = upper(trim(p_promo_code)) and active = true;
    if not found then
      raise exception 'Promo code % is not active or does not exist.', upper(trim(p_promo_code));
    end if;
    if v_promo.starts_at is not null and now() < v_promo.starts_at then
      raise exception 'Promo code % is not yet active.', v_promo.code;
    end if;
    if v_promo.expires_at is not null and now() > v_promo.expires_at then
      raise exception 'Promo code % has expired.', v_promo.code;
    end if;
    if v_promo.max_redemptions is not null and v_promo.redeemed_count >= v_promo.max_redemptions then
      raise exception 'Promo code % has reached its redemption limit.', v_promo.code;
    end if;
    if v_ticket_subtotal < v_promo.min_subtotal then
      raise exception 'Code % requires a ticket subtotal of at least $%.', v_promo.code, v_promo.min_subtotal;
    end if;
    if v_promo.race_id is not null and v_promo.race_id <> p_race_id then
      raise exception 'Code % is not valid for this Grand Prix.', v_promo.code;
    end if;
    if v_promo.tier_id is not null and v_promo.tier_id <> p_tier_id then
      raise exception 'Code % is not valid for this ticket category.', v_promo.code;
    end if;
    if v_promo.type = 'percent' then
      v_discount := round(v_ticket_subtotal * (v_promo.value / 100.0))::integer;
    else
      v_discount := least(v_ticket_subtotal, v_promo.value::integer);
    end if;
    v_promo_applied := v_promo.code;
  end if;

  v_fee := round(greatest(0, v_subtotal - v_discount) * 0.05)::integer;
  v_total := greatest(0, v_subtotal - v_discount) + v_fee;

  v_breakdown := jsonb_build_object(
    'currency', 'USD',
    'unitPrice', v_unit_price,
    'quantity', p_quantity,
    'ticketSubtotal', v_ticket_subtotal,
    'addOnTotal', v_addon_total,
    'subtotal', v_subtotal,
    'discount', v_discount,
    'serviceFee', v_fee,
    'taxAmount', 0,
    'total', v_total,
    'promoCode', v_promo_applied
  );

  -- Dynamic season-aware booking reference (no hardcoded F1-2026-)
  v_ref := 'SA-' || v_race.season_year::text || '-' || upper(encode(gen_random_bytes(3), 'hex'));

  insert into public.bookings (
    reference, user_id, race_id, season_year, race_name, circuit, city, date_label,
    tier_id, tier_name, pass_id, pass_label, quantity, seats, add_ons,
    promo_code, subtotal, discount, service_fee, tax_amount, total, currency,
    price_breakdown, hold_id, idempotency_key,
    holder_name, holder_email, holder_phone,
    payment_method, payment_brand, payment_last4, status, is_test_transaction
  ) values (
    v_ref, v_uid, v_race.id, v_race.season_year, v_race.name, v_race.circuit, v_race.city, v_race.date_label || ' ' || v_race.season_year::text,
    p_tier_id, v_tier->>'name', p_pass_id, v_pass_label, p_quantity, v_seats, v_addons_json,
    v_promo_applied, v_subtotal, v_discount, v_fee, 0, v_total, 'USD',
    v_breakdown, v_hold_id, nullif(trim(coalesce(p_idempotency_key, '')), ''),
    trim(p_holder_name), trim(p_holder_email), trim(coalesce(p_holder_phone, '')),
    'pending', 'Unpaid', '----', 'AWAITING_PAYMENT', false
  ) returning * into v_booking;

  insert into public.booking_items (booking_id, item_type, label, unit_amount, quantity, total_amount)
  values (v_booking.id, 'ticket', (v_tier->>'name') || ' — ' || v_pass_label, v_unit_price, p_quantity, v_ticket_subtotal);

  insert into public.notifications (user_id, type, title, body)
  values (v_uid, 'booking', 'Reservation Created (Awaiting Payment)', 'Booking ' || v_ref || ' is holding your seats for 10 minutes until payment is verified.');

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_uid, public.current_user_role(), 'booking.created_awaiting_payment', 'booking', v_booking.id::text, jsonb_build_object('reference', v_ref, 'total', v_total));

  return jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'holdExpiresAt', v_hold_json->>'expires_at'
  );
end;
$$;

revoke all on function public.create_pending_booking(text, text, text, integer, text[], text[], text, text, text, text, text) from public;
grant execute on function public.create_pending_booking(text, text, text, integer, text[], text[], text, text, text, text, text) to authenticated;

-- ─── 9. Disable insecure direct create_booking for clients! ─────────────────
-- Legacy clients cannot self-confirm bookings without server-verified payment.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_booking') then
    execute 'revoke all on function public.create_booking(text, text, text, integer, text[], text[], text, text, text, text, text, text, text) from public, anon, authenticated';
  end if;
end $$;

-- ─── 10. Confirm Paid Booking RPC (SERVICE_ROLE ONLY — verified webhooks!) ───
create or replace function public.confirm_paid_booking(
  p_booking_id uuid,
  p_provider text,
  p_provider_order_id text,
  p_provider_payment_id text,
  p_amount_minor integer,
  p_currency text,
  p_is_test boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_booking public.bookings%rowtype;
  v_race public.races%rowtype;
  v_tier jsonb;
  v_reserved boolean;
  v_existing_seats text[];
  v_new_tiers jsonb;
  v_new_booked_seats jsonb;
  v_seat text;
  v_raw_token text;
  v_ticket_code text;
  v_issued_tickets jsonb := '[]'::jsonb;
begin
  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then
    raise exception 'Booking not found.';
  end if;

  if v_booking.status = 'CONFIRMED' then
    return jsonb_build_object('booking', to_jsonb(v_booking), 'alreadyConfirmed', true);
  end if;

  if v_booking.status not in ('PENDING', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING') then
    raise exception 'Booking cannot be confirmed from status %.', v_booking.status;
  end if;

  if p_amount_minor <> (v_booking.total * 100) then
    raise exception 'Payment amount mismatch: expected %, received %.', v_booking.total * 100, p_amount_minor;
  end if;

  if upper(p_currency) <> upper(v_booking.currency) then
    raise exception 'Payment currency mismatch: expected %, received %.', v_booking.currency, p_currency;
  end if;

  select * into v_race from public.races where id = v_booking.race_id for update;
  select elem into v_tier from jsonb_array_elements(v_race.tiers) elem where elem->>'id' = v_booking.tier_id limit 1;
  v_reserved := coalesce((v_tier->>'reserved')::boolean, false);

  if v_reserved then
    select coalesce(array_agg(val), '{}') into v_existing_seats
    from jsonb_array_elements_text(coalesce(v_race.booked_seats->v_booking.tier_id, '[]'::jsonb)) val;

    v_new_booked_seats := jsonb_set(
      coalesce(v_race.booked_seats, '{}'::jsonb),
      array[v_booking.tier_id],
      to_jsonb(v_existing_seats || v_booking.seats),
      true
    );
    v_new_tiers := v_race.tiers;
  else
    select jsonb_agg(
      case
        when elem->>'id' = v_booking.tier_id then jsonb_set(elem, '{remaining}', to_jsonb(greatest(0, (elem->>'remaining')::integer - v_booking.quantity)))
        else elem
      end
    ) into v_new_tiers from jsonb_array_elements(v_race.tiers) elem;
    v_new_booked_seats := v_race.booked_seats;
  end if;

  update public.races set tiers = v_new_tiers, booked_seats = v_new_booked_seats where id = v_race.id;

  if v_booking.hold_id is not null then
    update public.seat_holds set status = 'CONVERTED' where id = v_booking.hold_id;
  end if;

  update public.bookings
  set
    status = 'CONFIRMED',
    payment_method = p_provider,
    payment_brand = initcap(p_provider),
    payment_last4 = right(p_provider_payment_id, 4),
    payment_verified_at = now(),
    is_test_transaction = p_is_test,
    updated_at = now()
  where id = v_booking.id
  returning * into v_booking;

  insert into public.payments (booking_id, user_id, provider, provider_order_id, provider_payment_id, amount_minor, currency, status, is_test)
  values (v_booking.id, v_booking.user_id, p_provider, p_provider_order_id, p_provider_payment_id, p_amount_minor, upper(p_currency), 'CAPTURED', p_is_test)
  on conflict (provider_payment_id) do nothing;

  if v_booking.promo_code is not null then
    insert into public.promo_redemptions (promo_code, user_id, booking_id, discount_amount)
    values (v_booking.promo_code, v_booking.user_id, v_booking.id, v_booking.discount)
    on conflict do nothing;
    update public.promo_codes set redeemed_count = redeemed_count + 1 where code = v_booking.promo_code;
  end if;

  -- Mint one verifiable ticket per seat with opaque SHA-256 QR token hash (NO PII in QR!)
  foreach v_seat in array v_booking.seats loop
    v_raw_token := encode(gen_random_bytes(24), 'hex');
    v_ticket_code := 'TKT-' || v_booking.season_year::text || '-' || upper(encode(gen_random_bytes(4), 'hex'));
    insert into public.tickets (ticket_code, booking_id, user_id, race_id, tier_id, tier_name, seat_code, holder_name, qr_token_hash, status)
    values (v_ticket_code, v_booking.id, v_booking.user_id, v_booking.race_id, v_booking.tier_id, v_booking.tier_name, v_seat, v_booking.holder_name, encode(digest(v_raw_token, 'sha256'), 'hex'), 'VALID');

    v_issued_tickets := v_issued_tickets || jsonb_build_array(jsonb_build_object(
      'ticketCode', v_ticket_code,
      'seatCode', v_seat,
      'qrToken', v_raw_token
    ));
  end loop;

  insert into public.notifications (user_id, type, title, body)
  values (v_booking.user_id, 'payment', 'Payment Verified & Tickets Issued', 'Booking ' || v_booking.reference || ' is confirmed. ' || v_booking.quantity || ' digital ticket(s) issued.');

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, 'payment_webhook', 'booking.confirmed_paid', 'booking', v_booking.id::text, jsonb_build_object('provider', p_provider, 'paymentId', p_provider_payment_id, 'isTest', p_is_test));

  return jsonb_build_object('booking', to_jsonb(v_booking), 'issuedTickets', v_issued_tickets);
end;
$$;

revoke all on function public.confirm_paid_booking(uuid, text, text, text, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.confirm_paid_booking(uuid, text, text, text, integer, text, boolean) to service_role;

-- ─── 11. Independent Atomic QR Ticket Check-In (Staff/Admin Only) ───────────
create or replace function public.verify_and_checkin_ticket(
  p_qr_token text,
  p_expected_race_id text default null,
  p_commit_checkin boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_hash text;
  v_ticket public.tickets%rowtype;
  v_booking public.bookings%rowtype;
begin
  if not public.is_staff() then
    raise exception 'Authorised staff access required to verify tickets.' using errcode = '42501';
  end if;

  if length(trim(coalesce(p_qr_token, ''))) < 16 then
    return jsonb_build_object('valid', false, 'reason', 'INVALID_TOKEN', 'message', 'QR token format is invalid.');
  end if;

  v_hash := encode(digest(trim(p_qr_token), 'sha256'), 'hex');

  select * into v_ticket from public.tickets where qr_token_hash = v_hash for update;
  if not found then
    return jsonb_build_object('valid', false, 'reason', 'NOT_FOUND', 'message', 'No ticket matches this verification token.');
  end if;

  select * into v_booking from public.bookings where id = v_ticket.booking_id;

  if p_expected_race_id is not null and v_ticket.race_id <> p_expected_race_id then
    return jsonb_build_object('valid', false, 'reason', 'WRONG_EVENT', 'message', 'Ticket belongs to a different Grand Prix.', 'ticketCode', v_ticket.ticket_code);
  end if;

  if v_booking.status in ('CANCELLED', 'REFUNDED') or v_ticket.status in ('CANCELLED', 'REFUNDED') then
    return jsonb_build_object('valid', false, 'reason', v_ticket.status, 'message', 'Ticket is cancelled or refunded.', 'ticketCode', v_ticket.ticket_code);
  end if;

  if v_booking.status <> 'CONFIRMED' then
    return jsonb_build_object('valid', false, 'reason', 'UNPAID', 'message', 'Booking payment has not been confirmed.', 'ticketCode', v_ticket.ticket_code);
  end if;

  if v_ticket.status = 'CHECKED_IN' then
    return jsonb_build_object('valid', false, 'reason', 'ALREADY_USED', 'message', 'Ticket already checked in at ' || v_ticket.checked_in_at::text, 'ticketCode', v_ticket.ticket_code, 'checkedInAt', v_ticket.checked_in_at);
  end if;

  if p_commit_checkin then
    update public.tickets
    set status = 'CHECKED_IN', checked_in_at = now(), checked_in_by = auth.uid()
    where id = v_ticket.id
    returning * into v_ticket;

    insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
    values (auth.uid(), public.current_user_role(), 'ticket.checked_in', 'ticket', v_ticket.id::text, jsonb_build_object('ticketCode', v_ticket.ticket_code, 'raceId', v_ticket.race_id));
  end if;

  return jsonb_build_object(
    'valid', true,
    'reason', case when p_commit_checkin then 'CHECKED_IN' else 'VALID' end,
    'message', case when p_commit_checkin then 'Entry granted & ticket marked checked in.' else 'Ticket is authentic and valid for entry.' end,
    'ticketCode', v_ticket.ticket_code,
    'seatCode', v_ticket.seat_code,
    'tierName', v_ticket.tier_name,
    'raceId', v_ticket.race_id,
    'holderInitials', left(v_ticket.holder_name, 1) || '.',
    'status', v_ticket.status
  );
end;
$$;

revoke all on function public.verify_and_checkin_ticket(text, text, boolean) from public;
grant execute on function public.verify_and_checkin_ticket(text, text, boolean) to authenticated, service_role;

-- ─── 12. Upgrade Cancel Booking RPC (safe state machine + refund requests) ──
create or replace function public.cancel_booking(p_booking_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings%rowtype;
  v_active_count integer;
begin
  if v_uid is null then
    raise exception 'Please sign in first.' using errcode = '28000';
  end if;

  select * into v_booking from public.bookings
  where id = p_booking_id and (user_id = v_uid or public.is_admin())
  for update;

  if not found then
    raise exception 'Booking not found.';
  end if;

  if v_booking.status in ('CANCELLED', 'REFUNDED', 'EXPIRED') then
    raise exception 'Booking cannot be cancelled from status %.', v_booking.status;
  end if;

  if v_booking.status in ('PENDING', 'AWAITING_PAYMENT', 'PAYMENT_FAILED') then
    update public.bookings set status = 'CANCELLED', cancelled_at = now(), updated_at = now() where id = v_booking.id returning * into v_booking;
    if v_booking.hold_id is not null then
      update public.seat_holds set status = 'RELEASED' where id = v_booking.hold_id;
    end if;
  else
    -- Paid / confirmed orders enter REFUND_PENDING until provider confirms refund
    update public.bookings set status = 'REFUND_PENDING', updated_at = now() where id = v_booking.id returning * into v_booking;
    insert into public.refunds (booking_id, user_id, amount_minor, currency, reason, status, requested_by)
    values (v_booking.id, v_booking.user_id, v_booking.total * 100, v_booking.currency, 'Customer cancellation request', 'REQUESTED', v_uid);
    update public.tickets set status = 'CANCELLED' where booking_id = v_booking.id and status = 'VALID';
  end if;

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_uid, public.current_user_role(), 'booking.cancel_requested', 'booking', v_booking.id::text, jsonb_build_object('newStatus', v_booking.status));

  select count(*) into v_active_count from public.bookings where user_id = v_booking.user_id and status in ('CONFIRMED', 'AWAITING_PAYMENT');

  return jsonb_build_object('booking', to_jsonb(v_booking), 'activeBookings', v_active_count);
end;
$$;

revoke all on function public.cancel_booking(uuid) from public;
grant execute on function public.cancel_booking(uuid) to authenticated;

-- ─── 13. Admin Analytics Overview RPC (real DB aggregates, staff-only) ──────
create or replace function public.admin_get_overview()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_staff() then
    raise exception 'Authorised staff access required.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'totalBookings', (select count(*) from public.bookings),
    'confirmedBookings', (select count(*) from public.bookings where status = 'CONFIRMED'),
    'awaitingPayment', (select count(*) from public.bookings where status in ('PENDING', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING')),
    'cancelledBookings', (select count(*) from public.bookings where status = 'CANCELLED'),
    'refundRequests', (select count(*) from public.refunds where status in ('REQUESTED', 'APPROVED', 'PENDING')),
    'ticketsIssued', (select count(*) from public.tickets),
    'confirmedRevenueUsd', (select coalesce(sum(total), 0) from public.bookings where status = 'CONFIRMED' and not is_test_transaction),
    'testRevenueUsd', (select coalesce(sum(total), 0) from public.bookings where status = 'CONFIRMED' and is_test_transaction),
    'publishedRaces', (select count(*) from public.races where is_published = true),
    'openSupportTickets', (select count(*) from public.support_tickets where status in ('OPEN', 'IN_PROGRESS'))
  );
end;
$$;

revoke all on function public.admin_get_overview() from public;
grant execute on function public.admin_get_overview() to authenticated;
