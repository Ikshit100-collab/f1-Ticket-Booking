-- =============================================================================
-- Silver Arrow F1 Ticket Booking — Migration 004: Advisor Security & Perf Hardening
-- Fixes Supabase Security & Performance Advisor findings:
--   1. Revoke anon EXECUTE on privileged/auth-only SECURITY DEFINER functions.
--   2. Wrap auth.uid() in (select auth.uid()) across all RLS policies (initplan).
--   3. Eliminate multiple permissive SELECT policies per role (split FOR ALL).
--   4. Add covering indexes for foreign keys.
-- Non-destructive & idempotent.
-- =============================================================================

-- ─── 1. Lock down SECURITY DEFINER execute grants from anon ─────────────────
revoke execute on function public.handle_new_user() from public, anon, authenticated;
revoke execute on function public.handle_new_user_role() from public, anon, authenticated;

revoke execute on function public.admin_get_overview() from public, anon;
revoke execute on function public.admin_review_refund(uuid, text, text) from public, anon;
revoke execute on function public.cancel_booking(uuid) from public, anon;
revoke execute on function public.create_pending_booking(text, text, text, integer, text[], text[], text, text, text, text, text) from public, anon;
revoke execute on function public.get_my_ticket_pass(uuid) from public, anon;
revoke execute on function public.hold_seats(text, text, integer, text[]) from public, anon;
revoke execute on function public.release_expired_holds() from public, anon;
revoke execute on function public.request_account_deletion(text) from public, anon;
revoke execute on function public.verify_and_checkin_ticket(text, text, boolean) from public, anon;
revoke execute on function public.current_user_role() from public, anon;
revoke execute on function public.has_role(text[]) from public, anon;
revoke execute on function public.is_admin() from public, anon;
revoke execute on function public.is_staff() from public, anon;

-- Ensure authenticated & service_role retain required access
grant execute on function public.current_user_role() to authenticated, service_role;
grant execute on function public.has_role(text[]) to authenticated, service_role;
grant execute on function public.is_admin() to authenticated, service_role;
grant execute on function public.is_staff() to authenticated, service_role;
grant execute on function public.admin_get_overview() to authenticated;
grant execute on function public.admin_review_refund(uuid, text, text) to authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
grant execute on function public.create_pending_booking(text, text, text, integer, text[], text[], text, text, text, text, text) to authenticated;
grant execute on function public.get_my_ticket_pass(uuid) to authenticated;
grant execute on function public.hold_seats(text, text, integer, text[]) to authenticated;
grant execute on function public.release_expired_holds() to authenticated, service_role;
grant execute on function public.request_account_deletion(text) to authenticated;
grant execute on function public.verify_and_checkin_ticket(text, text, boolean) to authenticated, service_role;
-- Keep anonymized seat availability readable by anon visitors browsing seat maps
grant execute on function public.get_race_seat_availability(text, text) to anon, authenticated, service_role;

-- ─── 2. Optimize RLS policies with (select auth.uid()) & disjoint SELECT ────

-- profiles
drop policy if exists "profiles_select_own_or_staff" on public.profiles;
create policy "profiles_select_own_or_staff" on public.profiles for select to authenticated
  using ((select auth.uid()) = id or public.is_staff());

drop policy if exists "profiles_insert_own" on public.profiles;
create policy "profiles_insert_own" on public.profiles for insert to authenticated
  with check ((select auth.uid()) = id);

drop policy if exists "profiles_update_own" on public.profiles;
create policy "profiles_update_own" on public.profiles for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

-- user_roles (split FOR ALL so SELECT has only one permissive policy)
drop policy if exists "user_roles_select_own_or_admin" on public.user_roles;
create policy "user_roles_select_own_or_admin" on public.user_roles for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

drop policy if exists "user_roles_super_admin_manage" on public.user_roles;
drop policy if exists "user_roles_super_admin_insert" on public.user_roles;
drop policy if exists "user_roles_super_admin_update" on public.user_roles;
drop policy if exists "user_roles_super_admin_delete" on public.user_roles;
create policy "user_roles_super_admin_insert" on public.user_roles for insert to authenticated
  with check (public.has_role(array['super_admin']));
create policy "user_roles_super_admin_update" on public.user_roles for update to authenticated
  using (public.has_role(array['super_admin'])) with check (public.has_role(array['super_admin']));
create policy "user_roles_super_admin_delete" on public.user_roles for delete to authenticated
  using (public.has_role(array['super_admin']));

-- seasons
drop policy if exists "seasons_admin_write" on public.seasons;
drop policy if exists "seasons_admin_insert" on public.seasons;
drop policy if exists "seasons_admin_update" on public.seasons;
drop policy if exists "seasons_admin_delete" on public.seasons;
create policy "seasons_admin_insert" on public.seasons for insert to authenticated with check (public.is_admin());
create policy "seasons_admin_update" on public.seasons for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "seasons_admin_delete" on public.seasons for delete to authenticated using (public.is_admin());

