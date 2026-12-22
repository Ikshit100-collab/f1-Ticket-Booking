-- =============================================================================
-- Silver Arrow F1 Ticket Booking — Migration 005: Homepage Discovery Features
-- Adds:
--   1. public.price_alerts (authenticated user price alerts & race reminders)
--   2. public.faqs (DB-backed FAQ & policy store for Support Assistant)
--   3. public.get_race_popularity() RPC (real DB aggregates — zero fake hype)
-- Non-destructive & idempotent.
-- =============================================================================

-- ─── 1. Price Alerts & Race Reminders ───────────────────────────────────────
create table if not exists public.price_alerts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  race_id text not null references public.races(id) on delete cascade,
  tier_id text not null default 'ga',
  target_price numeric not null check (target_price > 0),
  remind_days_before integer not null default 7 check (remind_days_before between 1 and 60),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (user_id, race_id, tier_id)
);

create index if not exists idx_price_alerts_user_id on public.price_alerts(user_id);
create index if not exists idx_price_alerts_race_id on public.price_alerts(race_id);

alter table public.price_alerts enable row level security;

drop policy if exists "price_alerts_own" on public.price_alerts;
create policy "price_alerts_own" on public.price_alerts
  for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- ─── 2. Database-Backed FAQs & Policies (Support Assistant) ─────────────────
create table if not exists public.faqs (
  id text primary key,
  category text not null default 'general',
  question text not null,
  answer text not null,
  keywords text[] not null default '{}',
  sort_order integer not null default 0,
  is_published boolean not null default true,
  updated_at timestamptz not null default now()
);

alter table public.faqs enable row level security;

drop policy if exists "faqs_anon_read" on public.faqs;
create policy "faqs_anon_read" on public.faqs
  for select to anon using (is_published = true);

drop policy if exists "faqs_auth_read" on public.faqs;
create policy "faqs_auth_read" on public.faqs
  for select to authenticated using (is_published = true or public.is_admin());

drop policy if exists "faqs_admin_insert" on public.faqs;
create policy "faqs_admin_insert" on public.faqs
  for insert to authenticated with check (public.is_admin());

drop policy if exists "faqs_admin_update" on public.faqs;
create policy "faqs_admin_update" on public.faqs
  for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists "faqs_admin_delete" on public.faqs;
create policy "faqs_admin_delete" on public.faqs
  for delete to authenticated using (public.is_admin());

insert into public.faqs (id, category, question, answer, keywords, sort_order) values
(
  'independent-platform', 'general',
  'Is Silver Arrow an official Formula 1 ticketing website?',
  'No. Silver Arrow is an independent Grand Prix ticket-booking platform and is not affiliated with, endorsed by, or officially operated by Formula 1, the FIA, Mercedes-AMG Petronas, or any circuit.',
  array['official','affiliated','formula 1','legit','silver arrow'], 1
),
(
  'seat-holds', 'booking',
  'How long are my selected seats held?',
  'When you create a reservation at checkout, seats are atomically held for 10 minutes inside PostgreSQL so no other customer can book them during that window. If payment is not completed before expiration, the hold is automatically released.',
  array['hold','timer','10 minutes','expire','seat','reserve'], 2
),
(
  'payment-status', 'payments',
  'Why does my booking say Awaiting Payment?',
  'A booking is never marked Confirmed from the browser alone. Only a server-verified payment capture from a configured payment provider (e.g. Razorpay) can confirm a booking and issue verifiable digital tickets. If no payment gateway is configured on a deployment, reservations remain Awaiting Payment with no charge taken.',
  array['awaiting','payment','razorpay','charge','confirm','card','upi'], 3
),
(
  'qr-tickets', 'tickets',
  'How do digital QR tickets and verification work?',
  'Once payment is verified, each seat receives a unique ticket ID and opaque random verification token (hashed with SHA-256 in the database). No personal customer data is embedded inside the QR code. You can view and print your pass anytime from My Dashboard → Tickets.',
  array['qr','ticket','pass','pdf','print','scan','verify'], 4
),
(
  'refunds-cancel', 'refunds',
  'How do cancellations and refunds work?',
  'Unpaid holds (Awaiting Payment) can be cancelled immediately to release held seats. Confirmed paid bookings move to Refund Pending upon cancellation request and are only marked Refunded once the payment provider confirms the refund via webhook.',
  array['cancel','refund','money back','return','policy'], 5
),
(
  'pricing-currency', 'payments',
  'How are ticket prices, fees, and currencies calculated?',
  'All authoritative pricing is stored in USD in Supabase and recalculated server-side (including any active admin-approved promo code and the 5% service fee). Currency conversion options on the homepage are indicative display estimates only.',
  array['price','fee','tax','currency','inr','eur','gbp','promo','discount'], 6
),
(
  'seat-maps', 'booking',
  'Are the grandstand seat maps official circuit blueprints?',
  'No. Where licensed circuit seat-map assets are not connected, Silver Arrow displays clearly labelled illustrative seat maps for selection and availability tracking.',
  array['map','grandstand','seat map','view','illustrative'], 7
)
on conflict (id) do update set
  category = excluded.category,
  question = excluded.question,
  answer = excluded.answer,
  keywords = excluded.keywords,
  sort_order = excluded.sort_order,
  updated_at = now();

-- ─── 3. Real Race Popularity Aggregate RPC (zero fabricated metrics) ────────
create or replace function public.get_race_popularity()
returns table (
  race_id text,
  confirmed_bookings bigint,
  active_holds bigint,
  sold_tickets bigint
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.id as race_id,
    coalesce((select count(*) from public.bookings b where b.race_id = r.id and b.status = 'CONFIRMED'), 0) as confirmed_bookings,
    coalesce((select count(*) from public.seat_holds h where h.race_id = r.id and h.status = 'ACTIVE' and h.expires_at > now()), 0) as active_holds,
    coalesce((select sum(b.quantity) from public.bookings b where b.race_id = r.id and b.status = 'CONFIRMED'), 0) as sold_tickets
  from public.races r
  where r.is_published = true;
$$;

revoke execute on function public.get_race_popularity() from public;
grant execute on function public.get_race_popularity() to anon, authenticated, service_role;
