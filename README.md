# F1 Grand Prix Ticket Booking — 2026

Interactive Formula 1 ticket booking platform featuring a **156-frame scroll & cursor-reactive background animation**, authentication system, interactive seat picker, demo checkout, promo codes, digital QR e-tickets, and booking management.

Works both **locally on Windows** (zero installs via `start.bat` / `server.ps1`) and **on Vercel** (zero build step via `api/index.js` serverless function).

---

## Live Demo Account & Promo Codes
- **Demo Account:** `fan@silverarrow.f1` / `Formula1!2026` (pre-seeded with 1 confirmed British GP booking `F1-2026-DEMO01`)
- **Promo Codes:**
  - `PETRONAS15` — 15% off ticket subtotal
  - `SILVER10` — 10% off ticket subtotal
  - `W16VIP` — $100 off orders $500+

---

## Features
- **Fixed Live F1 Background:** 156 high-resolution 1080p frames scrubbed continuously by page scroll and shifted with damped cursor parallax.
- **Official Box Office (`#calendar`):** 9 Grand Prix rounds with live search, region filters (*Asia-Pacific*, *Europe*, *Americas*), sorting, and real-time pass availability bars.
- **3-Step Booking Wizard:**
  1. Pass duration (`3-Day`, `Race Day`, `Qualifying`), tier (`General Admission`, `Trackside Grandstand`, `Turn 1 Platinum`, `Paddock Club VIP`), quantity (`1–8`), and live **interactive seat map** (`A–D` × `01–08`).
  2. Attendee info, optional add-ons (*Pit-Lane Walk*, *Circuit Shuttle*, *Official Team Cap Bundle*), and server-validated promo codes.
  3. **Demo Checkout** (Card, UPI, Digital Wallet — no real card charged or stored).
- **Authentication & Account System:** Registration, login, logout, salted PBKDF2 password hashing, `HttpOnly` session cookies, profile editing, password change, and simulated forgot/reset password flow.
- **Digital E-Tickets & Management:** Boarding-pass layout with locally generated SVG QR code, print/PDF ticket view (`@media print`), order history, and cancellation with instant seat release.
- **Controls:** `Space` auto-scroll · `H` toggle UI · `R` return to top · drag bottom teal timeline rail to scrub.

---

## Deploy on Vercel
1. Push this repository to GitHub.
2. In [Vercel](https://vercel.com/new), import **`Ikshit100-collab/f1-Ticket-Booking`**.
3. Keep the defaults (**Framework Preset:** *Other*, **Build Command:** *(empty)*, **Output Directory:** *(empty)*).
4. Optional recommended environment variable in **Project Settings → Environment Variables**:
   - `SESSION_SECRET` — any long random string used to sign session cookies.
5. Click **Deploy**.

> **Note on Vercel serverless storage:** `api/index.js` stores demo bookings and newly registered accounts in `/tmp/f1-ticket-booking-db.json` (writable on Vercel, ephemeral across cold starts). Signed `HttpOnly` session cookies remain valid across requests via `SESSION_SECRET`. For permanent multi-instance persistence in production, replace `loadDb()` / `saveDb()` in `api/index.js` with **Vercel KV / Upstash Redis**, **Neon Postgres**, or **Supabase**.

---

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
├── booking.js          # Auth, live catalog, wizard, seat picker, QR e-tickets
├── api/index.js        # Vercel Node.js serverless API (mirrors server.ps1)
├── vercel.json         # API rewrite, immutable cache headers & security headers
├── package.json        # Node >=18 engine metadata (zero npm dependencies)
├── .vercelignore       # Excludes Windows local server files & local DB
├── server.ps1          # Local Windows PowerShell HTTP + API server
├── start.bat           # One-click local launcher
├── assets/             # Local driver portraits (George Russell & Kimi Antonelli)
└── frames/             # 156 F1 animation frames (ezgif-frame-001..156.jpg)
```