-- circuits
drop policy if exists "circuits_admin_write" on public.circuits;
drop policy if exists "circuits_admin_insert" on public.circuits;
drop policy if exists "circuits_admin_update" on public.circuits;
drop policy if exists "circuits_admin_delete" on public.circuits;
create policy "circuits_admin_insert" on public.circuits for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "circuits_admin_update" on public.circuits for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "circuits_admin_delete" on public.circuits for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- races (disjoint anon vs authenticated SELECT so anon never needs is_staff())
drop policy if exists "races_public_read" on public.races;
drop policy if exists "races_anon_read" on public.races;
drop policy if exists "races_auth_read" on public.races;
create policy "races_anon_read" on public.races for select to anon using (is_published = true);
create policy "races_auth_read" on public.races for select to authenticated using (is_published = true or public.is_staff());

drop policy if exists "races_admin_write" on public.races;
drop policy if exists "races_admin_insert" on public.races;
drop policy if exists "races_admin_update" on public.races;
drop policy if exists "races_admin_delete" on public.races;
create policy "races_admin_insert" on public.races for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "races_admin_update" on public.races for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "races_admin_delete" on public.races for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- race_sessions
drop policy if exists "race_sessions_admin_write" on public.race_sessions;
drop policy if exists "race_sessions_admin_insert" on public.race_sessions;
drop policy if exists "race_sessions_admin_update" on public.race_sessions;
drop policy if exists "race_sessions_admin_delete" on public.race_sessions;
create policy "race_sessions_admin_insert" on public.race_sessions for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "race_sessions_admin_update" on public.race_sessions for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "race_sessions_admin_delete" on public.race_sessions for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- ticket_categories
drop policy if exists "ticket_categories_admin_write" on public.ticket_categories;
drop policy if exists "ticket_categories_admin_insert" on public.ticket_categories;
drop policy if exists "ticket_categories_admin_update" on public.ticket_categories;
drop policy if exists "ticket_categories_admin_delete" on public.ticket_categories;
create policy "ticket_categories_admin_insert" on public.ticket_categories for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "ticket_categories_admin_update" on public.ticket_categories for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "ticket_categories_admin_delete" on public.ticket_categories for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- grandstands
drop policy if exists "grandstands_admin_write" on public.grandstands;
drop policy if exists "grandstands_admin_insert" on public.grandstands;
drop policy if exists "grandstands_admin_update" on public.grandstands;
drop policy if exists "grandstands_admin_delete" on public.grandstands;
create policy "grandstands_admin_insert" on public.grandstands for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "grandstands_admin_update" on public.grandstands for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "grandstands_admin_delete" on public.grandstands for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- seats
drop policy if exists "seats_admin_write" on public.seats;
drop policy if exists "seats_admin_insert" on public.seats;
drop policy if exists "seats_admin_update" on public.seats;
drop policy if exists "seats_admin_delete" on public.seats;
create policy "seats_admin_insert" on public.seats for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "seats_admin_update" on public.seats for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "seats_admin_delete" on public.seats for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- inventory
drop policy if exists "inventory_admin_write" on public.inventory;
drop policy if exists "inventory_admin_insert" on public.inventory;
drop policy if exists "inventory_admin_update" on public.inventory;
drop policy if exists "inventory_admin_delete" on public.inventory;
create policy "inventory_admin_insert" on public.inventory for insert to authenticated with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "inventory_admin_update" on public.inventory for update to authenticated using (public.has_role(array['inventory_manager','admin','super_admin'])) with check (public.has_role(array['inventory_manager','admin','super_admin']));
create policy "inventory_admin_delete" on public.inventory for delete to authenticated using (public.has_role(array['inventory_manager','admin','super_admin']));

-- promo_codes (disjoint anon vs authenticated SELECT + split admin writes)
drop policy if exists "promo_codes_public_read" on public.promo_codes;
drop policy if exists "promo_codes_anon_read" on public.promo_codes;
drop policy if exists "promo_codes_auth_read" on public.promo_codes;
create policy "promo_codes_anon_read" on public.promo_codes for select to anon
  using (active = true and (starts_at is null or now() >= starts_at) and (expires_at is null or now() <= expires_at) and (max_redemptions is null or redeemed_count < max_redemptions));
create policy "promo_codes_auth_read" on public.promo_codes for select to authenticated
  using ((active = true and (starts_at is null or now() >= starts_at) and (expires_at is null or now() <= expires_at) and (max_redemptions is null or redeemed_count < max_redemptions)) or public.is_admin());

drop policy if exists "promo_codes_admin_manage" on public.promo_codes;
drop policy if exists "promo_codes_admin_insert" on public.promo_codes;
drop policy if exists "promo_codes_admin_update" on public.promo_codes;
drop policy if exists "promo_codes_admin_delete" on public.promo_codes;
create policy "promo_codes_admin_insert" on public.promo_codes for insert to authenticated with check (public.is_admin());
create policy "promo_codes_admin_update" on public.promo_codes for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy "promo_codes_admin_delete" on public.promo_codes for delete to authenticated using (public.is_admin());

