'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Writable temporary storage on Vercel serverless (ephemeral across cold starts).
// For durable multi-instance persistence in production, swap loadDb/saveDb with
// Vercel KV / Upstash Redis, Neon Postgres, or Supabase.
const DB_PATH = process.env.F1_DB_PATH || path.join('/tmp', 'f1-ticket-booking-db.json');
const SESSION_COOKIE = 'f1_session';
const SESSION_SECRET = process.env.SESSION_SECRET || 'f1-demo-secret-change-in-production-vercel';
const PBKDF2_ITERATIONS = 60000;

const PASS_MULTIPLIERS = {
  '3day': { id: '3day', label: '3-Day Weekend Pass', factor: 1.0, days: 'Fri – Sun' },
  'sun':  { id: 'sun',  label: 'Race Day (Sunday)',  factor: 0.72, days: 'Sun Only' },
  'sat':  { id: 'sat',  label: 'Qualifying (Saturday)', factor: 0.45, days: 'Sat Only' }
};

const ADD_ON_CATALOG = {
  pitwalk: { id: 'pitwalk', label: 'Pit-Lane Walk Access', price: 85 },
  shuttle: { id: 'shuttle', label: 'Circuit Shuttle Pass', price: 45 },
  merch:   { id: 'merch',   label: 'Official Team Cap Bundle', price: 55 }
};

const PROMO_CATALOG = {
  PETRONAS15: { code: 'PETRONAS15', type: 'percent', value: 15,  minSubtotal: 0,   label: '15% off ticket subtotal' },
  SILVER10:   { code: 'SILVER10',   type: 'percent', value: 10,  minSubtotal: 0,   label: '10% off ticket subtotal' },
  W16VIP:     { code: 'W16VIP',     type: 'fixed',   value: 100, minSubtotal: 500, label: '$100 off orders $500+' }
};

// ─── Crypto & Stateless Signed Cookie Helpers ───────────────────────────────

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync(password, salt, PBKDF2_ITERATIONS, 32, 'sha256');
  return { salt: salt.toString('base64'), hash: hash.toString('base64'), iter: PBKDF2_ITERATIONS };
}

