-- =============================================================================
-- Silver Arrow F1 Ticket Booking — Migration 003: Critical Bugfixes & Hardening
-- Safe, non-destructive, idempotent. Run AFTER 001_initial_legacy.sql and
-- 002_production_upgrade.sql in Supabase Dashboard -> SQL Editor -> Run.
-- =============================================================================

create extension if not exists pgcrypto;

-- ─── 1. Owner-only ticket QR token vault (lets owner re-open scannable QR) ──
-- Kept separate from public.tickets so general staff queries never dump raw
-- entry tokens. Strict RLS permits only the owning customer to read their own.
create table if not exists public.ticket_secrets (
  ticket_id uuid primary key references public.tickets(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  qr_token text not null unique,
  created_at timestamptz not null default now()
);

alter table public.ticket_secrets enable row level security;

drop policy if exists "ticket_secrets_owner_read" on public.ticket_secrets;
create policy "ticket_secrets_owner_read"
  on public.ticket_secrets for select
  to authenticated
  using (user_id = auth.uid());

-- No client insert/update/delete allowed on ticket_secrets; written only by service_role RPC.

-- Owner-only RPC to fetch a ticket's display pass (fails if cancelled/refunded/unowned)
create or replace function public.get_my_ticket_pass(p_ticket_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ticket public.tickets%rowtype;
  v_booking public.bookings%rowtype;
  v_token text;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  select * into v_ticket from public.tickets where id = p_ticket_id and user_id = v_uid;
  if not found then
    raise exception 'Ticket not found.' using errcode = 'P0002';
  end if;

  select * into v_booking from public.bookings where id = v_ticket.booking_id;
  if not found or v_booking.status <> 'CONFIRMED' or v_ticket.status not in ('VALID', 'CHECKED_IN') then
    return jsonb_build_object(
      'ticketId', v_ticket.id,
      'ticketCode', v_ticket.ticket_code,
      'status', v_ticket.status,
      'bookingStatus', coalesce(v_booking.status, 'UNKNOWN'),
      'valid', false,
      'qrToken', null
    );
  end if;

  select qr_token into v_token from public.ticket_secrets where ticket_id = v_ticket.id and user_id = v_uid;

  return jsonb_build_object(
    'ticketId', v_ticket.id,
    'ticketCode', v_ticket.ticket_code,
    'bookingReference', v_booking.reference,
    'raceName', v_booking.race_name,
    'circuit', v_booking.circuit,
    'city', v_booking.city,
    'dateLabel', v_booking.date_label,
    'tierName', v_ticket.tier_name,
    'passLabel', v_booking.pass_label,
    'seatCode', v_ticket.seat_code,
    'holderName', v_ticket.holder_name,
    'status', v_ticket.status,
    'isTest', v_booking.is_test_transaction,
    'issuedAt', v_ticket.issued_at,
    'valid', true,
    'qrToken', v_token
  );
end;
$$;

revoke all on function public.get_my_ticket_pass(uuid) from public;
grant execute on function public.get_my_ticket_pass(uuid) to authenticated;

-- ─── 2. Anonymized real-time seat availability RPC (shows active holds) ─────
create or replace function public.get_race_seat_availability(
  p_race_id text,
  p_tier_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_race public.races%rowtype;
  v_held_map jsonb := '{}'::jsonb;
  v_held_counts jsonb := '{}'::jsonb;
  v_row record;
begin
  perform public.release_expired_holds();

  select * into v_race from public.races where id = p_race_id;
  if not found then
    return jsonb_build_object('bookedSeats', '{}'::jsonb, 'heldSeats', '{}'::jsonb, 'heldCounts', '{}'::jsonb);
  end if;

  for v_row in
    select
      h.tier_id,
      coalesce(array_agg(distinct s) filter (where s <> 'GA-ZONE'), '{}') as seats,
      coalesce(sum(h.quantity), 0)::integer as qty
    from public.seat_holds h
    left join lateral unnest(h.seats) as s on true
    where h.race_id = p_race_id
      and (p_tier_id is null or h.tier_id = p_tier_id)
      and h.status = 'ACTIVE'
      and h.expires_at > now()
      and (auth.uid() is null or h.user_id <> auth.uid())
    group by h.tier_id
  loop
    v_held_map := jsonb_set(v_held_map, array[v_row.tier_id], to_jsonb(v_row.seats), true);
    v_held_counts := jsonb_set(v_held_counts, array[v_row.tier_id], to_jsonb(v_row.qty), true);
  end loop;

  return jsonb_build_object(
    'raceId', p_race_id,
    'bookedSeats', coalesce(v_race.booked_seats, '{}'::jsonb),
    'heldSeats', v_held_map,
    'heldCounts', v_held_counts
  );
end;
$$;

revoke all on function public.get_race_seat_availability(text, text) from public;
grant execute on function public.get_race_seat_availability(text, text) to anon, authenticated, service_role;

-- ─── 3. Tighten promo_codes public read RLS (hide unstarted/expired codes) ───
drop policy if exists "promo_codes_public_read" on public.promo_codes;
create policy "promo_codes_public_read"
  on public.promo_codes for select
  to anon, authenticated
  using (
    (
      active = true
      and (starts_at is null or now() >= starts_at)
      and (expires_at is null or now() <= expires_at)
      and (max_redemptions is null or redeemed_count < max_redemptions)
    )
    or public.is_admin()
  );

-- ─── 4. Fix confirm_paid_booking: avoid duplicate payments.provider_order_id ─
-- Also: allow retry captures from PAYMENT_FAILED, detect seat collisions,
-- populate public.ticket_secrets for owner QR pass retrieval, and use exact
-- minor-unit arithmetic.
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
  v_collision text[];
  v_new_tiers jsonb;
  v_new_booked_seats jsonb;
  v_seat text;
  v_raw_token text;
  v_ticket_code text;
  v_ticket_id uuid;
  v_issued_tickets jsonb := '[]'::jsonb;
  v_expected_minor integer;
begin
  select * into v_booking from public.bookings where id = p_booking_id for update;
  if not found then
    raise exception 'Booking not found.';
  end if;

  if v_booking.status = 'CONFIRMED' then
    return jsonb_build_object('booking', to_jsonb(v_booking), 'alreadyConfirmed', true, 'issuedTickets', '[]'::jsonb);
  end if;

  if v_booking.status not in ('PENDING', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING', 'PAYMENT_FAILED', 'EXPIRED') then
    raise exception 'Booking cannot be confirmed from status %.', v_booking.status;
  end if;

  v_expected_minor := round(v_booking.total * 100)::integer;
  if p_amount_minor <> v_expected_minor then
    raise exception 'Payment amount mismatch: expected %, received %.', v_expected_minor, p_amount_minor;
  end if;

  if upper(p_currency) <> upper(v_booking.currency) then
    raise exception 'Payment currency mismatch: expected %, received %.', v_booking.currency, p_currency;
  end if;

  select * into v_race from public.races where id = v_booking.race_id for update;
  if not found then
    raise exception 'Associated Grand Prix not found.';
  end if;

  select elem into v_tier from jsonb_array_elements(v_race.tiers) elem where elem->>'id' = v_booking.tier_id limit 1;
  if v_tier is null then
    raise exception 'Associated ticket tier not found.';
  end if;

  v_reserved := coalesce((v_tier->>'reserved')::boolean, false);

  if v_reserved then
    select coalesce(array_agg(val), '{}') into v_existing_seats
    from jsonb_array_elements_text(coalesce(v_race.booked_seats->v_booking.tier_id, '[]'::jsonb)) val;

    -- Prevent double-selling a seat if a hold expired before payment captured
    select coalesce(array_agg(s), '{}') into v_collision
    from unnest(v_booking.seats) s
    where s = any(v_existing_seats);

    if coalesce(array_length(v_collision, 1), 0) > 0 then
      -- Record captured payment & flag booking for manual refund reconciliation
      update public.payments
      set provider_payment_id = p_provider_payment_id, status = 'CAPTURED', is_test = p_is_test,
          metadata = metadata || jsonb_build_object('seatCollision', v_collision),
          updated_at = now()
      where provider_order_id = p_provider_order_id;

      if not found then
        insert into public.payments (booking_id, user_id, provider, provider_order_id, provider_payment_id, amount_minor, currency, status, is_test, metadata)
        values (v_booking.id, v_booking.user_id, p_provider, p_provider_order_id, p_provider_payment_id, p_amount_minor, upper(p_currency), 'CAPTURED', p_is_test, jsonb_build_object('seatCollision', v_collision))
        on conflict (provider_payment_id) do nothing;
      end if;

      update public.bookings set status = 'REFUND_PENDING', updated_at = now() where id = v_booking.id;
      insert into public.refunds (booking_id, user_id, amount_minor, currency, reason, status)
      values (v_booking.id, v_booking.user_id, p_amount_minor, upper(p_currency), 'Seat sold while hold expired: ' || array_to_string(v_collision, ', '), 'REQUESTED');

      insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
      values (null, 'payment_webhook', 'booking.seat_collision_refund_queued', 'booking', v_booking.id::text, jsonb_build_object('seats', v_collision, 'paymentId', p_provider_payment_id));

      return jsonb_build_object('conflict', true, 'reason', 'SEAT_COLLISION', 'seats', v_collision);
    end if;

    v_new_booked_seats := jsonb_set(
      coalesce(v_race.booked_seats, '{}'::jsonb),
      array[v_booking.tier_id],
      to_jsonb(v_existing_seats || v_booking.seats),
      true
    );
    v_new_tiers := v_race.tiers;
  else
    if ((v_tier->>'remaining')::integer) < v_booking.quantity then
      update public.bookings set status = 'REFUND_PENDING', updated_at = now() where id = v_booking.id;
      insert into public.refunds (booking_id, user_id, amount_minor, currency, reason, status)
      values (v_booking.id, v_booking.user_id, p_amount_minor, upper(p_currency), 'GA inventory exhausted while hold expired', 'REQUESTED');
      return jsonb_build_object('conflict', true, 'reason', 'INVENTORY_EXHAUSTED');
    end if;

    select jsonb_agg(
      case
        when elem->>'id' = v_booking.tier_id then jsonb_set(elem, '{remaining}', to_jsonb(greatest(0, (elem->>'remaining')::integer - v_booking.quantity)))
        else elem
      end
    ) into v_new_tiers from jsonb_array_elements(v_race.tiers) elem;
    v_new_booked_seats := v_race.booked_seats;
  end if;

  update public.races set tiers = v_new_tiers, booked_seats = v_new_booked_seats, updated_at = now() where id = v_race.id;

  if v_booking.hold_id is not null then
    update public.seat_holds set status = 'CONVERTED' where id = v_booking.hold_id;
  end if;

  -- Upsert payment row safely using provider_order_id created by /api/payments/create-order
  update public.payments
  set
    provider_payment_id = p_provider_payment_id,
    amount_minor = p_amount_minor,
    currency = upper(p_currency),
    status = 'CAPTURED',
    is_test = p_is_test,
    updated_at = now()
  where provider_order_id = p_provider_order_id;

  if not found then
    insert into public.payments (booking_id, user_id, provider, provider_order_id, provider_payment_id, amount_minor, currency, status, is_test)
    values (v_booking.id, v_booking.user_id, p_provider, p_provider_order_id, p_provider_payment_id, p_amount_minor, upper(p_currency), 'CAPTURED', p_is_test)
    on conflict (provider_payment_id) do update
      set status = 'CAPTURED', updated_at = now();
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

  if v_booking.promo_code is not null then
    insert into public.promo_redemptions (promo_code, user_id, booking_id, discount_amount)
    values (v_booking.promo_code, v_booking.user_id, v_booking.id, v_booking.discount)
    on conflict do nothing;
    if found then
      update public.promo_codes set redeemed_count = redeemed_count + 1 where code = v_booking.promo_code;
    end if;
  end if;

  -- Mint one verifiable ticket per seat (SHA-256 hash in tickets, raw token in owner-only ticket_secrets)
  foreach v_seat in array v_booking.seats loop
    v_raw_token := encode(gen_random_bytes(24), 'hex');
    v_ticket_code := 'TKT-' || v_booking.season_year::text || '-' || upper(encode(gen_random_bytes(4), 'hex'));
    insert into public.tickets (ticket_code, booking_id, user_id, race_id, tier_id, tier_name, seat_code, holder_name, qr_token_hash, status)
    values (v_ticket_code, v_booking.id, v_booking.user_id, v_booking.race_id, v_booking.tier_id, v_booking.tier_name, v_seat, v_booking.holder_name, encode(digest(v_raw_token, 'sha256'), 'hex'), 'VALID')
    returning id into v_ticket_id;

    insert into public.ticket_secrets (ticket_id, user_id, qr_token)
    values (v_ticket_id, v_booking.user_id, v_raw_token);

    v_issued_tickets := v_issued_tickets || jsonb_build_array(jsonb_build_object(
      'ticketId', v_ticket_id,
      'ticketCode', v_ticket_code,
      'seatCode', v_seat,
      'qrToken', v_raw_token
    ));
  end loop;

  insert into public.notifications (user_id, type, title, body)
  values (v_booking.user_id, 'payment', 'Payment Verified & Tickets Issued', 'Booking ' || v_booking.reference || ' is confirmed. ' || v_booking.quantity || ' digital ticket(s) issued.');

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, 'payment_webhook', 'booking.confirmed_paid', 'booking', v_booking.id::text, jsonb_build_object('provider', p_provider, 'orderId', p_provider_order_id, 'paymentId', p_provider_payment_id, 'isTest', p_is_test));

  return jsonb_build_object('booking', to_jsonb(v_booking), 'issuedTickets', v_issued_tickets);
end;
$$;

revoke all on function public.confirm_paid_booking(uuid, text, text, text, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.confirm_paid_booking(uuid, text, text, text, integer, text, boolean) to service_role;

-- ─── 5. Complete Refund RPC (SERVICE_ROLE ONLY — releases inventory on full refund) ─
create or replace function public.complete_refund(
  p_provider_refund_id text,
  p_amount_minor integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund public.refunds%rowtype;
  v_booking public.bookings%rowtype;
  v_race public.races%rowtype;
  v_tier jsonb;
  v_reserved boolean;
  v_remaining_seats text[];
  v_new_booked_seats jsonb;
  v_new_tiers jsonb;
  v_is_partial boolean := false;
  v_new_booking_status text;
begin
  select * into v_refund from public.refunds where provider_refund_id = p_provider_refund_id for update;
  if not found then
    return jsonb_build_object('found', false);
  end if;
  if v_refund.status = 'PROCESSED' then
    return jsonb_build_object('found', true, 'alreadyProcessed', true);
  end if;

  update public.refunds set status = 'PROCESSED', updated_at = now() where id = v_refund.id returning * into v_refund;
  select * into v_booking from public.bookings where id = v_refund.booking_id for update;

  if p_amount_minor is not null and p_amount_minor < (v_booking.total * 100) then
    v_is_partial := true;
  elsif v_refund.amount_minor < (v_booking.total * 100) then
    v_is_partial := true;
  end if;

  v_new_booking_status := case when v_is_partial then 'PARTIALLY_REFUNDED' else 'REFUNDED' end;

  update public.bookings set status = v_new_booking_status, updated_at = now() where id = v_booking.id;
  update public.payments set status = v_new_booking_status, updated_at = now() where booking_id = v_booking.id and status in ('CAPTURED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED');

  if not v_is_partial then
    update public.tickets set status = 'REFUNDED' where booking_id = v_booking.id and status in ('VALID', 'CANCELLED');

    -- Release seats / GA inventory back to available pool atomically
    select * into v_race from public.races where id = v_booking.race_id for update;
    if found then
      select elem into v_tier from jsonb_array_elements(v_race.tiers) elem where elem->>'id' = v_booking.tier_id limit 1;
      if v_tier is not null then
        v_reserved := coalesce((v_tier->>'reserved')::boolean, false);
        if v_reserved then
          select coalesce(array_agg(val), '{}') into v_remaining_seats
          from jsonb_array_elements_text(coalesce(v_race.booked_seats->v_booking.tier_id, '[]'::jsonb)) val
          where not (val = any(v_booking.seats));
          v_new_booked_seats := jsonb_set(coalesce(v_race.booked_seats, '{}'::jsonb), array[v_booking.tier_id], to_jsonb(v_remaining_seats), true);
          v_new_tiers := v_race.tiers;
        else
          select jsonb_agg(
            case
              when elem->>'id' = v_booking.tier_id then jsonb_set(elem, '{remaining}', to_jsonb(least((elem->>'capacity')::integer, (elem->>'remaining')::integer + v_booking.quantity)))
              else elem
            end
          ) into v_new_tiers from jsonb_array_elements(v_race.tiers) elem;
          v_new_booked_seats := v_race.booked_seats;
        end if;
        update public.races set tiers = v_new_tiers, booked_seats = v_new_booked_seats, updated_at = now() where id = v_race.id;
      end if;
    end if;
  end if;

  insert into public.notifications (user_id, type, title, body)
  values (v_booking.user_id, 'refund', 'Refund Processed', 'Refund for booking ' || v_booking.reference || ' has been confirmed by the payment provider.');

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (null, 'payment_webhook', 'refund.processed', 'refund', v_refund.id::text, jsonb_build_object('bookingStatus', v_new_booking_status, 'providerRefundId', p_provider_refund_id));

  return jsonb_build_object('found', true, 'bookingId', v_booking.id, 'status', v_new_booking_status);
end;
$$;

revoke all on function public.complete_refund(text, integer) from public, anon, authenticated;
grant execute on function public.complete_refund(text, integer) to service_role;

-- ─── 6. Harden cancel_booking (prevent duplicate refund rows) ───────────────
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

  if v_booking.status in ('CANCELLED', 'REFUNDED', 'EXPIRED', 'REFUND_PENDING') then
    raise exception 'Booking cannot be cancelled from status %.', v_booking.status;
  end if;

  if v_booking.status in ('PENDING', 'AWAITING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_PROCESSING') then
    update public.bookings set status = 'CANCELLED', cancelled_at = now(), updated_at = now() where id = v_booking.id returning * into v_booking;
    if v_booking.hold_id is not null then
      update public.seat_holds set status = 'RELEASED' where id = v_booking.hold_id;
    end if;
    insert into public.notifications (user_id, type, title, body)
    values (v_booking.user_id, 'booking', 'Reservation Cancelled', 'Unpaid reservation ' || v_booking.reference || ' was cancelled and held seats released.');
  else
    -- Confirmed / paid orders enter REFUND_PENDING until provider confirms refund
    update public.bookings set status = 'REFUND_PENDING', updated_at = now() where id = v_booking.id returning * into v_booking;
    if not exists (select 1 from public.refunds where booking_id = v_booking.id and status in ('REQUESTED', 'APPROVED', 'PENDING')) then
      insert into public.refunds (booking_id, user_id, amount_minor, currency, reason, status, requested_by)
      values (v_booking.id, v_booking.user_id, round(v_booking.total * 100)::integer, v_booking.currency, 'Customer cancellation request', 'REQUESTED', v_uid);
    end if;
    update public.tickets set status = 'CANCELLED' where booking_id = v_booking.id and status = 'VALID';
    insert into public.notifications (user_id, type, title, body)
    values (v_booking.user_id, 'refund', 'Refund Request Submitted', 'Cancellation for ' || v_booking.reference || ' is pending refund review and provider confirmation.');
  end if;

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_uid, public.current_user_role(), 'booking.cancel_requested', 'booking', v_booking.id::text, jsonb_build_object('newStatus', v_booking.status));

  select count(*) into v_active_count from public.bookings where user_id = v_booking.user_id and status in ('CONFIRMED', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING');

  return jsonb_build_object('booking', to_jsonb(v_booking), 'activeBookings', v_active_count);
end;
$$;

revoke all on function public.cancel_booking(uuid) from public;
grant execute on function public.cancel_booking(uuid) to authenticated;

-- ─── 7. Account deletion request workflow (records request + audit trail) ────
create or replace function public.request_account_deletion(p_reason text default '')
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ticket_id uuid;
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '28000';
  end if;

  insert into public.support_tickets (user_id, subject, category, priority, status)
  values (v_uid, 'Account Deletion Request', 'account', 'HIGH', 'OPEN')
  returning id into v_ticket_id;

  insert into public.support_messages (ticket_id, sender_id, sender_role, body)
  values (v_ticket_id, v_uid, 'customer', 'I request permanent deletion of my account and personal data. Reason: ' || left(coalesce(trim(p_reason), 'Not specified'), 400));

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_uid, public.current_user_role(), 'account.deletion_requested', 'user', v_uid::text, jsonb_build_object('ticketId', v_ticket_id));

  return jsonb_build_object('ok', true, 'ticketId', v_ticket_id);
end;
$$;

revoke all on function public.request_account_deletion(text) from public;
grant execute on function public.request_account_deletion(text) to authenticated;

-- ─── 8. Admin review refund RPC (approve/reject with audit trail) ───────────
create or replace function public.admin_review_refund(
  p_refund_id uuid,
  p_decision text,
  p_note text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_refund public.refunds%rowtype;
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required.' using errcode = '42501';
  end if;

  if p_decision not in ('APPROVED', 'REJECTED') then
    raise exception 'Decision must be APPROVED or REJECTED.';
  end if;

  select * into v_refund from public.refunds where id = p_refund_id for update;
  if not found then
    raise exception 'Refund request not found.';
  end if;
  if v_refund.status <> 'REQUESTED' then
    raise exception 'Refund cannot be reviewed from status %.', v_refund.status;
  end if;

  update public.refunds
  set status = p_decision, reviewed_by = v_uid, updated_at = now()
  where id = p_refund_id
  returning * into v_refund;

  insert into public.audit_logs (actor_id, actor_role, action, entity_type, entity_id, details)
  values (v_uid, public.current_user_role(), 'refund.' || lower(p_decision), 'refund', v_refund.id::text, jsonb_build_object('note', left(coalesce(p_note, ''), 300)));

  return to_jsonb(v_refund);
end;
$$;

revoke all on function public.admin_review_refund(uuid, text, text) from public;
grant execute on function public.admin_review_refund(uuid, text, text) to authenticated;