-- User-owned tables with (select auth.uid())
drop policy if exists "seat_holds_select_own_or_staff" on public.seat_holds;
create policy "seat_holds_select_own_or_staff" on public.seat_holds for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "bookings_select_own_or_staff" on public.bookings;
create policy "bookings_select_own_or_staff" on public.bookings for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "booking_items_select_own_or_staff" on public.booking_items;
create policy "booking_items_select_own_or_staff" on public.booking_items for select to authenticated
  using (exists (select 1 from public.bookings b where b.id = booking_id and (b.user_id = (select auth.uid()) or public.is_staff())));

drop policy if exists "promo_redemptions_select_own_or_admin" on public.promo_redemptions;
create policy "promo_redemptions_select_own_or_admin" on public.promo_redemptions for select to authenticated
  using (user_id = (select auth.uid()) or public.is_admin());

drop policy if exists "tickets_select_own_or_staff" on public.tickets;
create policy "tickets_select_own_or_staff" on public.tickets for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "ticket_secrets_owner_read" on public.ticket_secrets;
create policy "ticket_secrets_owner_read" on public.ticket_secrets for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "payments_select_own_or_staff" on public.payments;
create policy "payments_select_own_or_staff" on public.payments for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "refunds_select_own_or_staff" on public.refunds;
create policy "refunds_select_own_or_staff" on public.refunds for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "wishlists_own" on public.wishlists;
create policy "wishlists_own" on public.wishlists for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "notifications_select_update_own" on public.notifications;
create policy "notifications_select_update_own" on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));

drop policy if exists "notifications_update_own" on public.notifications;
create policy "notifications_update_own" on public.notifications for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

drop policy if exists "support_tickets_select" on public.support_tickets;
create policy "support_tickets_select" on public.support_tickets for select to authenticated
  using (user_id = (select auth.uid()) or public.is_staff());

drop policy if exists "support_tickets_insert" on public.support_tickets;
create policy "support_tickets_insert" on public.support_tickets for insert to authenticated
  with check (user_id = (select auth.uid()));

drop policy if exists "support_messages_select" on public.support_messages;
create policy "support_messages_select" on public.support_messages for select to authenticated
  using (exists (select 1 from public.support_tickets t where t.id = ticket_id and (t.user_id = (select auth.uid()) or public.is_staff())));

drop policy if exists "support_messages_insert" on public.support_messages;
create policy "support_messages_insert" on public.support_messages for insert to authenticated
  with check (
    sender_id = (select auth.uid())
    and exists (select 1 from public.support_tickets t where t.id = ticket_id and (t.user_id = (select auth.uid()) or public.is_staff()))
  );

-- ─── 3. Covering indexes for unindexed foreign keys ─────────────────────────
create index if not exists idx_admin_activity_admin_id on public.admin_activity(admin_id);
create index if not exists idx_audit_logs_actor_id on public.audit_logs(actor_id);
create index if not exists idx_booking_items_booking_id on public.booking_items(booking_id);
create index if not exists idx_bookings_hold_id on public.bookings(hold_id);
create index if not exists idx_email_logs_user_id on public.email_logs(user_id);
create index if not exists idx_grandstands_category_id on public.grandstands(category_id);
create index if not exists idx_inventory_tier_id on public.inventory(tier_id);
create index if not exists idx_notifications_user_id on public.notifications(user_id);
create index if not exists idx_payments_booking_id on public.payments(booking_id);
create index if not exists idx_payments_user_id on public.payments(user_id);
create index if not exists idx_promo_codes_race_id on public.promo_codes(race_id);
create index if not exists idx_promo_redemptions_booking_id on public.promo_redemptions(booking_id);
create index if not exists idx_promo_redemptions_user_id on public.promo_redemptions(user_id);
create index if not exists idx_races_circuit_id on public.races(circuit_id);
create index if not exists idx_races_season_id on public.races(season_id);
create index if not exists idx_refunds_booking_id on public.refunds(booking_id);
create index if not exists idx_refunds_payment_id on public.refunds(payment_id);
create index if not exists idx_refunds_requested_by on public.refunds(requested_by);
create index if not exists idx_refunds_reviewed_by on public.refunds(reviewed_by);
create index if not exists idx_refunds_user_id on public.refunds(user_id);
create index if not exists idx_seat_holds_user_id on public.seat_holds(user_id);
create index if not exists idx_seats_tier_id on public.seats(tier_id);
create index if not exists idx_support_messages_sender_id on public.support_messages(sender_id);
create index if not exists idx_support_messages_ticket_id on public.support_messages(ticket_id);
create index if not exists idx_support_tickets_booking_id on public.support_tickets(booking_id);
create index if not exists idx_support_tickets_user_id on public.support_tickets(user_id);
create index if not exists idx_ticket_secrets_user_id on public.ticket_secrets(user_id);
create index if not exists idx_tickets_checked_in_by on public.tickets(checked_in_by);
create index if not exists idx_tickets_race_id on public.tickets(race_id);
create index if not exists idx_user_roles_assigned_by on public.user_roles(assigned_by);
create index if not exists idx_wishlists_race_id on public.wishlists(race_id);
