# F1 Grand Prix Ticket Booking — 2026

Interactive Formula 1 ticket booking platform featuring a **156-frame scroll & cursor-reactive background animation**, **Supabase Auth & Postgres backend**, interactive seat picker, demo checkout, promo codes, digital QR e-tickets, and booking management.

---

## One-Time Supabase Setup (Required!)
1. Open your Supabase project dashboard: **`tvjtjhcbdrmgaaowtbes`** (`https://tvjtjhcbdrmgaaowtbes.supabase.co`).
2. Go to **SQL Editor → New query**.
3. Copy the entire contents of **`supabase/schema.sql`**, paste it in, and click **Run**.
   This creates:
   - `public.profiles` (auto-populated on signup via `on_auth_user_created` trigger)
   - `public.races` (seeded with all 9 Grand Prix weekends & live seat inventory)
   - `public.promo_codes` (`PETRONAS15`, `SILVER10`, `W16VIP`)
   - `public.bookings` (protected by Row Level Security — users only see their own bookings)
   - Atomic RPC functions `public.create_booking(...)` and `public.cancel_booking(...)` to prevent double-booking and price tampering.
4. *(Optional for instant testing)* In **Authentication → Providers → Email**, disable **Confirm email** so new signups can log in immediately without clicking an email link.
5. In **Authentication → URL Configuration**, add your local URL (`http://localhost:8080`) and your deployed Vercel URL under **Redirect URLs**.

> **Security note:** `supabase-config.js` contains only your **publishable** key (`sb_publishable_...`), which is safe for browser apps because Row Level Security (RLS) enforces all access rules in Postgres. Never put a `service_role` / `sb_secret_` key in frontend code.

---

## Promo Codes
- `PETRONAS15` — 15% off ticket subtotal
- `SILVER10` — 10% off ticket subtotal
- `W16VIP` — $100 off orders $500+

---

## Deploy on Vercel
1. Push this repo to GitHub — Vercel auto-deploys from `main`.
2. Leave **Framework Preset** as *Other*, **Build Command** empty, and **Output Directory** empty.
3. No extra backend env vars are required since the frontend connects directly to Supabase over HTTPS with your publishable key and RLS policies.

## Run Locally (Windows)
Double-click **`start.bat`**, or run:
```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\server.ps1 -Port 8080
```
Then open **http://localhost:8080/**.

---

## Project Structure
```text
├── index.html          # Booking hero, box office, performance, drivers, modals
├── styles.css          # Layout, glassmorphism, fixed scroll background & HUD
├── booking.css         # Box office, booking wizard, seat map, auth & e-ticket CSS
├── app.js              # 156-frame preloader, scroll engine & cursor parallax
├── supabase-config.js  # Public Supabase project URL & publishable key
├── booking.js          # Supabase Auth, live catalog, seat map, RPC bookings & QR
├── supabase/schema.sql # One-time SQL setup (tables, RLS, triggers, RPCs, seed data)
├── vercel.json         # Static caching headers & security headers
├── assets/             # Local driver portraits (George Russell & Kimi Antonelli)
└── frames/             # 156 F1 animation frames (ezgif-frame-001..156.jpg)
```
