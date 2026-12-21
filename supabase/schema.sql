-- =============================================================================
-- F1 Grand Prix Ticket Booking — Supabase Schema, RLS, RPC & Seed Data
-- Run this once in: Supabase Dashboard → SQL Editor → New query → Run
-- Project ID: tvjtjhcbdrmgaaowtbes
-- =============================================================================

create extension if not exists pgcrypto;

-- ─── 1. User Profiles (linked 1:1 to auth.users) ────────────────────────────
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null default '',
  email text not null default '',
  phone text not null default '',
  country text not null default '',
  favorite_driver text not null default 'George Russell #63',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles for select
  to authenticated
  using (auth.uid() = id);

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own"
  on public.profiles for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own"
  on public.profiles for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

-- Auto-create profile row whenever a new user signs up via Supabase Auth
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, name, email, phone, favorite_driver)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(coalesce(new.email, 'fan'), '@', 1)),
    coalesce(new.email, ''),
    coalesce(new.raw_user_meta_data->>'phone', ''),
    coalesce(nullif(trim(new.raw_user_meta_data->>'favorite_driver'), ''), 'George Russell #63')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ─── 2. Grand Prix Races & Live Inventory ───────────────────────────────────
create table if not exists public.races (
  id text primary key,
  round integer not null unique,
  date_label text not null,
  iso_date date not null,
  name text not null,
  city text not null,
  country text not null,
  circuit text not null,
  length text not null,
  laps integer not null,
  region text not null check (region in ('asia-pacific', 'europe', 'americas')),
  tiers jsonb not null,
  booked_seats jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

alter table public.races enable row level security;

drop policy if exists "races_public_read" on public.races;
create policy "races_public_read"
  on public.races for select
  to anon, authenticated
  using (true);

-- ─── 3. Promo Codes ─────────────────────────────────────────────────────────
create table if not exists public.promo_codes (
  code text primary key,
  type text not null check (type in ('percent', 'fixed')),
  value numeric not null check (value > 0),
  min_subtotal integer not null default 0,
  label text not null,
  active boolean not null default true
);

alter table public.promo_codes enable row level security;

drop policy if exists "promo_codes_public_read" on public.promo_codes;
create policy "promo_codes_public_read"
  on public.promo_codes for select
  to anon, authenticated
  using (active = true);

-- ─── 4. Bookings (Protected by RLS + Atomic RPCs) ───────────────────────────
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique,
  user_id uuid not null references auth.users(id) on delete cascade,
  race_id text not null references public.races(id) on delete restrict,
  race_name text not null,
  circuit text not null,
  city text not null,
  date_label text not null,
  tier_id text not null,
  tier_name text not null,
  pass_id text not null,
  pass_label text not null,
  quantity integer not null check (quantity between 1 and 8),
  seats text[] not null default '{}',
  add_ons jsonb not null default '[]'::jsonb,
  promo_code text,
  subtotal integer not null,
  discount integer not null default 0,
  service_fee integer not null default 0,
  total integer not null,
  holder_name text not null,
  holder_email text not null,
  holder_phone text not null default '',
  payment_method text not null,
  payment_brand text not null,
  payment_last4 text not null,
  status text not null default 'CONFIRMED' check (status in ('CONFIRMED', 'CANCELLED')),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz
);

create index if not exists bookings_user_id_idx on public.bookings(user_id, created_at desc);
create index if not exists bookings_race_id_idx on public.bookings(race_id);

alter table public.bookings enable row level security;

drop policy if exists "bookings_select_own" on public.bookings;
create policy "bookings_select_own"
  on public.bookings for select
  to authenticated
  using (auth.uid() = user_id);

-- Note: Direct client INSERT/UPDATE/DELETE on public.bookings & public.races
-- are intentionally blocked by RLS. All mutations run atomically through the
-- SECURITY DEFINER RPC functions below to prevent price tampering & double-booking.