function verifyPassword(password, saltB64, hashB64, iter) {
  if (!password || !saltB64 || !hashB64) return false;
  try {
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.pbkdf2Sync(password, salt, Number(iter) || PBKDF2_ITERATIONS, expected.length, 'sha256');
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(String(text)).digest('hex');
}

function signSession(user, maxAgeSeconds) {
  const payload = {
    uid: user.id,
    exp: Date.now() + maxAgeSeconds * 1000,
    jti: crypto.randomBytes(8).toString('hex')
  };
  const b64 = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  return `${b64}.${sig}`;
}

function verifySignedSession(token) {
  if (!token || !token.includes('.')) return null;
  const [b64, sig] = token.split('.');
  if (!b64 || !sig) return null;
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(b64).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (!payload || !payload.uid || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

function publicUser(u) {
  return {
    id: u.id,
    name: u.name,
    email: u.email,
    phone: u.phone || '',
    country: u.country || '',
    favoriteDriver: u.favoriteDriver || 'George Russell #63',
    createdAt: u.createdAt
  };
}

// ─── Seed Data & DB Persistence ─────────────────────────────────────────────

function makeTiers(ga, gs, plat, vip, gaLeft, gsLeft, platLeft, vipLeft) {
  return [
    { id: 'ga',         name: 'General Admission',    price: ga,   capacity: 120, remaining: gaLeft,   reserved: false, prefix: 'GA', perks: ['Open banking zones', 'Giant trackside screens', 'Fan zone access'] },
    { id: 'grandstand', name: 'Trackside Grandstand', price: gs,   capacity: 32,  remaining: gsLeft,   reserved: true,  prefix: 'GS', perks: ['Covered reserved seat', 'Start / chicane sightline', 'Dedicated food concourse'] },
    { id: 'platinum',   name: 'Turn 1 Platinum',      price: plat, capacity: 32,  remaining: platLeft, reserved: true,  prefix: 'T1', perks: ['Prime overtaking corner', 'Padded seat + shade', 'Fast-track entry gate'] },
    { id: 'vip',        name: 'Paddock Club VIP',     price: vip,  capacity: 32,  remaining: vipLeft,  reserved: true,  prefix: 'VP', perks: ['Pit-lane & garage tour', 'Chef hospitality & open bar', 'Above-pit terrace view'] }
  ];
}

function createSeedDb() {
  const demoPw = hashPassword('Formula1!2026');
  const demoUserId = 'usr_demo_001';
  const nowIso = new Date().toISOString();

  return {
    users: [
      {
        id: demoUserId,
        name: 'Alex Mercer',
        email: 'fan@silverarrow.f1',
        phone: '+44 7700 900123',
        country: 'United Kingdom',
        favoriteDriver: 'George Russell #63',
        passwordSalt: demoPw.salt,
        passwordHash: demoPw.hash,
        passwordIter: demoPw.iter,
        createdAt: nowIso
      }
    ],
    resetTokens: [],
    races: [
      {
        id: 'aus-2026', round: 1, dateLabel: '14–16 MAR', isoDate: '2026-03-15',
        name: 'Australian Grand Prix', city: 'Melbourne', country: 'Australia',
        circuit: 'Albert Park Circuit', length: '5.278 km', laps: 58, region: 'asia-pacific',
        tiers: makeTiers(189, 415, 695, 2890, 64, 24, 19, 8),
        bookedSeats: { grandstand: ['GS-A02', 'GS-A03', 'GS-B05'], platinum: ['T1-A01', 'T1-A02', 'T1-B06'], vip: ['VP-A04', 'VP-A05'] }
      },
      {
        id: 'jpn-2026', round: 3, dateLabel: '04–06 APR', isoDate: '2026-04-05',
        name: 'Japanese Grand Prix', city: 'Suzuka', country: 'Japan',
        circuit: 'Suzuka International Course', length: '5.807 km', laps: 53, region: 'asia-pacific',
        tiers: makeTiers(165, 390, 660, 2750, 48, 18, 14, 6),
        bookedSeats: { grandstand: ['GS-B01', 'GS-B02', 'GS-C04'], platinum: ['T1-A03', 'T1-A04', 'T1-C05'], vip: ['VP-B02', 'VP-B03'] }
      },
      {
        id: 'mia-2026', round: 6, dateLabel: '01–03 MAY', isoDate: '2026-05-03',
        name: 'Miami Grand Prix', city: 'Miami', country: 'United States',
        circuit: 'Miami International Autodrome', length: '5.412 km', laps: 57, region: 'americas',
        tiers: makeTiers(295, 620, 980, 3950, 38, 15, 10, 4),
        bookedSeats: { grandstand: ['GS-A01', 'GS-A06', 'GS-C03'], platinum: ['T1-A05', 'T1-A06', 'T1-B02'], vip: ['VP-A01', 'VP-A02', 'VP-B06'] }
      },
      {
        id: 'mon-2026', round: 8, dateLabel: '23–25 MAY', isoDate: '2026-05-24',
        name: 'Monaco Grand Prix', city: 'Monte Carlo', country: 'Monaco',
        circuit: 'Circuit de Monaco', length: '3.337 km', laps: 78, region: 'europe',
        tiers: makeTiers(340, 890, 1490, 5490, 14, 8, 6, 2),
        bookedSeats: { grandstand: ['GS-A03', 'GS-A04', 'GS-B07', 'GS-D02'], platinum: ['T1-A01', 'T1-A02', 'T1-A03', 'T1-C06'], vip: ['VP-A03', 'VP-A04', 'VP-B01'] }
      },
      {
        id: 'gbr-2026', round: 12, dateLabel: '04–06 JUL', isoDate: '2026-07-05',
        name: 'British Grand Prix', city: 'Silverstone', country: 'United Kingdom',
        circuit: 'Silverstone Circuit', length: '5.891 km', laps: 52, region: 'europe',
        tiers: makeTiers(245, 540, 895, 3490, 42, 20, 12, 7),
        bookedSeats: { grandstand: ['GS-B03', 'GS-B04'], platinum: ['T1-B04', 'T1-B05', 'T1-A07'], vip: ['VP-C04'] }
      },
      {
        id: 'ita-2026', round: 16, dateLabel: '05–07 SEP', isoDate: '2026-09-06',
        name: 'Italian Grand Prix', city: 'Monza', country: 'Italy',
        circuit: 'Autodromo Nazionale Monza', length: '5.793 km', laps: 53, region: 'europe',
        tiers: makeTiers(155, 375, 645, 2690, 58, 22, 15, 9),
        bookedSeats: { grandstand: ['GS-A05', 'GS-C01'], platinum: ['T1-A04', 'T1-D06'], vip: ['VP-A06'] }
      },
      {
        id: 'sgp-2026', round: 18, dateLabel: '03–05 OCT', isoDate: '2026-10-04',
        name: 'Singapore Grand Prix', city: 'Marina Bay', country: 'Singapore',
        circuit: 'Marina Bay Street Circuit', length: '4.940 km', laps: 62, region: 'asia-pacific',
        tiers: makeTiers(225, 560, 920, 3850, 32, 14, 11, 5),
        bookedSeats: { grandstand: ['GS-A07', 'GS-B06'], platinum: ['T1-B01', 'T1-B02', 'T1-C03'], vip: ['VP-B05', 'VP-C02'] }
      },
      {
        id: 'usa-2026', round: 20, dateLabel: '23–25 OCT', isoDate: '2026-10-25',
        name: 'United States Grand Prix', city: 'Austin', country: 'United States',
        circuit: 'Circuit of The Americas', length: '5.513 km', laps: 56, region: 'americas',
        tiers: makeTiers(215, 480, 790, 3290, 50, 21, 16, 7),
        bookedSeats: { grandstand: ['GS-C05', 'GS-C06'], platinum: ['T1-A02', 'T1-D04'], vip: ['VP-D01'] }
      },
      {
        id: 'uae-2026', round: 24, dateLabel: '04–06 DEC', isoDate: '2026-12-06',
        name: 'Abu Dhabi Grand Prix', city: 'Yas Island', country: 'UAE',
        circuit: 'Yas Marina Circuit', length: '5.281 km', laps: 58, region: 'asia-pacific',
        tiers: makeTiers(265, 610, 1050, 4290, 27, 12, 9, 4),
        bookedSeats: { grandstand: ['GS-D03', 'GS-D04'], platinum: ['T1-A06', 'T1-B07', 'T1-C01'], vip: ['VP-A02', 'VP-C06'] }
      }
    ],
    bookings: [
      {
        id: 'bkg_demo_001',
        reference: 'F1-2026-DEMO01',
        userId: demoUserId,
        raceId: 'gbr-2026',
        raceName: 'British Grand Prix',
        circuit: 'Silverstone Circuit',
        city: 'Silverstone',
        dateLabel: '04–06 JUL 2026',
        tierId: 'platinum',
        tierName: 'Turn 1 Platinum',
        passId: '3day',
        passLabel: '3-Day Weekend Pass',
        quantity: 2,
        seats: ['T1-B04', 'T1-B05'],
        addOns: [{ id: 'pitwalk', label: 'Pit-Lane Walk Access', price: 85 }],
        promoCode: 'SILVER10',
        subtotal: 1960,
        discount: 179,
        serviceFee: 89,
        total: 1870,
        holderName: 'Alex Mercer',
        holderEmail: 'fan@silverarrow.f1',
        holderPhone: '+44 7700 900123',
        payment: { method: 'card', brand: 'Visa', last4: '4242' },
        status: 'CONFIRMED',
        createdAt: nowIso
      }
    ]
  };
}

let memoryDb = null;

function loadDb() {
  if (memoryDb) return memoryDb;
  try {
    if (fs.existsSync(DB_PATH)) {
      memoryDb = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
      memoryDb.users = memoryDb.users || [];
      memoryDb.resetTokens = memoryDb.resetTokens || [];
      memoryDb.races = memoryDb.races || [];
      memoryDb.bookings = memoryDb.bookings || [];
      return memoryDb;
    }
  } catch {}
  memoryDb = createSeedDb();
  saveDb(memoryDb);
  return memoryDb;
}

function saveDb(db) {
  memoryDb = db;
  try {
    const tmp = `${DB_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(db), 'utf8');
    fs.renameSync(tmp, DB_PATH);
  } catch {}
}

// ─── Domain Helpers ─────────────────────────────────────────────────────────

function getAvailable(tier, race) {
  if (tier.reserved) {
    const booked = (race.bookedSeats && race.bookedSeats[tier.id]) || [];
    return Math.max(0, 32 - booked.length);
  }
  return Math.max(0, Number(tier.remaining) || 0);
}

function formatRaceSummary(race) {
  let totalAvailable = 0;
  let fromPrice = Infinity;
  const tiers = race.tiers.map((t) => {
    const rem = getAvailable(t, race);
    totalAvailable += rem;
    if (t.price < fromPrice) fromPrice = t.price;
    return {
      id: t.id,
      name: t.name,
      price: t.price,
      capacity: t.reserved ? 32 : t.capacity,
      remaining: rem,
      reserved: Boolean(t.reserved),
      prefix: t.prefix,
      perks: t.perks
    };
  });
  const status = totalAvailable === 0 ? 'SOLD OUT'
    : totalAvailable <= 35 ? 'LIMITED'
    : totalAvailable <= 65 ? 'FAST SELLING'
    : 'AVAILABLE';

  return {
    id: race.id,
    round: race.round,
    dateLabel: race.dateLabel,
    isoDate: race.isoDate,
    name: race.name,
    city: race.city,
    country: race.country,
    circuit: race.circuit,
    length: race.length,
    laps: race.laps,
    region: race.region,
    fromPrice,
    totalAvailable,
    status,
    tiers
  };
}

function calculateOrder(tier, passId, qty, addOnIds, promoCode) {
  const pass = PASS_MULTIPLIERS[passId] || PASS_MULTIPLIERS['3day'];
  const unitPrice = Math.round(tier.price * pass.factor);
  const ticketSubtotal = unitPrice * qty;

  const seen = new Set();
  const addOns = [];
  let addOnTotal = 0;
  if (Array.isArray(addOnIds)) {
    for (const raw of addOnIds) {
      const k = String(raw || '').trim().toLowerCase();
      if (ADD_ON_CATALOG[k] && !seen.has(k)) {
        seen.add(k);
        addOns.push(ADD_ON_CATALOG[k]);
        addOnTotal += ADD_ON_CATALOG[k].price * qty;
      }
    }
  }

  const subtotal = ticketSubtotal + addOnTotal;
  let discount = 0;
  let appliedPromo = null;
  let promoError = null;

  if (promoCode && String(promoCode).trim()) {
    const code = String(promoCode).trim().toUpperCase();
    const p = PROMO_CATALOG[code];
    if (!p) {
      promoError = `Promo code '${code}' is invalid or expired.`;
    } else if (ticketSubtotal < p.minSubtotal) {
      promoError = `Code ${code} requires a ticket subtotal of at least $${p.minSubtotal}.`;
    } else {
      discount = p.type === 'percent' ? Math.round(ticketSubtotal * (p.value / 100)) : Math.min(ticketSubtotal, p.value);
      appliedPromo = p;
    }
  }

  const afterDiscount = Math.max(0, subtotal - discount);
  const serviceFee = Math.round(afterDiscount * 0.05);
  const total = afterDiscount + serviceFee;

  return { pass, unitPrice, ticketSubtotal, addOns, addOnTotal, subtotal, discount, serviceFee, total, appliedPromo, promoError };
}

function sendJson(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

function parseCookies(req) {
  const out = {};
  const header = req.headers.cookie || '';
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function setSessionCookie(req, res, token, maxAge) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const secure = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

function clearSessionCookie(req, res) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const secure = isHttps ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`);
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
    req.on('error', () => resolve({}));
  });
}

function getAuthUser(req, db) {
  const cookies = parseCookies(req);
  const payload = verifySignedSession(cookies[SESSION_COOKIE]);
  if (!payload) return null;
  const user = db.users.find((u) => u.id === payload.uid);
  return user || null;
}

// ─── Serverless Entry Handler ───────────────────────────────────────────────

module.exports = async function handler(req, res) {
  const db = loadDb();
  const method = (req.method || 'GET').toUpperCase();
  const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname.replace(/\/+$/, '') || '/';

  try {
    // GET /api/races
    if (pathname === '/api/races' && method === 'GET') {
      const races = [...db.races].sort((a, b) => a.round - b.round).map(formatRaceSummary);
      return sendJson(res, 200, {
        races,
        addOns: Object.values(ADD_ON_CATALOG),
        passes: [PASS_MULTIPLIERS['3day'], PASS_MULTIPLIERS['sun'], PASS_MULTIPLIERS['sat']]
      });
    }

    // GET /api/races/:id/seats?tier=...
    const seatMatch = pathname.match(/^\/api\/races\/([^/]+)\/seats$/);
    if (seatMatch && method === 'GET') {
      const raceId = decodeURIComponent(seatMatch[1]);
      const race = db.races.find((r) => r.id === raceId);
      if (!race) return sendJson(res, 404, { error: 'Race not found.' });
      const tierId = parsedUrl.searchParams.get('tier') || 'grandstand';
      const tier = race.tiers.find((t) => t.id === tierId);
      if (!tier) return sendJson(res, 404, { error: 'Ticket tier not found.' });

      const booked = new Set((race.bookedSeats && race.bookedSeats[tierId]) || []);
      const seats = [];
      if (tier.reserved) {
        for (const row of ['A', 'B', 'C', 'D']) {
          for (let n = 1; n <= 8; n++) {
            const id = `${tier.prefix}-${row}${String(n).padStart(2, '0')}`;
            seats.push({ id, row, number: n, booked: booked.has(id) });
          }
        }
      }
      return sendJson(res, 200, { raceId, tierId, reserved: Boolean(tier.reserved), remaining: getAvailable(tier, race), seats });
    }

    // POST /api/promo
    if (pathname === '/api/promo' && method === 'POST') {
      const body = await readBody(req);
      const race = db.races.find((r) => r.id === body.raceId);
      if (!race) return sendJson(res, 404, { error: 'Race not found.' });
      const tier = race.tiers.find((t) => t.id === body.tierId);
      if (!tier) return sendJson(res, 404, { error: 'Tier not found.' });
      const qty = Math.max(1, Math.min(8, Number(body.quantity) || 1));
      const calc = calculateOrder(tier, String(body.passId || '3day'), qty, body.addOns, body.code);
      if (calc.promoError) return sendJson(res, 400, { error: calc.promoError });
      return sendJson(res, 200, { ok: true, promo: calc.appliedPromo, discount: calc.discount, subtotal: calc.subtotal, fee: calc.serviceFee, total: calc.total });
    }

    // POST /api/auth/register
    if (pathname === '/api/auth/register' && method === 'POST') {
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      const email = String(body.email || '').trim().toLowerCase();
      const pw = String(body.password || '');
      const phone = String(body.phone || '').trim();
      const favoriteDriver = String(body.favoriteDriver || 'George Russell #63').trim();

      if (name.length < 2) return sendJson(res, 400, { error: 'Please enter your full name.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return sendJson(res, 400, { error: 'Please enter a valid email address.' });
      if (pw.length < 8) return sendJson(res, 400, { error: 'Password must be at least 8 characters.' });
      if (db.users.some((u) => u.email === email)) return sendJson(res, 409, { error: 'An account with this email already exists.' });

      const hashed = hashPassword(pw);
      const newUser = {
        id: 'usr_' + crypto.randomBytes(6).toString('hex'),
        name,
        email,
        phone,
        country: '',
        favoriteDriver,
        passwordSalt: hashed.salt,
        passwordHash: hashed.hash,
        passwordIter: hashed.iter,
        createdAt: new Date().toISOString()
      };
      db.users.push(newUser);
      saveDb(db);

      const maxAge = 60 * 60 * 24 * 7;
      setSessionCookie(req, res, signSession(newUser, maxAge), maxAge);
      return sendJson(res, 201, { user: publicUser(newUser) });
    }

    // POST /api/auth/login
    if (pathname === '/api/auth/login' && method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const pw = String(body.password || '');
      const remember = Boolean(body.remember);

      const user = db.users.find((u) => u.email === email);
      if (!user || !verifyPassword(pw, user.passwordSalt, user.passwordHash, user.passwordIter)) {
        return sendJson(res, 401, { error: 'Invalid email or password.' });
      }
      const maxAge = remember ? 60 * 60 * 24 * 30 : 60 * 60 * 24;
      setSessionCookie(req, res, signSession(user, maxAge), maxAge);
      const activeBookings = db.bookings.filter((b) => b.userId === user.id && b.status === 'CONFIRMED').length;
      return sendJson(res, 200, { user: publicUser(user), activeBookings });
    }

    // POST /api/auth/logout
    if (pathname === '/api/auth/logout' && method === 'POST') {
      clearSessionCookie(req, res);
      return sendJson(res, 200, { ok: true });
    }

    // GET /api/auth/me
    if (pathname === '/api/auth/me' && method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 200, { user: null, activeBookings: 0 });
      const activeBookings = db.bookings.filter((b) => b.userId === user.id && b.status === 'CONFIRMED').length;
      return sendJson(res, 200, { user: publicUser(user), activeBookings });
    }

    // POST /api/auth/profile
    if (pathname === '/api/auth/profile' && method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Please sign in first.' });
      const body = await readBody(req);
      const name = String(body.name || '').trim();
      if (name.length < 2) return sendJson(res, 400, { error: 'Name must be at least 2 characters.' });
      user.name = name;
      user.phone = String(body.phone || '').trim();
      user.country = String(body.country || '').trim();
      user.favoriteDriver = String(body.favoriteDriver || user.favoriteDriver).trim();
      saveDb(db);
      return sendJson(res, 200, { user: publicUser(user) });
    }

    // POST /api/auth/password
    if (pathname === '/api/auth/password' && method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Please sign in first.' });
      const body = await readBody(req);
      if (!verifyPassword(String(body.currentPassword || ''), user.passwordSalt, user.passwordHash, user.passwordIter)) {
        return sendJson(res, 400, { error: 'Current password is incorrect.' });
      }
      const newPw = String(body.newPassword || '');
      if (newPw.length < 8) return sendJson(res, 400, { error: 'New password must be at least 8 characters.' });
      const hashed = hashPassword(newPw);
      user.passwordSalt = hashed.salt;
      user.passwordHash = hashed.hash;
      user.passwordIter = hashed.iter;
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    // POST /api/auth/forgot
    if (pathname === '/api/auth/forgot' && method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const user = db.users.find((u) => u.email === email);
      if (!user) {
        return sendJson(res, 200, { ok: true, message: 'If that email exists, a reset code has been generated.' });
      }
      const code = crypto.randomBytes(3).toString('hex').toUpperCase();
      db.resetTokens = db.resetTokens.filter((t) => t.userId !== user.id);
      db.resetTokens.push({ userId: user.id, email, codeHash: sha256Hex(code), expiresAt: Date.now() + 15 * 60 * 1000 });
      saveDb(db);
      return sendJson(res, 200, { ok: true, message: 'Simulated email sent with a 15-minute reset code.', demoCode: code });
    }

    // POST /api/auth/reset
    if (pathname === '/api/auth/reset' && method === 'POST') {
      const body = await readBody(req);
      const email = String(body.email || '').trim().toLowerCase();
      const code = String(body.code || '').trim().toUpperCase();
      const newPw = String(body.newPassword || '');
      if (newPw.length < 8) return sendJson(res, 400, { error: 'New password must be at least 8 characters.' });

      const entry = db.resetTokens.find((t) => t.email === email && t.codeHash === sha256Hex(code) && Date.now() < t.expiresAt);
      if (!entry) return sendJson(res, 400, { error: 'Invalid or expired reset code.' });
      const user = db.users.find((u) => u.id === entry.userId);
      if (!user) return sendJson(res, 404, { error: 'Account not found.' });

      const hashed = hashPassword(newPw);
      user.passwordSalt = hashed.salt;
      user.passwordHash = hashed.hash;
      user.passwordIter = hashed.iter;
      db.resetTokens = db.resetTokens.filter((t) => t.userId !== user.id);
      saveDb(db);
      return sendJson(res, 200, { ok: true });
    }

    // GET /api/bookings
    if (pathname === '/api/bookings' && method === 'GET') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Please sign in to view your bookings.' });
      const bookings = db.bookings
        .filter((b) => b.userId === user.id)
        .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
      return sendJson(res, 200, { bookings });
    }

    // POST /api/bookings
    if (pathname === '/api/bookings' && method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Please sign in or create an account to complete booking.' });
      const body = await readBody(req);

      const race = db.races.find((r) => r.id === body.raceId);
      if (!race) return sendJson(res, 404, { error: 'Selected Grand Prix not found.' });
      const tier = race.tiers.find((t) => t.id === body.tierId);
      if (!tier) return sendJson(res, 404, { error: 'Selected ticket tier not found.' });

      const qty = Number(body.quantity);
      if (!Number.isInteger(qty) || qty < 1 || qty > 8) return sendJson(res, 400, { error: 'Quantity must be between 1 and 8 tickets.' });
      const avail = getAvailable(tier, race);
      if (avail < qty) return sendJson(res, 409, { error: `Only ${avail} tickets left in ${tier.name}.` });

      let selectedSeats = [];
      if (tier.reserved) {
        const requested = [...new Set((body.seats || []).map((s) => String(s).trim().toUpperCase()))];
        if (requested.length !== qty) return sendJson(res, 400, { error: `Please select exactly ${qty} seat(s) on the stand map.` });
        const taken = new Set((race.bookedSeats && race.bookedSeats[tier.id]) || []);
        const validRe = new RegExp(`^${tier.prefix}-[ABCD]0[1-8]$`);
        for (const s of requested) {
          if (!validRe.test(s)) return sendJson(res, 400, { error: `Invalid seat ID: ${s}` });
          if (taken.has(s)) return sendJson(res, 409, { error: `Seat ${s} was just booked. Please pick another.` });
        }
        selectedSeats = requested;
      } else {
        selectedSeats = Array.from({ length: qty }, () => 'GA-ZONE');
      }

      const holderName = String(body.holderName || '').trim();
      const holderEmail = String(body.holderEmail || '').trim();
      const holderPhone = String(body.holderPhone || '').trim();
      if (holderName.length < 2) return sendJson(res, 400, { error: 'Please provide ticket holder full name.' });
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(holderEmail)) return sendJson(res, 400, { error: 'Please provide a valid confirmation email.' });

      const payMethod = String(body.paymentMethod || '').trim().toLowerCase();
      let payBrand = 'Demo';
      let payLast4 = '0000';
      if (payMethod === 'card') {
        const digits = String(body.cardNumber || '').replace(/\D/g, '');
        if (digits.length < 13 || digits.length > 19) return sendJson(res, 400, { error: 'Please enter a valid card number.' });
        payLast4 = digits.slice(-4);
        payBrand = digits.startsWith('4') ? 'Visa' : (digits.startsWith('34') || digits.startsWith('37')) ? 'Amex' : 'Mastercard';
      } else if (payMethod === 'upi') {
        if (!/^[^@\s]+@[^@\s]+$/.test(String(body.upiId || '').trim())) return sendJson(res, 400, { error: 'Please enter a valid UPI ID (e.g. name@okaxis).' });
        payBrand = 'UPI';
        payLast4 = 'UPI';
      } else if (payMethod === 'wallet') {
        payBrand = 'Digital Wallet';
        payLast4 = 'PAY';
      } else {
        return sendJson(res, 400, { error: 'Please choose a payment method.' });
      }

      const calc = calculateOrder(tier, String(body.passId || '3day'), qty, body.addOns, body.promoCode);
      if (body.promoCode && String(body.promoCode).trim() && calc.promoError) {
        return sendJson(res, 400, { error: calc.promoError });
      }

      if (tier.reserved) {
        race.bookedSeats = race.bookedSeats || {};
        race.bookedSeats[tier.id] = [...(race.bookedSeats[tier.id] || []), ...selectedSeats];
      } else {
        tier.remaining = Math.max(0, tier.remaining - qty);
      }

      const booking = {
        id: 'bkg_' + crypto.randomBytes(6).toString('hex'),
        reference: 'F1-2026-' + crypto.randomBytes(3).toString('hex').toUpperCase(),
        userId: user.id,
        raceId: race.id,
        raceName: race.name,
        circuit: race.circuit,
        city: race.city,
        dateLabel: `${race.dateLabel} 2026`,
        tierId: tier.id,
        tierName: tier.name,
        passId: calc.pass.id,
        passLabel: calc.pass.label,
        quantity: qty,
        seats: selectedSeats,
        addOns: calc.addOns,
        promoCode: calc.appliedPromo ? calc.appliedPromo.code : null,
        subtotal: calc.subtotal,
        discount: calc.discount,
        serviceFee: calc.serviceFee,
        total: calc.total,
        holderName,
        holderEmail,
        holderPhone,
        payment: { method: payMethod, brand: payBrand, last4: payLast4 },
        status: 'CONFIRMED',
        createdAt: new Date().toISOString()
      };

      db.bookings.push(booking);
      saveDb(db);

      const activeBookings = db.bookings.filter((b) => b.userId === user.id && b.status === 'CONFIRMED').length;
      return sendJson(res, 201, { booking, activeBookings, race: formatRaceSummary(race) });
    }

    // POST /api/bookings/:id/cancel
    const cancelMatch = pathname.match(/^\/api\/bookings\/([^/]+)\/cancel$/);
    if (cancelMatch && method === 'POST') {
      const user = getAuthUser(req, db);
      if (!user) return sendJson(res, 401, { error: 'Please sign in first.' });
      const bookingId = decodeURIComponent(cancelMatch[1]);
      const booking = db.bookings.find((b) => b.id === bookingId && b.userId === user.id);
      if (!booking) return sendJson(res, 404, { error: 'Booking not found.' });
      if (booking.status === 'CANCELLED') return sendJson(res, 400, { error: 'Booking is already cancelled.' });

      booking.status = 'CANCELLED';
      booking.cancelledAt = new Date().toISOString();

      const race = db.races.find((r) => r.id === booking.raceId);
      if (race) {
        const tier = race.tiers.find((t) => t.id === booking.tierId);
        if (tier) {
          if (tier.reserved) {
            const toRelease = new Set(booking.seats || []);
            race.bookedSeats[tier.id] = ((race.bookedSeats && race.bookedSeats[tier.id]) || []).filter((s) => !toRelease.has(s));
          } else {
            tier.remaining = Math.min(tier.capacity, tier.remaining + booking.quantity);
          }
        }
      }
      saveDb(db);

      const activeBookings = db.bookings.filter((b) => b.userId === user.id && b.status === 'CONFIRMED').length;
      return sendJson(res, 200, { booking, activeBookings });
    }

    return sendJson(res, 404, { error: 'API endpoint not found.' });
  } catch (err) {
    console.error(err);
    return sendJson(res, 500, { error: 'Internal server error.' });
  }
};
