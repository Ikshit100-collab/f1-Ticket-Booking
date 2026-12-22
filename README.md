# Silver Arrow — F1 Grand Prix Ticket Booking Platform

Independent Formula 1 Grand Prix ticket-booking platform preserving the **156-frame scroll & cursor-reactive cinematic animation**, upgraded with **Supabase Auth & PostgreSQL**, **atomic seat holds**, **server-verified payment architecture (Razorpay)**, **verifiable opaque QR tickets**, a **Customer Dashboard**, and a **role-protected Admin Portal**.

> **Disclosure:** Silver Arrow is an independent ticket-booking platform and is not an official Formula 1, FIA, circuit, or Mercedes-AMG Petronas ticketing provider.

---

## Architecture Overview

- **Frontend:** Vanilla HTML/CSS/JS (zero build step) with modular `src/` utilities:
  - `app.js` — 156-frame priority preloader, scroll engine, cursor parallax, reduced-motion handling, accurate loading state.
  - `booking.js` — Supabase Auth, season-aware race discovery, atomic booking wizard (`AWAITING_PAYMENT` + 10-min seat hold), Razorpay Checkout integration, reservation summary.
  - `src/core/config.js` & `src/utils/format.js` — Status state machine, formatting, countdowns, opaque QR SVG renderer, safe CSV export.
  - `src/races/race-detail.js` — Race detail modal with timetable, countdown, circuit travel guidance, category comparison, and wishlist toggle.
  - `src/dashboard/customer-dashboard.js` — Overview, Bookings, Tickets, Wishlist, Payment History, Notifications, Support messaging, Profile & Security.
  - `src/admin/admin-portal.js` — RBAC-protected Analytics, Bookings + CSV export, Race publishing, Promo management, Refunds, QR Scanner / atomic check-in, Support queue, Audit logs.
- **Authoritative Database & Auth:** Supabase PostgreSQL + Supabase Auth (versioned migrations in `supabase/migrations/`). The legacy `/tmp` JSON-file mock database in `api/index.js` has been retired (`410 Gone`).
- **Serverless Backend (`api/`):** Stateless Vercel Node.js functions:
  - `GET /api/health` — Public boolean integration readiness probe (no secrets).
  - `POST /api/payments/create-order` — Creates (or safely reuses) Razorpay order using authoritative DB booking total & active hold check.
  - `POST /api/payments/verify` — Verifies HMAC-SHA256 signature & provider capture state, then calls `service_role`-only `confirm_paid_booking` RPC.
  - `POST /api/webhooks/razorpay` — Raw-body verified, idempotent webhook handler (`payment.authorized`, `payment.captured`, `payment.failed`, `refund.processed`, `refund.failed`).
  - `POST /api/tickets/verify` — Staff-only QR verification & atomic check-in.
  - `POST /api/tickets/pass` — Owner-only opaque QR ticket pass retrieval.
  - `POST /api/admin/refund` — Admin-only refund initiation (stays `PENDING` until provider confirms).
  - `GET /api/races/live-timing` — Honest live-timing adapter (`UNAVAILABLE` when unconfigured).
  - `POST /api/races/calendar-sync` — Admin-only official calendar feed adapter (`503` when unconfigured).

---

## Required Setup Steps

### 1. Apply Supabase Database Migrations
Run in **Supabase Dashboard → SQL Editor → New query** (in order):
1. Baseline (if starting on a fresh project): [`supabase/migrations/001_initial_legacy.sql`](supabase/migrations/001_initial_legacy.sql)
2. Production upgrade (safe & idempotent on existing projects): [`supabase/migrations/002_production_upgrade.sql`](supabase/migrations/002_production_upgrade.sql)
3. Critical bugfixes & hardening: [`supabase/migrations/003_bugfixes_and_hardening.sql`](supabase/migrations/003_bugfixes_and_hardening.sql)

This creates/upgrades `user_roles`, `seasons`, `circuits`, `races`, `race_sessions`, `ticket_categories`, `grandstands`, `seats`, `inventory`, `seat_holds`, `bookings`, `booking_items`, `tickets`, `ticket_secrets`, `payments`, `webhook_events`, `refunds`, `promo_codes`, `promo_redemptions`, `wishlists`, `notifications`, `support_tickets`, `support_messages`, `audit_logs`, `email_logs`, and `admin_activity`.

Legacy demo promo codes (`PETRONAS15`, `SILVER10`, `W16VIP`) are automatically **disabled** (`active = false`, `is_demo = true`).

### 2. Promote an Admin Account
After signing up in the app, copy your user UUID from **Supabase → Authentication → Users** and run:
```sql
insert into public.user_roles (user_id, role)
values ('YOUR-AUTH-USER-UUID', 'super_admin')
on conflict (user_id) do update set role = 'super_admin';
```

### 3. Configure Supabase Auth URLs
In **Supabase Dashboard → Authentication → URL Configuration**:
- **Site URL:** `https://your-production-domain.vercel.app`
- **Redirect URLs:** add `https://your-production-domain.vercel.app/**` and `http://localhost:8080/**`.

### 4. Configure Vercel Environment Variables
Copy placeholders from [`.env.example`](.env.example) into **Vercel → Project Settings → Environment Variables**:
- `SUPABASE_URL`
- `SUPABASE_SERVICE_ROLE_KEY` *(server-only — NEVER expose in browser code!)*
- `PAYMENT_PROVIDER=razorpay`
- `RAZORPAY_KEY_ID` & `RAZORPAY_KEY_SECRET` *(use `rzp_test_...` for sandbox testing)*
- `RAZORPAY_WEBHOOK_SECRET` *(configure webhook URL `https://your-domain.vercel.app/api/webhooks/razorpay`)*
- Optional: `RESEND_API_KEY` & `EMAIL_FROM`, `RACE_DATA_API_URL`, `LIVE_TIMING_API_URL`.

> Without Razorpay credentials, checkout safely stops at **`AWAITING_PAYMENT`** with a 10-minute seat hold — it never fakes a payment confirmation or issues an unauthorized entry ticket.

---

## Run Locally (Windows)
Double-click **`start.bat`**, or run:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1 -Port 8080
```
Open **http://localhost:8080/**.

## Run Static & Security Verification
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tests\verify.ps1
```