-- ─── 5. Atomic Booking RPC (prevents race-condition double booking) ─────────
create or replace function public.create_booking(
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
  p_payment_method text,
  p_payment_brand text,
  p_payment_last4 text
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
  v_tier_name text;
  v_tier_price numeric;
  v_ga_remaining integer;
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
  v_existing_seats text[];
  v_clean_seats text[] := '{}';
  v_seat text;
  v_ref text;
  v_booking public.bookings%rowtype;
  v_new_tiers jsonb;
  v_new_booked_seats jsonb;
  v_active_count integer;
begin
  if v_uid is null then
    raise exception 'Please sign in or create an account to complete booking.' using errcode = '28000';
  end if;

  if p_quantity is null or p_quantity < 1 or p_quantity > 8 then
    raise exception 'Quantity must be between 1 and 8 tickets.';
  end if;

  if length(trim(coalesce(p_holder_name, ''))) < 2 then
    raise exception 'Please provide ticket holder full name.';
  end if;

  if coalesce(p_holder_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Please provide a valid confirmation email.';
  end if;

  -- Lock race row to guarantee atomic seat & inventory allocation
  select * into v_race from public.races where id = p_race_id for update;
  if not found then
    raise exception 'Selected Grand Prix not found.';
  end if;

  select elem into v_tier
  from jsonb_array_elements(v_race.tiers) as elem
  where elem->>'id' = p_tier_id
  limit 1;

  if v_tier is null then
    raise exception 'Selected ticket tier not found.';
  end if;

  v_reserved := coalesce((v_tier->>'reserved')::boolean, false);
  v_prefix := v_tier->>'prefix';
  v_tier_name := v_tier->>'name';
  v_tier_price := (v_tier->>'price')::numeric;
  v_ga_remaining := (v_tier->>'remaining')::integer;

  -- Validate & allocate seats or GA stock
  if v_reserved then
    select coalesce(array_agg(distinct upper(trim(s))), '{}')
    into v_clean_seats
    from unnest(coalesce(p_seats, '{}')) as s
    where trim(s) <> '';

    if coalesce(array_length(v_clean_seats, 1), 0) <> p_quantity then
      raise exception 'Please select exactly % seat(s) on the stand map.', p_quantity;
    end if;

    select coalesce(array_agg(val), '{}')
    into v_existing_seats
    from jsonb_array_elements_text(coalesce(v_race.booked_seats->p_tier_id, '[]'::jsonb)) as val;

    foreach v_seat in array v_clean_seats loop
      if v_seat !~ ('^' || v_prefix || '-[ABCD]0[1-8]$') then
        raise exception 'Invalid seat ID: %', v_seat;
      end if;
      if v_seat = any(v_existing_seats) then
        raise exception 'Seat % was just booked by another fan. Please pick another.', v_seat;
      end if;
    end loop;

    v_new_booked_seats := jsonb_set(
      coalesce(v_race.booked_seats, '{}'::jsonb),
      array[p_tier_id],
      to_jsonb(v_existing_seats || v_clean_seats),
      true
    );
    v_new_tiers := v_race.tiers;
  else
    if v_ga_remaining < p_quantity then
      raise exception 'Only % tickets left in %.', v_ga_remaining, v_tier_name;
    end if;
    v_clean_seats := array_fill('GA-ZONE'::text, array[p_quantity]);

    select jsonb_agg(
      case
        when elem->>'id' = p_tier_id then jsonb_set(elem, '{remaining}', to_jsonb(greatest(0, (elem->>'remaining')::integer - p_quantity)))
        else elem
      end
    ) into v_new_tiers
    from jsonb_array_elements(v_race.tiers) as elem;

    v_new_booked_seats := v_race.booked_seats;
  end if;

  -- Pass duration pricing
  if p_pass_id = 'sun' then
    v_pass_factor := 0.72;
    v_pass_label := 'Race Day (Sunday)';
  elsif p_pass_id = 'sat' then
    v_pass_factor := 0.45;
    v_pass_label := 'Qualifying (Saturday)';
  else
    p_pass_id := '3day';
    v_pass_factor := 1.00;
    v_pass_label := '3-Day Weekend Pass';
  end if;

  v_unit_price := round(v_tier_price * v_pass_factor)::integer;
  v_ticket_subtotal := v_unit_price * p_quantity;

  -- Add-ons calculation (server-authoritative prices)
  foreach v_addon_id in array coalesce(p_add_ons, '{}') loop
    v_addon_id := lower(trim(v_addon_id));
    if v_addon_id = any(v_seen_addons) then
      continue;
    end if;
    v_seen_addons := array_append(v_seen_addons, v_addon_id);
    if v_addon_id = 'pitwalk' then
      v_addon_total := v_addon_total + 85 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'pitwalk', 'label', 'Pit-Lane Walk Access', 'price', 85));
    elsif v_addon_id = 'shuttle' then
      v_addon_total := v_addon_total + 45 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'shuttle', 'label', 'Circuit Shuttle Pass', 'price', 45));
    elsif v_addon_id = 'merch' then
      v_addon_total := v_addon_total + 55 * p_quantity;
      v_addons_json := v_addons_json || jsonb_build_array(jsonb_build_object('id', 'merch', 'label', 'Official Team Cap Bundle', 'price', 55));
    end if;
  end loop;

  v_subtotal := v_ticket_subtotal + v_addon_total;

  -- Promo code check
  if length(trim(coalesce(p_promo_code, ''))) > 0 then
    select * into v_promo
    from public.promo_codes
    where code = upper(trim(p_promo_code)) and active = true;

    if not found then
      raise exception 'Promo code % is invalid or expired.', upper(trim(p_promo_code));
    end if;

    if v_ticket_subtotal < v_promo.min_subtotal then
      raise exception 'Code % requires a ticket subtotal of at least $%.', v_promo.code, v_promo.min_subtotal;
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

  -- Update race inventory
  update public.races
  set tiers = v_new_tiers, booked_seats = v_new_booked_seats
  where id = v_race.id
  returning * into v_race;

  v_ref := 'F1-2026-' || upper(encode(gen_random_bytes(3), 'hex'));

  insert into public.bookings (
    reference, user_id, race_id, race_name, circuit, city, date_label,
    tier_id, tier_name, pass_id, pass_label, quantity, seats, add_ons,
    promo_code, subtotal, discount, service_fee, total,
    holder_name, holder_email, holder_phone,
    payment_method, payment_brand, payment_last4, status
  ) values (
    v_ref, v_uid, v_race.id, v_race.name, v_race.circuit, v_race.city, v_race.date_label || ' 2026',
    p_tier_id, v_tier_name, p_pass_id, v_pass_label, p_quantity, v_clean_seats, v_addons_json,
    v_promo_applied, v_subtotal, v_discount, v_fee, v_total,
    trim(p_holder_name), trim(p_holder_email), trim(coalesce(p_holder_phone, '')),
    coalesce(nullif(trim(p_payment_method), ''), 'demo'),
    coalesce(nullif(trim(p_payment_brand), ''), 'Demo'),
    left(coalesce(nullif(trim(p_payment_last4), ''), '0000'), 4),
    'CONFIRMED'
  ) returning * into v_booking;

  select count(*) into v_active_count
  from public.bookings
  where user_id = v_uid and status = 'CONFIRMED';

  return jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'race', to_jsonb(v_race),
    'activeBookings', v_active_count
  );
end;
$$;

revoke all on function public.create_booking(text, text, text, integer, text[], text[], text, text, text, text, text, text, text) from public;
grant execute on function public.create_booking(text, text, text, integer, text[], text[], text, text, text, text, text, text, text) to authenticated;

-- ─── 6. Atomic Cancel Booking RPC (releases reserved seats immediately) ─────
create or replace function public.cancel_booking(p_booking_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_booking public.bookings%rowtype;
  v_race public.races%rowtype;
  v_tier jsonb;
  v_reserved boolean;
  v_new_tiers jsonb;
  v_new_booked_seats jsonb;
  v_remaining_seats text[];
  v_active_count integer;
begin
  if v_uid is null then
    raise exception 'Please sign in first.' using errcode = '28000';
  end if;

  select * into v_booking
  from public.bookings
  where id = p_booking_id and user_id = v_uid
  for update;

  if not found then
    raise exception 'Booking not found.';
  end if;

  if v_booking.status = 'CANCELLED' then
    raise exception 'Booking is already cancelled.';
  end if;

  update public.bookings
  set status = 'CANCELLED', cancelled_at = now()
  where id = v_booking.id
  returning * into v_booking;

  select * into v_race from public.races where id = v_booking.race_id for update;
  if found then
    select elem into v_tier
    from jsonb_array_elements(v_race.tiers) as elem
    where elem->>'id' = v_booking.tier_id
    limit 1;

    if v_tier is not null then
      v_reserved := coalesce((v_tier->>'reserved')::boolean, false);
      if v_reserved then
        select coalesce(array_agg(val), '{}')
        into v_remaining_seats
        from jsonb_array_elements_text(coalesce(v_race.booked_seats->v_booking.tier_id, '[]'::jsonb)) as val
        where not (val = any(v_booking.seats));

        v_new_booked_seats := jsonb_set(
          coalesce(v_race.booked_seats, '{}'::jsonb),
          array[v_booking.tier_id],
          to_jsonb(v_remaining_seats),
          true
        );
        v_new_tiers := v_race.tiers;
      else
        select jsonb_agg(
          case
            when elem->>'id' = v_booking.tier_id then jsonb_set(
              elem,
              '{remaining}',
              to_jsonb(least((elem->>'capacity')::integer, (elem->>'remaining')::integer + v_booking.quantity))
            )
            else elem
          end
        ) into v_new_tiers
        from jsonb_array_elements(v_race.tiers) as elem;

        v_new_booked_seats := v_race.booked_seats;
      end if;

      update public.races
      set tiers = v_new_tiers, booked_seats = v_new_booked_seats
      where id = v_race.id;
    end if;
  end if;

  select count(*) into v_active_count
  from public.bookings
  where user_id = v_uid and status = 'CONFIRMED';

  return jsonb_build_object(
    'booking', to_jsonb(v_booking),
    'activeBookings', v_active_count
  );
end;
$$;

revoke all on function public.cancel_booking(uuid) from public;
grant execute on function public.cancel_booking(uuid) to authenticated;

-- ─── 7. Seed Promo Codes ────────────────────────────────────────────────────
insert into public.promo_codes (code, type, value, min_subtotal, label, active) values
  ('PETRONAS15', 'percent', 15,  0,   '15% off ticket subtotal', true),
  ('SILVER10',   'percent', 10,  0,   '10% off ticket subtotal', true),
  ('W16VIP',     'fixed',   100, 500, '$100 off orders $500+',   true)
on conflict (code) do nothing;

-- ─── 8. Seed 9 Grand Prix Races ─────────────────────────────────────────────
insert into public.races (id, round, date_label, iso_date, name, city, country, circuit, length, laps, region, tiers, booked_seats) values
(
  'aus-2026', 1, '14–16 MAR', '2026-03-15', 'Australian Grand Prix', 'Melbourne', 'Australia', 'Albert Park Circuit', '5.278 km', 58, 'asia-pacific',
  '[
    {"id":"ga","name":"General Admission","price":189,"capacity":120,"remaining":64,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":415,"capacity":32,"remaining":29,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":695,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":2890,"capacity":32,"remaining":30,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-A02","GS-A03","GS-B05"],"platinum":["T1-A01","T1-A02","T1-B06"],"vip":["VP-A04","VP-A05"]}'::jsonb
),
(
  'jpn-2026', 3, '04–06 APR', '2026-04-05', 'Japanese Grand Prix', 'Suzuka', 'Japan', 'Suzuka International Course', '5.807 km', 53, 'asia-pacific',
  '[
    {"id":"ga","name":"General Admission","price":165,"capacity":120,"remaining":48,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":390,"capacity":32,"remaining":29,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":660,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":2750,"capacity":32,"remaining":30,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-B01","GS-B02","GS-C04"],"platinum":["T1-A03","T1-A04","T1-C05"],"vip":["VP-B02","VP-B03"]}'::jsonb
),
(
  'mia-2026', 6, '01–03 MAY', '2026-05-03', 'Miami Grand Prix', 'Miami', 'United States', 'Miami International Autodrome', '5.412 km', 57, 'americas',
  '[
    {"id":"ga","name":"General Admission","price":295,"capacity":120,"remaining":38,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":620,"capacity":32,"remaining":29,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":980,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":3950,"capacity":32,"remaining":29,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-A01","GS-A06","GS-C03"],"platinum":["T1-A05","T1-A06","T1-B02"],"vip":["VP-A01","VP-A02","VP-B06"]}'::jsonb
),
(
  'mon-2026', 8, '23–25 MAY', '2026-05-24', 'Monaco Grand Prix', 'Monte Carlo', 'Monaco', 'Circuit de Monaco', '3.337 km', 78, 'europe',
  '[
    {"id":"ga","name":"General Admission","price":340,"capacity":120,"remaining":14,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":890,"capacity":32,"remaining":28,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":1490,"capacity":32,"remaining":28,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":5490,"capacity":32,"remaining":29,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-A03","GS-A04","GS-B07","GS-D02"],"platinum":["T1-A01","T1-A02","T1-A03","T1-C06"],"vip":["VP-A03","VP-A04","VP-B01"]}'::jsonb
),
(
  'gbr-2026', 12, '04–06 JUL', '2026-07-05', 'British Grand Prix', 'Silverstone', 'United Kingdom', 'Silverstone Circuit', '5.891 km', 52, 'europe',
  '[
    {"id":"ga","name":"General Admission","price":245,"capacity":120,"remaining":42,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":540,"capacity":32,"remaining":30,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":895,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":3490,"capacity":32,"remaining":31,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-B03","GS-B04"],"platinum":["T1-B04","T1-B05","T1-A07"],"vip":["VP-C04"]}'::jsonb
),
(
  'ita-2026', 16, '05–07 SEP', '2026-09-06', 'Italian Grand Prix', 'Monza', 'Italy', 'Autodromo Nazionale Monza', '5.793 km', 53, 'europe',
  '[
    {"id":"ga","name":"General Admission","price":155,"capacity":120,"remaining":58,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":375,"capacity":32,"remaining":30,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":645,"capacity":32,"remaining":30,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":2690,"capacity":32,"remaining":31,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-A05","GS-C01"],"platinum":["T1-A04","T1-D06"],"vip":["VP-A06"]}'::jsonb
),
(
  'sgp-2026', 18, '03–05 OCT', '2026-10-04', 'Singapore Grand Prix', 'Marina Bay', 'Singapore', 'Marina Bay Street Circuit', '4.940 km', 62, 'asia-pacific',
  '[
    {"id":"ga","name":"General Admission","price":225,"capacity":120,"remaining":32,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":560,"capacity":32,"remaining":30,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":920,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":3850,"capacity":32,"remaining":30,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-A07","GS-B06"],"platinum":["T1-B01","T1-B02","T1-C03"],"vip":["VP-B05","VP-C02"]}'::jsonb
),
(
  'usa-2026', 20, '23–25 OCT', '2026-10-25', 'United States Grand Prix', 'Austin', 'United States', 'Circuit of The Americas', '5.513 km', 56, 'americas',
  '[
    {"id":"ga","name":"General Admission","price":215,"capacity":120,"remaining":50,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":480,"capacity":32,"remaining":30,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":790,"capacity":32,"remaining":30,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":3290,"capacity":32,"remaining":31,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-C05","GS-C06"],"platinum":["T1-A02","T1-D04"],"vip":["VP-D01"]}'::jsonb
),
(
  'uae-2026', 24, '04–06 DEC', '2026-12-06', 'Abu Dhabi Grand Prix', 'Yas Island', 'UAE', 'Yas Marina Circuit', '5.281 km', 58, 'asia-pacific',
  '[
    {"id":"ga","name":"General Admission","price":265,"capacity":120,"remaining":27,"reserved":false,"prefix":"GA","perks":["Open banking zones","Giant trackside screens","Fan zone access"]},
    {"id":"grandstand","name":"Trackside Grandstand","price":610,"capacity":32,"remaining":30,"reserved":true,"prefix":"GS","perks":["Covered reserved seat","Start / chicane sightline","Dedicated food concourse"]},
    {"id":"platinum","name":"Turn 1 Platinum","price":1050,"capacity":32,"remaining":29,"reserved":true,"prefix":"T1","perks":["Prime overtaking corner","Padded seat + shade","Fast-track entry gate"]},
    {"id":"vip","name":"Paddock Club VIP","price":4290,"capacity":32,"remaining":29,"reserved":true,"prefix":"VP","perks":["Pit-lane & garage tour","Chef hospitality & open bar","Above-pit terrace view"]}
  ]'::jsonb,
  '{"grandstand":["GS-D03","GS-D04"],"platinum":["T1-A06","T1-B07","T1-C01"],"vip":["VP-A02","VP-C06"]}'::jsonb
)
on conflict (id) do nothing;
