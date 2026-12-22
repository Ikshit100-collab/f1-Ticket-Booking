// Silver Arrow — Upgraded Booking, Auth, Holds, Payment Verification & Portal Wiring
// Authoritative backend: Supabase PostgreSQL + Supabase Auth + stateless /api/* endpoints.
// Never confirms a booking from browser checkout submit without verified payment!
(() => {
  'use strict';

  const U = () => window.SA_UTILS;
  const CFG = () => window.SA_CONFIG;
  const cfg = window.F1_SUPABASE_CONFIG || {};
  const sb = (window.supabase && cfg.url && cfg.publishableKey)
    ? window.supabase.createClient(cfg.url, cfg.publishableKey)
    : null;

  const PASS_CATALOG = [
    { id: '3day', label: '3-Day Weekend Pass', factor: 1.00, days: 'Fri – Sun' },
    { id: 'sun',  label: 'Race Day (Sunday)',  factor: 0.72, days: 'Sun Only' },
    { id: 'sat',  label: 'Qualifying (Saturday)', factor: 0.45, days: 'Sat Only' }
  ];

  const ADD_ON_CATALOG = [
    { id: 'pitwalk', label: 'Pit-Lane Walk Access', price: 85 },
    { id: 'shuttle', label: 'Circuit Shuttle Pass', price: 45 },
    { id: 'merch',   label: 'Team Cap Bundle', price: 55 }
  ];

  const state = {
    user: null,
    role: 'customer',
    activeBookings: 0,
    seasons: [],
    races: [],
    wishlist: new Set(),
    addOns: ADD_ON_CATALOG,
    passes: PASS_CATALOG,
    schemaMissing: false,
    migrationNeeded: false,
    paymentMode: 'unconfigured',
    filterRegion: 'all',
    filterSeason: 'all',
    filterAvail: 'all',
    filterCountry: 'all',
    filterTier: 'all',
    filterBudget: 0,
    filterMonth: '',
    searchQuery: '',
    sortBy: 'round',
    authTab: 'login',
    authReturnToCheckout: false,
    wizard: null
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => U().esc(s);
  const money = (n, cur = 'USD') => U().formatMoney(n, cur);

  function toast(message, isError = false) {
    const stack = $('toast-stack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' is-error' : '');
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(12px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3800);
  }

  function isMissingSchemaError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return err.code === 'PGRST205' || err.code === 'PGRST202' || err.code === '42P01' || /schema cache/i.test(msg) || /does not exist/i.test(msg);
  }

  function normalizeRace(row) {
    const bookedSeats = row.booked_seats || {};
    let totalAvailable = 0;
    let fromPrice = Infinity;
    const tiers = (row.tiers || []).map((t) => {
      const bookedArr = Array.isArray(bookedSeats[t.id]) ? bookedSeats[t.id] : [];
      const rem = t.reserved ? Math.max(0, 32 - bookedArr.length) : Math.max(0, Number(t.remaining) || 0);
      totalAvailable += rem;
      if (Number(t.price) < fromPrice) fromPrice = Number(t.price);
      return {
        id: t.id,
        name: t.name,
        price: Number(t.price),
        capacity: t.reserved ? 32 : Number(t.capacity),
        remaining: rem,
        reserved: Boolean(t.reserved),
        prefix: t.prefix,
        perks: Array.isArray(t.perks) ? t.perks : []
      };
    });

    const status = totalAvailable === 0 ? 'SOLD OUT'
      : totalAvailable <= 35 ? 'LIMITED'
      : totalAvailable <= 65 ? 'FAST SELLING'
      : 'AVAILABLE';

    return {
      id: row.id,
      round: Number(row.round),
      seasonYear: Number(row.season_year || 2026),
      seasonId: row.season_id || `season-${row.season_year || 2026}`,
      circuitId: row.circuit_id || null,
      dateLabel: row.date_label,
      isoDate: row.iso_date,
      eventStart: row.event_start || null,
      eventEnd: row.event_end || null,
      timezone: row.timezone || 'UTC',
      name: row.name,
      city: row.city,
      country: row.country,
      circuit: row.circuit,
      length: row.length,
      laps: Number(row.laps),
      region: row.continent || row.region,
      isPublished: row.is_published !== false,
      dataSource: row.data_source || 'sample_seed',
      sourceAttribution: row.source_attribution || '',
      bookedSeats,
      fromPrice: Number.isFinite(fromPrice) ? fromPrice : 0,
      totalAvailable,
      status,
      tiers
    };
  }

  function normalizeBooking(row) {
    return {
      id: row.id,
      reference: row.reference,
      userId: row.user_id,
      raceId: row.race_id,
      seasonYear: row.season_year || 2026,
      raceName: row.race_name,
      circuit: row.circuit,
      city: row.city,
      dateLabel: row.date_label,
      tierId: row.tier_id,
      tierName: row.tier_name,
      passId: row.pass_id,
      passLabel: row.pass_label,
      quantity: Number(row.quantity),
      seats: Array.isArray(row.seats) ? row.seats : [],
      addOns: Array.isArray(row.add_ons) ? row.add_ons : [],
      promoCode: row.promo_code,
      subtotal: Number(row.subtotal),
      discount: Number(row.discount),
      serviceFee: Number(row.service_fee),
      total: Number(row.total),
      currency: row.currency || 'USD',
      holderName: row.holder_name,
      holderEmail: row.holder_email,
      holderPhone: row.holder_phone || '',
      payment: {
        method: row.payment_method || 'pending',
        brand: row.payment_brand || 'Unpaid',
        last4: row.payment_last4 || '----'
      },
      isTest: Boolean(row.is_test_transaction),
      status: row.status,
      createdAt: row.created_at
    };
  }

  // ─── Modal Helpers ────────────────────────────────────────────────
  function syncModalBodyFlag() {
    const anyOpen = document.querySelectorAll('.modal-backdrop:not([hidden])').length > 0;
    document.body.classList.toggle('modal-open', anyOpen);
  }
  function openModal(id) { const el = $(id); if (el) { el.hidden = false; syncModalBodyFlag(); } }
  function closeModal(id) { const el = $(id); if (el) { el.hidden = true; syncModalBodyFlag(); } }

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) { closeModal(closeBtn.dataset.closeModal); return; }
    if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
      e.target.hidden = true; syncModalBodyFlag();
    }
    const dd = $('user-dropdown');
    if (dd && !dd.hidden && !e.target.closest('#auth-slot')) dd.hidden = true;
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const open = Array.from(document.querySelectorAll('.modal-backdrop:not([hidden])'));
      if (open.length > 0) { open[open.length - 1].hidden = true; syncModalBodyFlag(); }
      const dd = $('user-dropdown');
      if (dd) dd.hidden = true;
    }
  });

  // ─── Data Loading ─────────────────────────────────────────────────
  async function checkHealth() {
    try {
      const res = await fetch('/api/health');
      if (!res.ok) return;
      const data = await res.json();
      state.paymentMode = data?.integrations?.razorpayMode || 'unconfigured';
    } catch {
      state.paymentMode = 'unconfigured';
    }
  }

  async function loadProfileAndRole(authUser) {
    if (!authUser || !sb) return { user: null, role: 'customer' };
    const meta = authUser.user_metadata || {};
    const fallback = {
      id: authUser.id,
      name: meta.name || (authUser.email ? authUser.email.split('@')[0] : 'Customer'),
      email: authUser.email || '',
      phone: meta.phone || '',
      country: meta.country || '',
      favoriteDriver: meta.favorite_driver || 'George Russell #63'
    };
    let role = 'customer';

    try {
      const [{ data: prof, error: pErr }, { data: rRow }] = await Promise.all([
        sb.from('profiles').select('id, name, email, phone, country, favorite_driver').eq('id', authUser.id).maybeSingle(),
        sb.from('user_roles').select('role').eq('user_id', authUser.id).maybeSingle()
      ]);
      if (rRow?.role) role = rRow.role;
      if (pErr && isMissingSchemaError(pErr)) state.schemaMissing = true;
      if (prof) {
        return {
          user: {
            id: prof.id,
            name: prof.name || fallback.name,
            email: prof.email || fallback.email,
            phone: prof.phone || '',
            country: prof.country || '',
            favoriteDriver: prof.favorite_driver || 'George Russell #63'
          },
          role
        };
      }
      await sb.from('profiles').upsert({
        id: authUser.id, name: fallback.name, email: fallback.email, phone: fallback.phone,
        country: fallback.country, favorite_driver: fallback.favoriteDriver
      });
    } catch {}
    return { user: fallback, role };
  }

  async function refreshActiveBookingsAndWishlist() {
    if (!state.user || !sb) { state.activeBookings = 0; state.wishlist = new Set(); return; }
    try {
      const [{ count }, { data: wl }] = await Promise.all([
        sb.from('bookings').select('id', { count: 'exact', head: true }).eq('user_id', state.user.id).in('status', ['CONFIRMED', 'AWAITING_PAYMENT', 'PAYMENT_PROCESSING']),
        sb.from('wishlists').select('race_id').eq('user_id', state.user.id)
      ]);
      if (typeof count === 'number') state.activeBookings = count;
      state.wishlist = new Set((wl || []).map((w) => w.race_id));
    } catch {}
  }

  async function fetchRacesAndSeasons() {
    if (!sb) throw new Error('Supabase client is not loaded.');
    const { data: raceRows, error } = await sb.from('races').select('*').order('round', { ascending: true });
    if (error) throw error;
    state.schemaMissing = false;
    state.races = (raceRows || []).map(normalizeRace)
      .filter((r) => r.isPublished || CFG().staffRoles.includes(state.role))
      .sort((a, b) => (b.seasonYear - a.seasonYear) || (a.round - b.round));

    const { data: seasonRows, error: sErr } = await sb.from('seasons').select('*').order('year', { ascending: false });
    if (sErr) {
      state.migrationNeeded = isMissingSchemaError(sErr);
      state.seasons = [...new Set(state.races.map((r) => r.seasonYear))].map((y) => ({ year: y, label: `${y} Season` }));
    } else {
      state.migrationNeeded = false;
      state.seasons = seasonRows || [];
    }
    populateSeasonSelect();
  }

  function populateSeasonSelect() {
    const sel = $('race-season');
    if (sel) {
      const prev = state.filterSeason;
      sel.innerHTML = `<option value="all">All Seasons</option>` +
        state.seasons.map((s) => `<option value="${esc(s.year)}">${esc(s.label || `${s.year} Season`)}</option>`).join('');
      sel.value = prev;
    }
    const cSel = $('race-country');
    if (cSel) {
      const prevC = state.filterCountry;
      const countries = [...new Set(state.races.map((r) => r.country).filter(Boolean))].sort();
      cSel.innerHTML = `<option value="all">All Countries</option>` +
        countries.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
      cSel.value = prevC;
    }
  }

  async function fetchSeatMap(raceId, tierId) {
    const { data, error } = await sb.from('races').select('id, tiers, booked_seats').eq('id', raceId).single();
    if (error) throw error;
    const race = normalizeRace(data);
    const tier = race.tiers.find((t) => t.id === tierId);
    if (!tier) throw new Error('Ticket category not found.');

    // Fetch anonymized real-time held seats (migration 003); degrades cleanly if 003 not yet applied
    let heldSeatsArr = [];
    let heldGaQty = 0;
    try {
      const { data: avail, error: aErr } = await sb.rpc('get_race_seat_availability', { p_race_id: raceId, p_tier_id: tierId });
      if (!aErr && avail) {
        heldSeatsArr = Array.isArray(avail.heldSeats?.[tierId]) ? avail.heldSeats[tierId] : [];
        heldGaQty = Number(avail.heldCounts?.[tierId] || 0);
      }
    } catch {}

    const bookedSet = new Set(Array.isArray(race.bookedSeats[tierId]) ? race.bookedSeats[tierId] : []);
    const heldSet = new Set(heldSeatsArr);
    const seats = [];
    if (tier.reserved) {
      for (const row of ['A', 'B', 'C', 'D']) {
        for (let n = 1; n <= 8; n++) {
          const id = `${tier.prefix}-${row}${String(n).padStart(2, '0')}`;
          seats.push({ id, row, number: n, booked: bookedSet.has(id), held: !bookedSet.has(id) && heldSet.has(id) });
        }
      }
    }
    const effectiveRemaining = tier.reserved
      ? seats.filter((s) => !s.booked && !s.held).length
      : Math.max(0, tier.remaining - heldGaQty);
    return { raceId, tierId, reserved: Boolean(tier.reserved), remaining: effectiveRemaining, seats };
  }

  async function validatePromoCode(code, ticketSubtotal, raceId = null, tierId = null) {
    const clean = String(code || '').trim().toUpperCase();
    const { data, error } = await sb
      .from('promo_codes')
      .select('code, type, value, min_subtotal, label, active, starts_at, expires_at, max_redemptions, redeemed_count, race_id, tier_id')
      .eq('code', clean)
      .eq('active', true)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`Promo code '${clean}' is not active or does not exist.`);
    if (data.starts_at && Date.now() < new Date(data.starts_at).getTime()) {
      throw new Error(`Code ${data.code} is not yet active.`);
    }
    if (data.expires_at && Date.now() > new Date(data.expires_at).getTime()) {
      throw new Error(`Code ${data.code} has expired.`);
    }
    if (data.max_redemptions != null && Number(data.redeemed_count || 0) >= Number(data.max_redemptions)) {
      throw new Error(`Code ${data.code} has reached its redemption limit.`);
    }
    if (data.race_id && raceId && data.race_id !== raceId) {
      throw new Error(`Code ${data.code} is not valid for this Grand Prix.`);
    }
    if (data.tier_id && tierId && data.tier_id !== tierId) {
      throw new Error(`Code ${data.code} is not valid for this ticket category.`);
    }
    if (ticketSubtotal < Number(data.min_subtotal || 0)) {
      throw new Error(`Code ${data.code} requires a ticket subtotal of at least $${data.min_subtotal}.`);
    }
    return { code: data.code, type: data.type, value: Number(data.value), minSubtotal: Number(data.min_subtotal || 0), label: data.label };
  }

  async function toggleWishlist(raceId) {
    if (!state.user) { openAuthModal('login'); return false; }
    try {
      if (state.wishlist.has(raceId)) {
        await sb.from('wishlists').delete().eq('user_id', state.user.id).eq('race_id', raceId);
        state.wishlist.delete(raceId);
        toast('Removed from wishlist.');
        renderRaces();
        return false;
      } else {
        await sb.from('wishlists').upsert({ user_id: state.user.id, race_id: raceId });
        state.wishlist.add(raceId);
        toast('Saved to wishlist.');
        renderRaces();
        return true;
      }
    } catch (err) {
      toast(err.message || 'Could not update wishlist (run migration 002 first).', true);
      return state.wishlist.has(raceId);
    }
  }

  async function refreshAll() {
    await Promise.all([fetchRacesAndSeasons(), refreshActiveBookingsAndWishlist()]);
    renderAuthSlot();
    renderRaces();
    window.SA_HOME_FEATURES?.refresh(true);
  }

  // ─── Top Bar Auth Slot & Hero CTA ─────────────────────────────────
  function syncHeroAuthButton() {
    const heroBtn = $('hero-cta-auth');
    if (!heroBtn) return;
    heroBtn.textContent = !state.user
      ? 'Sign In / Register'
      : (state.activeBookings > 0 ? `My Dashboard (${state.activeBookings})` : 'My Dashboard');
  }

  function renderAuthSlot() {
    const slot = $('auth-slot');
    syncHeroAuthButton();
    if (!slot) return;

    if (!state.user) {
      slot.innerHTML = `<button type="button" id="btn-open-auth" class="hud-signin-btn">Sign In</button>`;
      $('btn-open-auth').addEventListener('click', () => openAuthModal('login'));
      return;
    }

    const first = esc(state.user.name.split(' ')[0]);
    const av = esc(U().initials(state.user.name));
    const isStaff = CFG().staffRoles.includes(state.role);
    const badge = state.activeBookings > 0 ? `<span class="user-count-badge">${state.activeBookings}</span>` : '';

    slot.innerHTML = `
      <button type="button" id="user-pill-btn" class="user-pill-btn" aria-haspopup="menu" aria-expanded="false">
        <span class="user-avatar">${av}</span>
        <span class="user-pill-name">${first}</span>
        ${badge}
      </button>
      <div id="user-dropdown" class="user-dropdown" role="menu" hidden>
        <div class="user-dropdown-head">
          <span class="user-dropdown-name">${esc(state.user.name)}</span>
          <span class="user-dropdown-email">${esc(state.user.email)}</span>
          ${isStaff ? `<span class="mini-tag" style="margin-top:.35rem;color:#00d2be;">${esc(state.role)}</span>` : ''}
        </div>
        <button type="button" class="dropdown-item" id="dd-dashboard"><span>Customer Dashboard</span><span style="color:#00d2be;font-family:var(--font-mono);font-size:.72rem;">${state.activeBookings}</span></button>
        <button type="button" class="dropdown-item" id="dd-bookings"><span>My Bookings &amp; Tickets</span></button>
        <button type="button" class="dropdown-item" id="dd-profile"><span>Profile &amp; Security</span></button>
        ${isStaff ? `<button type="button" class="dropdown-item" id="dd-admin"><span style="color:#56fae5;font-weight:600;">Admin Portal</span></button>` : ''}
        <button type="button" class="dropdown-item is-danger" id="dd-logout"><span>Sign Out</span></button>
      </div>
    `;

    $('user-pill-btn').addEventListener('click', () => {
      const dd = $('user-dropdown');
      const next = !dd.hidden;
      dd.hidden = next;
      $('user-pill-btn').setAttribute('aria-expanded', String(!next));
    });
    $('dd-dashboard').addEventListener('click', () => { $('user-dropdown').hidden = true; openCustomerDashboard('overview'); });
    $('dd-bookings').addEventListener('click', () => { $('user-dropdown').hidden = true; openCustomerDashboard('bookings'); });
    $('dd-profile').addEventListener('click', () => { $('user-dropdown').hidden = true; openCustomerDashboard('profile'); });
    $('dd-admin')?.addEventListener('click', () => { $('user-dropdown').hidden = true; openAdmin(); });
    $('dd-logout').addEventListener('click', handleLogout);
  }

  function sharedContext() {
    return {
      sb,
      user: state.user,
      role: state.role,
      races: state.races,
      openModal,
      closeModal,
      openAuthModal,
      openBookingWizard,
      toggleWishlist,
      refreshAll,
      toast,
      openBookingSummaryById: async (id) => {
        const { data } = await sb.from('bookings').select('*').eq('id', id).maybeSingle();
        if (data) { closeModal('modal-dashboard'); openReservationModal(normalizeBooking(data)); }
      },
      openTicketPassById: async (ticketId) => {
        try {
          const { data, error } = await sb.rpc('get_my_ticket_pass', { p_ticket_id: ticketId });
          if (error) throw error;
          if (!data || !data.valid) {
            return toast(`Ticket ${data?.ticketCode || ''} is not valid for entry (${data?.status || data?.bookingStatus || 'UNPAID'}).`, true);
          }
          closeModal('modal-dashboard');
          openTicketPassModal(data);
        } catch (err) {
          toast(err.message || 'Unable to load ticket pass (run migration 003 first).', true);
        }
      },
      initiatePaymentForBooking: async (id) => {
        const { data } = await sb.from('bookings').select('*').eq('id', id).maybeSingle();
        if (data) await startRazorpayCheckout(normalizeBooking(data));
      },
      updateUserLocal: (updates) => {
        state.user = { ...state.user, name: updates.name, phone: updates.phone, country: updates.country, favoriteDriver: updates.favorite_driver };
        renderAuthSlot();
      }
    };
  }

  function openCustomerDashboard(tab = 'overview') {
    window.SA_DASHBOARD?.open(tab, sharedContext());
  }

  function openAdmin() {
    window.SA_ADMIN?.open(sharedContext());
  }

  async function handleLogout() {
    if (sb) { try { await sb.auth.signOut(); } catch {} }
    state.user = null;
    state.role = 'customer';
    state.activeBookings = 0;
    state.wishlist = new Set();
    closeModal('modal-dashboard');
    closeModal('modal-admin');
    closeModal('modal-ticket');
    renderAuthSlot();
    renderRaces();
    toast('Signed out.');
  }

  // ─── Auth Modal ───────────────────────────────────────────────────
  function openAuthModal(tab = 'login', returnToCheckout = false) {
    state.authTab = tab;
    state.authReturnToCheckout = returnToCheckout;
    renderAuthModal();
    openModal('modal-auth');
  }

  function renderAuthModal(errorMsg = '', infoMsg = '') {
    const body = $('auth-modal-body');
    const titleEl = $('auth-modal-title');
    const isLogin = state.authTab === 'login';
    const isReg = state.authTab === 'register';
    const isForgot = state.authTab === 'forgot';
    const isRecovery = state.authTab === 'recovery';

    titleEl.textContent = isLogin ? 'Sign In to Book Tickets'
      : isReg ? 'Create Silver Arrow Account'
      : isForgot ? 'Reset Your Password'
      : 'Set a New Password';

    const tabsHtml = (isLogin || isReg) ? `
      <div class="seg-tabs">
        <button type="button" class="seg-tab ${isLogin ? 'is-active' : ''}" data-auth-tab="login">Sign In</button>
        <button type="button" class="seg-tab ${isReg ? 'is-active' : ''}" data-auth-tab="register">Create Account</button>
      </div>` : '';

    let formHtml = '';
    if (isLogin) {
      formHtml = `
        <form id="form-login" class="form-grid">
          <div><label class="field-label" for="login-email">Email Address</label><input type="email" id="login-email" class="bo-input" required autocomplete="email" /></div>
          <div>
            <div style="display:flex;justify-content:space-between;margin-bottom:.38rem;">
              <label class="field-label" for="login-pw" style="margin:0;">Password</label>
              <button type="button" class="link-btn" id="btn-go-forgot">Forgot password?</button>
            </div>
            <input type="password" id="login-pw" class="bo-input" required autocomplete="current-password" />
          </div>
          <button type="submit" class="book-btn btn-full">Sign In</button>
        </form>
        <div class="demo-hint"><span>Protected by <strong>Supabase Auth</strong> · New here?</span><button type="button" class="link-btn" data-auth-tab="register">Create account</button></div>
      `;
    } else if (isReg) {
      formHtml = `
        <form id="form-register" class="form-grid">
          <div><label class="field-label" for="reg-name">Full Name</label><input type="text" id="reg-name" class="bo-input" required autocomplete="name" /></div>
          <div class="form-row-2">
            <div><label class="field-label" for="reg-email">Email Address</label><input type="email" id="reg-email" class="bo-input" required autocomplete="email" /></div>
            <div><label class="field-label" for="reg-phone">Phone (Optional)</label><input type="tel" id="reg-phone" class="bo-input" autocomplete="tel" /></div>
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="reg-pw">Password (8+ chars)</label>
              <input type="password" id="reg-pw" class="bo-input" required minlength="8" autocomplete="new-password" />
              <div class="pw-meter"><div id="reg-pw-fill" class="pw-meter-fill"></div></div>
            </div>
            <div><label class="field-label" for="reg-pw2">Confirm Password</label><input type="password" id="reg-pw2" class="bo-input" required minlength="8" autocomplete="new-password" /></div>
          </div>
          <button type="submit" class="book-btn btn-full">Create Account</button>
        </form>
      `;
    } else if (isForgot) {
      formHtml = `
        <form id="form-forgot" class="form-grid">
          <p style="font-size:.86rem;color:#b4c0c6;">Enter your email and Supabase Auth will send a password recovery link.</p>
          <input type="email" id="forgot-email" class="bo-input" required placeholder="you@example.com" />
          <button type="submit" class="book-btn btn-full">Send Recovery Link</button>
          <button type="button" class="btn-secondary-dark btn-full" data-auth-tab="login">Back to Sign In</button>
        </form>
      `;
    } else {
      formHtml = `
        <form id="form-recovery" class="form-grid">
          <input type="password" id="rec-pw" class="bo-input" required minlength="8" placeholder="New password (8+ chars)" autocomplete="new-password" />
          <button type="submit" class="book-btn btn-full">Update Password</button>
        </form>
      `;
    }

    body.innerHTML = tabsHtml + (errorMsg ? `<div class="form-error">${esc(errorMsg)}</div>` : '') + (infoMsg ? `<div class="form-info">${esc(infoMsg)}</div>` : '') + formHtml;

    body.querySelectorAll('[data-auth-tab]').forEach((b) => b.addEventListener('click', () => { state.authTab = b.dataset.authTab; renderAuthModal(); }));
    if (isLogin) {
      $('btn-go-forgot')?.addEventListener('click', () => { state.authTab = 'forgot'; renderAuthModal(); });
      $('form-login').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { data, error } = await sb.auth.signInWithPassword({ email: $('login-email').value.trim(), password: $('login-pw').value });
          if (error) throw error;
          const loaded = await loadProfileAndRole(data.user);
          state.user = loaded.user; state.role = loaded.role;
          await refreshActiveBookingsAndWishlist();
          renderAuthSlot(); renderRaces(); closeModal('modal-auth');
          toast(`Welcome back, ${state.user.name.split(' ')[0]}!`);
          if (state.authReturnToCheckout && state.wizard) {
            state.authReturnToCheckout = false;
            state.wizard.holderName = state.wizard.holderName || state.user.name;
            state.wizard.holderEmail = state.wizard.holderEmail || state.user.email;
            state.wizard.step = 3;
            renderBookingWizard();
          }
        } catch (err) { renderAuthModal(err.message || 'Sign in failed.'); }
      });
    } else if (isReg) {
      $('reg-pw').addEventListener('input', (e) => {
        const s = U().scorePassword(e.target.value);
        $('reg-pw-fill').style.width = s.pct + '%';
        $('reg-pw-fill').style.background = s.color;
      });
      $('form-register').addEventListener('submit', async (e) => {
        e.preventDefault();
        if ($('reg-pw').value !== $('reg-pw2').value) return renderAuthModal('Passwords do not match.');
        try {
          const { data, error } = await sb.auth.signUp({
            email: $('reg-email').value.trim(),
            password: $('reg-pw').value,
            options: {
              emailRedirectTo: window.location.origin,
              data: { name: $('reg-name').value.trim(), phone: $('reg-phone').value.trim() }
            }
          });
          if (error) throw error;
          if (!data.session) {
            state.authTab = 'login';
            return renderAuthModal('', 'Account created! Please check your email inbox to confirm your address before signing in.');
          }
          const loaded = await loadProfileAndRole(data.user);
          state.user = loaded.user; state.role = loaded.role;
          await refreshActiveBookingsAndWishlist();
          renderAuthSlot(); renderRaces(); closeModal('modal-auth');
          toast(`Account created! Welcome, ${state.user.name.split(' ')[0]}.`);
        } catch (err) { renderAuthModal(err.message || 'Registration failed.'); }
      });
    } else if (isForgot) {
      $('form-forgot').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { error } = await sb.auth.resetPasswordForEmail($('forgot-email').value.trim(), { redirectTo: window.location.origin });
          if (error) throw error;
          renderAuthModal('', 'Recovery link sent! Check your inbox.');
        } catch (err) { renderAuthModal(err.message || 'Failed to send recovery email.'); }
      });
    } else {
      $('form-recovery').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { error } = await sb.auth.updateUser({ password: $('rec-pw').value });
          if (error) throw error;
          closeModal('modal-auth'); toast('Password updated.');
        } catch (err) { renderAuthModal(err.message || 'Password update failed.'); }
      });
    }
  }

  // ─── Hero Telemetry Strip & Featured Spotlight Banner ─────────────
  let featuredClockTimer = null;
  function updateHeroStatsAndSpotlight() {
    const roundsEl = $('hs-rounds');
    const seatsEl = $('hs-seats');
    const fromEl = $('hs-from');
    const banner = $('featured-race-banner');

    if (roundsEl) roundsEl.textContent = state.races.length ? String(state.races.length) : '0';
    const totalSeats = state.races.reduce((sum, r) => sum + (Number(r.totalAvailable) || 0), 0);
    if (seatsEl) seatsEl.textContent = totalSeats.toLocaleString('en-US');
    const minPrice = state.races.reduce((m, r) => (r.fromPrice > 0 && r.fromPrice < m ? r.fromPrice : m), Infinity);
    if (fromEl) fromEl.textContent = Number.isFinite(minPrice) ? money(minPrice) : '—';

    if (!banner || state.races.length === 0) {
      if (banner) banner.hidden = true;
      return;
    }

    const now = Date.now();
    const upcoming = state.races
      .filter((r) => {
        const ts = new Date(r.eventStart || (r.isoDate ? `${r.isoDate}T14:00:00Z` : '')).getTime();
        return Number.isFinite(ts) && ts > now;
      })
      .sort((a, b) => new Date(a.eventStart || a.isoDate).getTime() - new Date(b.eventStart || b.isoDate).getTime());

    const featured = upcoming[0] || state.races[state.races.length - 1];
    const startTs = new Date(featured.eventStart || (featured.isoDate ? `${featured.isoDate}T14:00:00Z` : '')).getTime();
    const isUpcoming = Number.isFinite(startTs) && startTs > now;

    if (featuredClockTimer) { clearInterval(featuredClockTimer); featuredClockTimer = null; }

    const clockHtml = isUpcoming
      ? `<div class="featured-clock" id="ft-clock">
           <div class="clock-unit"><strong id="ft-d">00</strong><span>Days</span></div>
           <div class="clock-unit"><strong id="ft-h">00</strong><span>Hrs</span></div>
           <div class="clock-unit"><strong id="ft-m">00</strong><span>Min</span></div>
           <div class="clock-unit"><strong id="ft-s">00</strong><span>Sec</span></div>
         </div>`
      : `<div class="featured-clock"><div class="clock-unit" style="min-width:140px;"><strong>${esc(featured.seasonYear)}</strong><span>Season Finale · Ended</span></div></div>`;

    banner.hidden = false;
    banner.innerHTML = `
      <div>
        <div class="featured-eyebrow">
          <span class="pulse-dot"></span>
          <span>${isUpcoming ? 'NEXT GRAND PRIX SPOTLIGHT' : 'FEATURED GRAND PRIX'} · ROUND ${String(featured.round).padStart(2, '0')}</span>
        </div>
        <h3 class="featured-title">${esc(featured.name)}</h3>
        <p class="featured-sub">${esc(featured.city)}, ${esc(featured.country)} · ${esc(featured.circuit)} · ${esc(featured.dateLabel)} ${featured.seasonYear} (${esc(featured.timezone)})</p>
      </div>
      ${clockHtml}
      <div class="featured-actions">
        <button type="button" class="btn-secondary-dark" id="ft-detail-btn">Travel &amp; Details</button>
        <button type="button" class="book-btn" id="ft-book-btn" ${featured.totalAvailable === 0 ? 'disabled' : ''}>${featured.totalAvailable === 0 ? 'Sold Out' : `Book From ${money(featured.fromPrice)} →`}</button>
      </div>
    `;

    $('ft-detail-btn')?.addEventListener('click', () => {
      window.SA_RACE_DETAIL?.open(featured, {
        sb, user: state.user, isWishlisted: state.wishlist.has(featured.id),
        onToggleWishlist: toggleWishlist, onBookRace: openBookingWizard, openModal, closeModal
      });
    });
    $('ft-book-btn')?.addEventListener('click', () => openBookingWizard(featured.id));

    if (isUpcoming) {
      const tickClock = () => {
        const dEl = $('ft-d');
        if (!dEl) { clearInterval(featuredClockTimer); return; }
        const diff = Math.max(0, startTs - Date.now());
        dEl.textContent = String(Math.floor(diff / 86400000)).padStart(2, '0');
        $('ft-h').textContent = String(Math.floor((diff % 86400000) / 3600000)).padStart(2, '0');
        $('ft-m').textContent = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
        $('ft-s').textContent = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
      };
      tickClock();
      featuredClockTimer = setInterval(tickClock, 1000);
    }
  }

  // ─── Race Calendar / Discovery ────────────────────────────────────
  function renderRaces() {
    const grid = $('race-grid');
    if (!grid) return;

    updateHeroStatsAndSpotlight();

    if (state.schemaMissing) {
      $('race-count-label').textContent = 'Setup Required';
      grid.innerHTML = `<div style="grid-column:1/-1;" class="sample-banner"><strong>SUPABASE SETUP NEEDED:</strong> Run <code>supabase/schema.sql</code> and <code>supabase/migrations/002_production_upgrade.sql</code> in Supabase SQL Editor, then refresh.</div>`;
      return;
    }

    const q = state.searchQuery.trim().toLowerCase();
    let list = state.races.filter((r) => {
      const regOk = state.filterRegion === 'all' || r.region === state.filterRegion;
      const seaOk = state.filterSeason === 'all' || String(r.seasonYear) === String(state.filterSeason);
      const cntOk = state.filterCountry === 'all' || r.country === state.filterCountry;
      const tierOk = state.filterTier === 'all' || r.tiers.some((t) => t.id === state.filterTier && t.remaining > 0);
      const budgetOk = !state.filterBudget || r.fromPrice <= state.filterBudget;
      const monthOk = !state.filterMonth || String(r.isoDate || '').startsWith(state.filterMonth);
      const avOk = state.filterAvail === 'all'
        || (state.filterAvail === 'available' && r.totalAvailable > 0)
        || (state.filterAvail === 'limited' && r.totalAvailable > 0 && r.totalAvailable <= 65);
      const qOk = !q || r.name.toLowerCase().includes(q) || r.city.toLowerCase().includes(q) || r.country.toLowerCase().includes(q) || r.circuit.toLowerCase().includes(q);
      return regOk && seaOk && cntOk && tierOk && budgetOk && monthOk && avOk && qOk;
    });

    if (state.sortBy === 'price-asc') list.sort((a, b) => a.fromPrice - b.fromPrice);
    else if (state.sortBy === 'price-desc') list.sort((a, b) => b.fromPrice - a.fromPrice);
    else if (state.sortBy === 'seats-desc') list.sort((a, b) => b.totalAvailable - a.totalAvailable);
    else list.sort((a, b) => a.round - b.round);

    $('race-count-label').textContent = `${list.length} ${list.length === 1 ? 'Round' : 'Rounds'}`;

    const hasSample = list.some((r) => r.dataSource === 'sample_seed');
    const notice = $('calendar-data-notice');
    if (notice && hasSample) {
      notice.innerHTML = `<span><strong>NOTE:</strong> Current race entries are clearly marked sample data until verified official calendar feeds are imported. Payment mode: <strong>${esc(state.paymentMode.toUpperCase())}</strong>.</span>`;
    }

    if (list.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;" class="empty-box">No Grand Prix weekends match your current filters.</div>`;
      return;
    }

    grid.innerHTML = list.map((r) => {
      const maxCap = r.tiers.reduce((s, t) => s + t.capacity, 0);
      const pctLeft = Math.round((r.totalAvailable / Math.max(1, maxCap)) * 100);
      const soldOut = r.totalAvailable === 0;
      const saved = state.wishlist.has(r.id);
      const hf = window.SA_HOME_FEATURES;
      const pop = hf?.getPopularity?.(r.id);
      const confirmed = Number(pop?.confirmed_bookings || 0);
      const holds = Number(pop?.active_holds || 0);
      const popLabel = confirmed > 0 ? `${confirmed} booked` : (holds > 0 ? `${holds} held` : 'New');
      const compared = hf?.isCompared?.(r.id);
      const displayPrice = hf ? hf.fmtMoney(r.fromPrice) : money(r.fromPrice);
      const displayTz = hf ? hf.resolveTz(r) : r.timezone;
      const cd = U().computeCountdown(r.eventStart || (r.isoDate ? `${r.isoDate}T14:00:00Z` : null), r.eventEnd);
      return `
        <article class="race-card-live">
          <div>
            <div class="race-card-top">
              <div>
                <span class="race-round">${r.seasonYear} · RND ${String(r.round).padStart(2, '0')} // ${esc(r.dateLabel)}</span>
                <h3 class="race-name">${esc(r.name)}</h3>
              </div>
              <div style="display:flex;align-items:center;gap:.4rem;">
                <button type="button" class="wl-btn ${saved ? 'is-saved' : ''}" data-wl-toggle="${esc(r.id)}" title="${saved ? 'Remove from wishlist' : 'Save to wishlist'}" aria-label="Wishlist">${saved ? '♥' : '♡'}</button>
                <span class="status-pill ${U().statusBadgeClass(r.status)}">${esc(r.status)}</span>
              </div>
            </div>
            <p class="race-circuit" style="margin-top:.7rem;">${esc(r.city)}, ${esc(r.country)} · ${esc(r.circuit)}</p>
            <div class="race-chips">
              <span class="race-chip">${esc(r.region.replace('-', ' '))}</span>
              <span class="race-chip">${esc(displayTz)}</span>
              <span class="race-chip">${esc(r.length)}</span>
              <span class="pop-badge ${confirmed > 0 || holds > 0 ? '' : 'is-neutral'}">${esc(popLabel)}</span>
            </div>
            <div class="race-avail-bar"><div class="race-avail-fill ${pctLeft < 28 ? 'is-low' : ''}" style="width:${pctLeft}%"></div></div>
            <div class="race-meta-row">
              <span>${r.laps} LAPS · ${esc(cd.state === 'upcoming' ? `${cd.days}d away` : cd.label)}</span>
              <span>${r.totalAvailable} left</span>
            </div>
          </div>
          <div class="race-card-foot">
            <div>
              <span class="race-price-label">From (3-Day)</span>
              <span class="race-price-val">${displayPrice}</span>
            </div>
            <div style="display:flex;gap:.35rem;align-items:center;flex-wrap:wrap;justify-content:flex-end;">
              <button type="button" class="compare-chk-btn ${compared ? 'is-selected' : ''}" data-compare-race="${esc(r.id)}" aria-pressed="${Boolean(compared)}">${compared ? '✓ Compared' : '+ Compare'}</button>
              <button type="button" class="btn-secondary-dark" style="padding:.52rem .68rem;" data-detail-race="${esc(r.id)}">Details</button>
              <button type="button" class="book-btn" style="padding:.52rem .8rem;" data-book-race="${esc(r.id)}" ${soldOut ? 'disabled' : ''}>${soldOut ? 'Sold Out' : 'Book →'}</button>
            </div>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-book-race]').forEach((b) => b.addEventListener('click', () => {
      window.SA_HOME_FEATURES?.recordRecent(b.dataset.bookRace);
      openBookingWizard(b.dataset.bookRace);
    }));
    grid.querySelectorAll('[data-detail-race]').forEach((b) => b.addEventListener('click', () => {
      window.SA_HOME_FEATURES?.recordRecent(b.dataset.detailRace);
      const race = state.races.find((x) => x.id === b.dataset.detailRace);
      if (race) window.SA_RACE_DETAIL?.open(race, {
        sb, user: state.user, isWishlisted: state.wishlist.has(race.id),
        onToggleWishlist: toggleWishlist, onBookRace: openBookingWizard, openModal, closeModal
      });
    }));
    grid.querySelectorAll('[data-wl-toggle]').forEach((b) => b.addEventListener('click', () => toggleWishlist(b.dataset.wlToggle)));
    grid.querySelectorAll('[data-compare-race]').forEach((b) => b.addEventListener('click', () => {
      window.SA_HOME_FEATURES?.toggleCompare(b.dataset.compareRace);
      renderRaces();
    }));
  }

  function bindCalendarControls() {
    document.querySelectorAll('.race-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filterRegion = btn.dataset.filter;
        document.querySelectorAll('.race-filter').forEach((b) => {
          b.className = b.dataset.filter === state.filterRegion
            ? 'race-filter px-gutter-md py-gutter-sm bg-primary text-on-primary border border-primary rounded-sm font-label text-label-sm uppercase transition-colors duration-state-change'
            : 'race-filter px-gutter-md py-gutter-sm bg-surface-container text-on-surface-variant border border-outline-variant rounded-sm font-label text-label-sm uppercase hover:border-primary hover:text-primary transition-colors duration-state-change';
        });
        renderRaces();
      });
    });
    $('race-search')?.addEventListener('input', (e) => { state.searchQuery = e.target.value; renderRaces(); });
    $('race-season')?.addEventListener('change', (e) => { state.filterSeason = e.target.value; renderRaces(); });
    $('race-avail')?.addEventListener('change', (e) => { state.filterAvail = e.target.value; renderRaces(); });
    $('race-sort')?.addEventListener('change', (e) => { state.sortBy = e.target.value; renderRaces(); });
    $('race-country')?.addEventListener('change', (e) => { state.filterCountry = e.target.value; renderRaces(); });
    $('race-tier-filter')?.addEventListener('change', (e) => { state.filterTier = e.target.value; renderRaces(); });
    $('race-budget')?.addEventListener('input', (e) => { state.filterBudget = Number(e.target.value) || 0; renderRaces(); });
    $('race-month')?.addEventListener('change', (e) => { state.filterMonth = e.target.value; renderRaces(); });
    $('race-reset-filters')?.addEventListener('click', () => {
      state.filterRegion = 'all'; state.filterSeason = 'all'; state.filterAvail = 'all';
      state.filterCountry = 'all'; state.filterTier = 'all'; state.filterBudget = 0; state.filterMonth = ''; state.searchQuery = ''; state.sortBy = 'round';
      ['race-search', 'race-budget', 'race-month'].forEach((id) => { const el = $(id); if (el) el.value = ''; });
      ['race-season', 'race-avail', 'race-country', 'race-tier-filter'].forEach((id) => { const el = $(id); if (el) el.value = 'all'; });
      if ($('race-sort')) $('race-sort').value = 'round';
      document.querySelectorAll('.race-filter').forEach((b) => {
        b.className = b.dataset.filter === 'all'
          ? 'race-filter px-gutter-md py-gutter-sm bg-primary text-on-primary border border-primary rounded-sm font-label text-label-sm uppercase transition-colors duration-state-change'
          : 'race-filter px-gutter-md py-gutter-sm bg-surface-container text-on-surface-variant border border-outline-variant rounded-sm font-label text-label-sm uppercase hover:border-primary hover:text-primary transition-colors duration-state-change';
      });
      renderRaces();
    });
  }

  // ─── Booking Wizard (Creates AWAITING_PAYMENT + 10-min hold!) ─────
  async function openBookingWizard(raceId) {
    const race = state.races.find((r) => r.id === raceId);
    if (!race) return;
    const firstTier = race.tiers.find((t) => t.reserved && t.remaining > 0) || race.tiers.find((t) => t.remaining > 0) || race.tiers[0];
    state.wizard = {
      step: 1, raceId: race.id, tierId: firstTier.id, passId: '3day', quantity: 2,
      seats: [], seatMap: null, loadingSeats: false, addOns: [],
      promoCode: '', promoInfo: null, promoError: '',
      holderName: state.user?.name || '', holderEmail: state.user?.email || '', holderPhone: state.user?.phone || '',
      idempotencyKey: U().newIdempotencyKey(),
      submitting: false, error: ''
    };
    $('booking-modal-eyebrow').textContent = `${race.seasonYear} SEASON · RND ${String(race.round).padStart(2, '0')} // ${race.dateLabel}`;
    $('booking-modal-title').textContent = race.name;
    openModal('modal-booking');
    await loadSeatsForWizard();
  }

  async function loadSeatsForWizard() {
    const w = state.wizard;
    if (!w) return;
    w.loadingSeats = true; renderBookingWizard();
    try {
      const data = await fetchSeatMap(w.raceId, w.tierId);
      w.seatMap = data;
      if (data.remaining > 0 && w.quantity > data.remaining) w.quantity = data.remaining;
      w.seats = data.reserved ? w.seats.filter((s) => !new Set(data.seats.filter((x) => x.booked || x.held).map((x) => x.id)).has(s)).slice(0, w.quantity) : [];
    } catch (err) { w.error = err.message; }
    finally { w.loadingSeats = false; renderBookingWizard(); }
  }

  function computeTotals(w) {
    const race = state.races.find((r) => r.id === w.raceId);
    const tier = race.tiers.find((t) => t.id === w.tierId);
    const pass = state.passes.find((p) => p.id === w.passId) || state.passes[0];
    const unitPrice = Math.round(tier.price * pass.factor);
    const ticketSubtotal = unitPrice * w.quantity;
    const addOnTotal = w.addOns.reduce((sum, id) => {
      const a = state.addOns.find((x) => x.id === id);
      return sum + (a ? a.price * w.quantity : 0);
    }, 0);
    const subtotal = ticketSubtotal + addOnTotal;
    const discount = (w.promoInfo && ticketSubtotal >= w.promoInfo.minSubtotal)
      ? (w.promoInfo.type === 'percent' ? Math.round(ticketSubtotal * (w.promoInfo.value / 100)) : Math.min(ticketSubtotal, w.promoInfo.value))
      : 0;
    const fee = Math.round(Math.max(0, subtotal - discount) * 0.05);
    return { race, tier, pass, unitPrice, ticketSubtotal, addOnTotal, subtotal, discount, fee, total: Math.max(0, subtotal - discount) + fee };
  }

  function renderBookingWizard() {
    const w = state.wizard;
    const body = $('booking-modal-body');
    if (!w || !body) return;
    const t = computeTotals(w);

    const stepHead = `
      <div class="wizard-steps">
        <div class="w-step ${w.step === 1 ? 'is-active' : 'is-done'}"><span class="w-step-num">${w.step > 1 ? '✓' : '1'}</span>Tickets &amp; Seats</div>
        <div class="w-divider"></div>
        <div class="w-step ${w.step === 2 ? 'is-active' : (w.step > 2 ? 'is-done' : '')}"><span class="w-step-num">${w.step > 2 ? '✓' : '2'}</span>Details &amp; Promo</div>
        <div class="w-divider"></div>
        <div class="w-step ${w.step === 3 ? 'is-active' : ''}"><span class="w-step-num">3</span>Reserve &amp; Pay</div>
      </div>`;

    const summary = `
      <aside class="order-summary">
        <div class="summary-title">Estimated Summary (Server Verified)</div>
        <div class="summary-race">${esc(t.race.name)}</div>
        <div class="summary-sub">${esc(t.race.circuit)} · ${esc(t.race.dateLabel)} ${t.race.seasonYear}</div>
        <div class="sum-line"><span>${esc(t.tier.name)}</span><span>${money(t.unitPrice)} × ${w.quantity}</span></div>
        <div class="sum-line" style="font-size:.76rem;color:#8f9ea6;"><span>${esc(t.pass.label)}</span><span>${esc(t.tier.reserved ? (w.seats.join(', ') || `Pick ${w.quantity}`) : 'GA Zone')}</span></div>
        ${w.addOns.map((id) => { const a = state.addOns.find((x) => x.id === id); return a ? `<div class="sum-line"><span>${esc(a.label)} (×${w.quantity})</span><span>${money(a.price * w.quantity)}</span></div>` : ''; }).join('')}
        ${t.discount > 0 ? `<div class="sum-line is-discount"><span>Promo (${esc(w.promoInfo.code)})</span><span>−${money(t.discount)}</span></div>` : ''}
        <div class="sum-line"><span>Service Fee (5%)</span><span>${money(t.fee)}</span></div>
        <div class="sum-total"><span>Total USD</span><strong>${money(t.total)}</strong></div>
        <p style="font-size:.68rem;color:#84939b;margin-top:.65rem;">Final total is recalculated on the server before payment order creation. Seats are held for 10 minutes.</p>
      </aside>`;

    let mainHtml = '';
    if (w.step === 1) {
      const seatsReady = !t.tier.reserved || w.seats.length === w.quantity;
      const seatBox = t.tier.reserved
        ? (w.loadingSeats ? `<div class="seatmap-box" style="text-align:center;color:#98a6af;">Loading seats…</div>` : (w.seatMap ? `
            <div class="seatmap-box">
              <div style="display:flex;justify-content:space-between;margin-bottom:.6rem;">
                <span class="field-label" style="margin:0;">Illustrative Seat Map — Pick ${w.quantity}</span>
                <span style="font-family:var(--font-mono);font-size:.7rem;color:#00d2be;">${w.seats.length} / ${w.quantity}</span>
              </div>
              <div class="track-banner">▼ ILLUSTRATIVE TRACK SIGHTLINE ▼</div>
              <div class="seat-rows">${['A','B','C','D'].map((row) => `
                <div class="seat-row"><span class="seat-row-lbl">${row}</span>
                  ${w.seatMap.seats.filter((s) => s.row === row).map((s) => `<button type="button" class="seat-btn ${w.seats.includes(s.id) ? 'is-selected' : (s.held ? 'is-held' : '')}" data-seat="${esc(s.id)}" ${(s.booked || s.held) ? 'disabled' : ''} title="${s.booked ? 'Sold' : (s.held ? 'Temporarily held by another customer' : 'Available')}">${String(s.number).padStart(2,'0')}</button>`).join('')}
                </div>`).join('')}
              </div>
              <div class="seat-legend"><span><i class="lg-avail"></i>Available</span><span><i class="lg-sel"></i>Selected</span><span><i class="lg-held"></i>Held</span><span><i class="lg-taken"></i>Sold</span></div>
            </div>` : ''))
        : `<div class="form-info" style="margin:0;">General Admission grants roaming open-zone access with no fixed seat number.</div>`;

      mainHtml = `
        <div class="field-label">1. Pass Duration</div>
        <div class="pass-row">${state.passes.map((p) => `<button type="button" class="pass-btn ${p.id === w.passId ? 'is-selected' : ''}" data-pick-pass="${esc(p.id)}"><strong>${esc(p.label)}</strong><span>${esc(p.days)}</span></button>`).join('')}</div>
        <div class="field-label">2. Ticket Category</div>
        <div class="tier-grid">${t.race.tiers.map((tier) => `<button type="button" class="tier-card ${tier.id === w.tierId ? 'is-selected' : ''}" data-pick-tier="${esc(tier.id)}" ${tier.remaining === 0 ? 'disabled' : ''}><div class="tier-head"><span class="tier-name">${esc(tier.name)}</span><span class="tier-price">${money(Math.round(tier.price * t.pass.factor))}</span></div><span class="tier-left">${tier.remaining === 0 ? 'Sold out' : `${tier.remaining} left`}</span><ul class="tier-perks">${tier.perks.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></button>`).join('')}</div>
        <div class="qty-bar"><div><strong style="font-family:'Space Grotesk',sans-serif;">Quantity</strong><div style="font-size:.74rem;color:#8f9ea6;">Max 8 tickets per booking</div></div><div class="qty-controls"><button type="button" class="qty-btn" id="qty-minus">−</button><span class="qty-val">${w.quantity}</span><button type="button" class="qty-btn" id="qty-plus">+</button></div></div>
        ${seatBox}
        <div class="wizard-actions"><button type="button" class="btn-secondary-dark" data-close-modal="modal-booking">Cancel</button><button type="button" class="book-btn" id="w-next-2" ${seatsReady ? '' : 'disabled'}>${seatsReady ? 'Continue →' : `Select ${w.quantity - w.seats.length} More`}</button></div>
      `;
    } else if (w.step === 2) {
      mainHtml = `
        <div class="form-grid">
          <div><label class="field-label" for="w-holder-name">Ticket Holder Name</label><input type="text" id="w-holder-name" class="bo-input" value="${esc(w.holderName)}" /></div>
          <div class="form-row-2">
            <div><label class="field-label" for="w-holder-email">Email</label><input type="email" id="w-holder-email" class="bo-input" value="${esc(w.holderEmail)}" /></div>
            <div><label class="field-label" for="w-holder-phone">Phone</label><input type="tel" id="w-holder-phone" class="bo-input" value="${esc(w.holderPhone)}" /></div>
          </div>
          <div class="field-label" style="margin:.4rem 0 0;">Optional Add-Ons</div>
          <div class="form-grid" style="gap:.55rem;">${state.addOns.map((a) => `<label class="addon-row"><div class="addon-left"><input type="checkbox" data-addon="${esc(a.id)}" ${w.addOns.includes(a.id) ? 'checked' : ''}/><div><div style="font-weight:600;color:#fff;">${esc(a.label)}</div><div style="font-size:.74rem;color:#8f9ea6;">Per ticket (×${w.quantity})</div></div></div><span style="font-family:var(--font-mono);color:#00d2be;font-weight:700;">+${money(a.price)}</span></label>`).join('')}</div>
          <div>
            <label class="field-label" for="w-promo">Authorised Promo Code</label>
            <div class="promo-inline"><input type="text" id="w-promo" class="bo-input" value="${esc(w.promoCode)}" placeholder="Enter active promo code" style="text-transform:uppercase;" /><button type="button" class="btn-secondary-dark" id="btn-apply-promo">Apply</button></div>
            ${w.promoError ? `<div style="color:#ff8e86;font-size:.76rem;margin-top:.3rem;">${esc(w.promoError)}</div>` : ''}
            ${w.promoInfo ? `<div style="color:#56fae5;font-size:.76rem;margin-top:.3rem;">✓ Applied ${esc(w.promoInfo.code)}</div>` : ''}
          </div>
        </div>
        <div class="wizard-actions"><button type="button" class="btn-secondary-dark" id="w-back-1">← Back</button><button type="button" class="book-btn" id="w-next-3">Review &amp; Reserve →</button></div>
      `;
    } else {
      if (!state.user) {
        mainHtml = `<div style="padding:1.5rem;border:1px dashed #00d2be;border-radius:10px;text-align:center;"><h3 style="font-family:'Space Grotesk',sans-serif;font-size:1.25rem;margin-bottom:.5rem;">Sign in to hold seats &amp; continue</h3><p style="font-size:.84rem;color:#b4c0c6;margin-bottom:1.1rem;">Your selection is saved. Sign in to create an atomic 10-minute reservation.</p><div style="display:flex;gap:.65rem;justify-content:center;"><button type="button" class="book-btn" id="w-auth-login">Sign In</button><button type="button" class="btn-secondary-dark" id="w-auth-reg">Create Account</button></div></div><div class="wizard-actions"><button type="button" class="btn-secondary-dark" id="w-back-2">← Back</button></div>`;
      } else {
        const payNotice = state.paymentMode === 'unconfigured'
          ? `<div class="sample-banner"><strong>PAYMENT GATEWAY NOT CONFIGURED:</strong> Clicking below creates an <strong>AWAITING PAYMENT</strong> reservation with a 10-minute seat hold. No charge is taken and <strong>no confirmed entry ticket is issued</strong> until a verified Razorpay payment is completed.</div>`
          : `<div class="form-info"><strong>${state.paymentMode === 'sandbox' ? 'SANDBOX MODE (TEST TRANSACTION)' : 'SECURE CHECKOUT'}:</strong> Your seats will be held for 10 minutes and Razorpay Checkout will verify payment server-side before confirming your booking.</div>`;

        mainHtml = `
          ${payNotice}
          <div class="booking-meta-grid" style="margin-bottom:1rem;">
            <div><span>Holder</span><strong>${esc(w.holderName)}</strong></div>
            <div><span>Email</span><strong>${esc(w.holderEmail)}</strong></div>
            <div><span>Seats</span><strong>${esc(t.tier.reserved ? w.seats.join(', ') : 'GA Zone')}</strong></div>
            <div><span>Payment Mode</span><strong>${esc(state.paymentMode.toUpperCase())}</strong></div>
          </div>
          <div class="wizard-actions">
            <button type="button" class="btn-secondary-dark" id="w-back-2">← Back</button>
            <button type="button" class="book-btn" id="w-reserve-submit" ${w.submitting ? 'disabled' : ''}>${w.submitting ? 'Reserving…' : (state.paymentMode === 'unconfigured' ? 'Create Awaiting-Payment Reservation' : `Hold Seats & Pay ${money(t.total)}`)}</button>
          </div>
        `;
      }
    }

    body.innerHTML = `${stepHead}${w.error ? `<div class="form-error">${esc(w.error)}</div>` : ''}<div class="wizard-layout"><div>${mainHtml}</div>${summary}</div>`;

    // Bind events
    body.querySelectorAll('[data-pick-pass]').forEach((b) => b.addEventListener('click', () => { w.passId = b.dataset.pickPass; renderBookingWizard(); }));
    body.querySelectorAll('[data-pick-tier]').forEach((b) => b.addEventListener('click', async () => { w.tierId = b.dataset.pickTier; w.seats = []; await loadSeatsForWizard(); }));
    $('qty-minus')?.addEventListener('click', () => { if (w.quantity > 1) { w.quantity--; w.seats = w.seats.slice(0, w.quantity); renderBookingWizard(); } });
    $('qty-plus')?.addEventListener('click', () => { if (w.quantity < Math.min(8, t.tier.remaining)) { w.quantity++; renderBookingWizard(); } });
    body.querySelectorAll('[data-seat]').forEach((b) => b.addEventListener('click', () => {
      const sid = b.dataset.seat;
      if (w.seats.includes(sid)) w.seats = w.seats.filter((s) => s !== sid);
      else if (w.seats.length < w.quantity) w.seats.push(sid);
      renderBookingWizard();
    }));
    $('w-next-2')?.addEventListener('click', () => {
      if (state.user) { w.holderName = w.holderName || state.user.name; w.holderEmail = w.holderEmail || state.user.email; w.holderPhone = w.holderPhone || state.user.phone || ''; }
      w.step = 2; renderBookingWizard();
    });
    $('w-holder-name')?.addEventListener('input', (e) => { w.holderName = e.target.value; });
    $('w-holder-email')?.addEventListener('input', (e) => { w.holderEmail = e.target.value; });
    $('w-holder-phone')?.addEventListener('input', (e) => { w.holderPhone = e.target.value; });
    body.querySelectorAll('[data-addon]').forEach((cb) => cb.addEventListener('change', () => {
      const id = cb.dataset.addon;
      if (cb.checked && !w.addOns.includes(id)) w.addOns.push(id);
      if (!cb.checked) w.addOns = w.addOns.filter((x) => x !== id);
      renderBookingWizard();
    }));
    $('w-promo')?.addEventListener('input', (e) => { w.promoCode = e.target.value.toUpperCase(); });
    $('btn-apply-promo')?.addEventListener('click', async () => {
      const code = ($('w-promo').value || '').trim().toUpperCase();
      w.promoCode = code; w.promoError = ''; w.promoInfo = null;
      if (!code) return renderBookingWizard();
      try { w.promoInfo = await validatePromoCode(code, t.ticketSubtotal, w.raceId, w.tierId); toast(`Promo ${w.promoInfo.code} verified.`); }
      catch (err) { w.promoError = err.message; }
      renderBookingWizard();
    });
    $('w-back-1')?.addEventListener('click', () => { w.step = 1; renderBookingWizard(); });
    $('w-next-3')?.addEventListener('click', () => {
      w.error = '';
      if (state.user) {
        if (w.holderName.trim().length < 2) { w.error = 'Enter ticket holder full name.'; return renderBookingWizard(); }
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(w.holderEmail.trim())) { w.error = 'Enter a valid email address.'; return renderBookingWizard(); }
      }
      w.step = 3; renderBookingWizard();
    });
    $('w-back-2')?.addEventListener('click', () => { w.step = 2; renderBookingWizard(); });
    $('w-auth-login')?.addEventListener('click', () => openAuthModal('login', true));
    $('w-auth-reg')?.addEventListener('click', () => openAuthModal('register', true));
    $('w-reserve-submit')?.addEventListener('click', submitPendingBooking);
  }

  async function submitPendingBooking() {
    const w = state.wizard;
    if (!w || !state.user) return;
    w.submitting = true; w.error = ''; renderBookingWizard();

    try {
      const { data, error } = await sb.rpc('create_pending_booking', {
        p_race_id: w.raceId,
        p_tier_id: w.tierId,
        p_pass_id: w.passId,
        p_quantity: w.quantity,
        p_seats: w.seats,
        p_add_ons: w.addOns,
        p_promo_code: w.promoInfo ? w.promoInfo.code : null,
        p_holder_name: w.holderName.trim(),
        p_holder_email: w.holderEmail.trim(),
        p_holder_phone: w.holderPhone.trim(),
        p_idempotency_key: w.idempotencyKey
      });
      if (error) {
        if (isMissingSchemaError(error)) {
          throw new Error('Database upgrade required: run supabase/migrations/002_production_upgrade.sql in Supabase SQL Editor first.');
        }
        throw error;
      }

      const booking = normalizeBooking(data.booking);
      const holdExpiresAt = data.holdExpiresAt || null;
      state.wizard = null;
      closeModal('modal-booking');
      await refreshAll();

      if (state.paymentMode !== 'unconfigured') {
        await startRazorpayCheckout(booking);
      } else {
        openReservationModal(booking, [], holdExpiresAt);
        toast(`Reservation ${booking.reference} saved as AWAITING PAYMENT (no charge taken).`);
      }
    } catch (err) {
      w.submitting = false;
      w.error = err.message || 'Could not create reservation.';
      renderBookingWizard();
    }
  }

  function loadRazorpaySdk() {
    return new Promise((resolve, reject) => {
      if (window.Razorpay) return resolve();
      const s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = () => resolve();
      s.onerror = () => reject(new Error('Failed to load Razorpay Checkout SDK.'));
      document.head.appendChild(s);
    });
  }

  async function startRazorpayCheckout(booking) {
    try {
      const { data: sess } = await sb.auth.getSession();
      const res = await fetch('/api/payments/create-order', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${sess?.session?.access_token || ''}`
        },
        body: JSON.stringify({ bookingId: booking.id })
      });
      const order = await res.json();
      if (!res.ok) {
        toast(order.error || 'Payment provider unavailable — reservation stays AWAITING PAYMENT.', true);
        return openReservationModal(booking);
      }

      await loadRazorpaySdk();
      const rzp = new window.Razorpay({
        key: order.keyId,
        amount: order.amount,
        currency: order.currency,
        name: 'Silver Arrow Ticketing',
        description: `${booking.raceName} (${booking.reference})`,
        order_id: order.orderId,
        prefill: { name: booking.holderName, email: booking.holderEmail, contact: booking.holderPhone },
        theme: { color: '#00d2be' },
        handler: async (response) => {
          const vRes = await fetch('/api/payments/verify', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${sess?.session?.access_token || ''}`
            },
            body: JSON.stringify({ bookingId: booking.id, ...response })
          });
          const vData = await vRes.json();
          if (vRes.status === 202 && vData.pending) {
            await refreshAll();
            toast(vData.message || 'Payment authorized and awaiting final capture.', false);
            return openReservationModal(booking);
          }
          if (!vRes.ok) {
            await refreshAll();
            toast(vData.message || vData.error || 'Payment verification failed.', true);
            return openReservationModal(booking);
          }
          await refreshAll();
          openReservationModal(normalizeBooking(vData.booking), vData.issuedTickets || []);
          toast('Payment verified & digital tickets issued!');
        }
      });
      rzp.on('payment.failed', () => toast('Payment failed. Your booking remains unpaid.', true));
      rzp.open();
    } catch (err) {
      toast(err.message || 'Unable to launch payment checkout.', true);
      openReservationModal(booking);
    }
  }

  let holdTimerInterval = null;
  function clearHoldTimer() {
    if (holdTimerInterval) { clearInterval(holdTimerInterval); holdTimerInterval = null; }
  }

  function openTicketPassModal(pass) {
    clearHoldTimer();
    const body = $('ticket-modal-body');
    const title = $('ticket-modal-title');
    title.textContent = `Digital Ticket — ${pass.ticketCode}`;
    const hasRealQr = typeof window.qrcode === 'function';

    body.innerHTML = `
      <div class="eticket">
        <div class="eticket-main">
          <div class="eticket-badge">
            <span class="pulse-dot"></span>
            <span>${esc(pass.status)}${pass.isTest ? ' · SANDBOX TEST' : ''}</span>
          </div>
          <div class="eticket-race">${esc(pass.raceName)}</div>
          <div class="eticket-circuit">${esc(pass.city)} · ${esc(pass.circuit)}</div>
          <div class="eticket-grid">
            <div class="eticket-field"><span>Ticket ID</span><strong>${esc(pass.ticketCode)}</strong></div>
            <div class="eticket-field"><span>Booking Ref</span><strong>${esc(pass.bookingReference)}</strong></div>
            <div class="eticket-field"><span>Category</span><strong>${esc(pass.tierName)}</strong></div>
            <div class="eticket-field"><span>Seat</span><strong>${esc(pass.seatCode)}</strong></div>
            <div class="eticket-field"><span>Holder</span><strong>${esc(pass.holderName)}</strong></div>
            <div class="eticket-field"><span>Date</span><strong>${esc(pass.dateLabel)}</strong></div>
          </div>
          <p style="font-size:.68rem;color:#84939b;">${esc(CFG().platformDisclosure)}</p>
        </div>
        <div class="eticket-stub">
          ${pass.qrToken
            ? `<div class="eticket-qr">${U().generateOpaqueQrSvg(pass.qrToken)}</div>
               <div class="eticket-ref">${esc(pass.ticketCode)}</div>
               <div style="font-family:var(--font-mono);font-size:.56rem;color:#8f9ea6;">${hasRealQr ? 'SCANNABLE OPAQUE QR' : 'OFFLINE PREVIEW — USE TOKEN'}</div>`
            : `<div style="font-family:var(--font-mono);font-size:.66rem;color:#fde68a;">Verification token unavailable.</div>`}
        </div>
      </div>
      <div class="ticket-actions" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.75rem;margin-top:1.15rem;">
        <div style="display:flex;gap:.55rem;flex-wrap:wrap;">
          <button type="button" class="book-btn" id="btn-print-ticket">Print / Save PDF</button>
          ${pass.qrToken ? `<button type="button" class="btn-secondary-dark" id="btn-copy-token">Copy Token</button>` : ''}
        </div>
        <button type="button" class="btn-secondary-dark" id="btn-open-dash-bk">Back to Tickets</button>
      </div>
    `;
    $('btn-print-ticket')?.addEventListener('click', () => window.print());
    $('btn-copy-token')?.addEventListener('click', () => navigator.clipboard?.writeText(pass.qrToken).then(() => toast('Verification token copied.')));
    $('btn-open-dash-bk')?.addEventListener('click', () => { closeModal('modal-ticket'); openCustomerDashboard('tickets'); });
    openModal('modal-ticket');
  }

  // ─── Reservation Summary / Verified Ticket Modal ──────────────────
  function openReservationModal(booking, issuedTickets = [], holdExpiresAt = null) {
    clearHoldTimer();
    const body = $('ticket-modal-body');
    const title = $('ticket-modal-title');
    const isConfirmed = booking.status === 'CONFIRMED';
    const firstToken = issuedTickets[0]?.qrToken || null;
    const hasRealQr = typeof window.qrcode === 'function';

    title.textContent = isConfirmed ? 'Booking Confirmed & Tickets Issued' : `Reservation — ${U().statusLabel(booking.status)}`;

    const qrBlock = isConfirmed && firstToken
      ? `<div class="eticket-qr">${U().generateOpaqueQrSvg(firstToken)}</div><div class="eticket-ref">${esc(issuedTickets[0].ticketCode)}</div><div style="font-family:var(--font-mono);font-size:.56rem;color:#8f9ea6;">${hasRealQr ? 'SCANNABLE OPAQUE QR' : 'OFFLINE PREVIEW'}</div>`
      : `<div style="padding:1rem;border:1px dashed #3c4846;border-radius:8px;font-family:var(--font-mono);font-size:.66rem;color:#fde68a;">${isConfirmed ? 'Open My Dashboard → Tickets to display QR passes.' : 'NOT VALID FOR ENTRY<br/>Awaiting verified payment.'}</div>`;

    const holdBanner = (!isConfirmed && holdExpiresAt && ['AWAITING_PAYMENT', 'PENDING'].includes(booking.status))
      ? `<div class="hold-timer-banner"><span>SEAT HOLD EXPIRES IN</span><strong id="sa-hold-clock">--:--</strong></div>`
      : '';

    body.innerHTML = `
      ${holdBanner}
      <div class="eticket" style="${isConfirmed ? '' : 'border-color:#fbbf24;'}">
        <div class="eticket-main">
          <div class="eticket-badge">
            <span class="pulse-dot" style="${isConfirmed ? '' : 'background:#fbbf24;box-shadow:none;'}"></span>
            <span>${esc(U().statusLabel(booking.status))}${booking.isTest ? ' · SANDBOX TEST' : ''}</span>
          </div>
          <div class="eticket-race">${esc(booking.raceName)}</div>
          <div class="eticket-circuit">${esc(booking.city)} · ${esc(booking.circuit)}</div>
          <div class="eticket-grid">
            <div class="eticket-field"><span>Reference</span><strong>${esc(booking.reference)}</strong></div>
            <div class="eticket-field"><span>Date</span><strong>${esc(booking.dateLabel)}</strong></div>
            <div class="eticket-field"><span>Category</span><strong>${esc(booking.tierName)}</strong></div>
            <div class="eticket-field"><span>Seats</span><strong>${esc((booking.seats || []).join(', '))}</strong></div>
            <div class="eticket-field"><span>Holder</span><strong>${esc(booking.holderName)}</strong></div>
            <div class="eticket-field"><span>Total (${esc(booking.currency)})</span><strong>${money(booking.total, booking.currency)}</strong></div>
          </div>
          <p style="font-size:.68rem;color:#84939b;">${esc(CFG().platformDisclosure)}</p>
        </div>
        <div class="eticket-stub">${qrBlock}</div>
      </div>
      <div class="ticket-actions" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.75rem;margin-top:1.15rem;">
        <div style="display:flex;gap:.55rem;flex-wrap:wrap;">
          <button type="button" class="book-btn" id="btn-print-ticket">Print / Save PDF</button>
          <button type="button" class="btn-secondary-dark" id="btn-copy-ref">Copy Ref</button>
          ${!isConfirmed && state.paymentMode !== 'unconfigured' && ['AWAITING_PAYMENT', 'PAYMENT_FAILED'].includes(booking.status)
            ? `<button type="button" class="book-btn" id="btn-retry-pay">Pay Now</button>` : ''}
        </div>
        <button type="button" class="btn-secondary-dark" id="btn-open-dash-bk">My Dashboard</button>
      </div>
    `;

    if (holdExpiresAt && $('sa-hold-clock')) {
      const updateClock = () => {
        const el = $('sa-hold-clock');
        if (!el) return clearHoldTimer();
        const r = U().formatHoldRemaining(holdExpiresAt);
        el.textContent = r ? r.label : '--:--';
        if (r?.expired) clearHoldTimer();
      };
      updateClock();
      holdTimerInterval = setInterval(updateClock, 1000);
    }

    $('btn-print-ticket').addEventListener('click', () => window.print());
    $('btn-copy-ref').addEventListener('click', () => navigator.clipboard?.writeText(booking.reference).then(() => toast(`Copied ${booking.reference}`)));
    $('btn-retry-pay')?.addEventListener('click', () => startRazorpayCheckout(booking));
    $('btn-open-dash-bk').addEventListener('click', () => { clearHoldTimer(); closeModal('modal-ticket'); openCustomerDashboard('bookings'); });
    openModal('modal-ticket');
  }

  // ─── Initialize ───────────────────────────────────────────────────
  async function init() {
    const yearEl = $('footer-year');
    if (yearEl) yearEl.textContent = String(new Date().getFullYear());

    bindCalendarControls();
    const backTop = $('btn-back-top');
    if (backTop) {
      window.addEventListener('scroll', () => {
        backTop.classList.toggle('is-visible', window.scrollY > window.innerHeight * 0.65);
      }, { passive: true });
      backTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    }
    $('hero-cta-auth')?.addEventListener('click', () => {
      if (state.user) openCustomerDashboard('overview');
      else openAuthModal('login');
    });
    renderAuthSlot();

    if (!sb) { toast('Supabase SDK failed to load.', true); return; }

    sb.auth.onAuthStateChange(async (event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        state.authTab = 'recovery'; renderAuthModal('', 'Enter a new password.'); openModal('modal-auth'); return;
      }
      if (event === 'SIGNED_OUT') {
        state.user = null; state.role = 'customer'; state.activeBookings = 0; state.wishlist = new Set();
        renderAuthSlot(); renderRaces();
      } else if (event === 'SIGNED_IN' && session?.user && !state.user) {
        const loaded = await loadProfileAndRole(session.user);
        state.user = loaded.user; state.role = loaded.role;
        await refreshActiveBookingsAndWishlist();
        renderAuthSlot(); renderRaces();
      }
    });

    try {
      const [{ data: sessionData }] = await Promise.all([
        sb.auth.getSession(),
        checkHealth(),
        fetchRacesAndSeasons().catch((err) => {
          if (isMissingSchemaError(err)) state.schemaMissing = true;
          else throw err;
        })
      ]);

      if (sessionData?.session?.user) {
        const loaded = await loadProfileAndRole(sessionData.session.user);
        state.user = loaded.user; state.role = loaded.role;
        await refreshActiveBookingsAndWishlist();
      }
      renderAuthSlot();
      renderRaces();

      window.SA_HOME_API = {
        sb,
        getRaces: () => state.races,
        getUser: () => state.user,
        openModal,
        closeModal,
        openAuth: openAuthModal,
        openBooking: openBookingWizard,
        openDetail: (raceId) => {
          const race = state.races.find((x) => x.id === raceId);
          if (race) window.SA_RACE_DETAIL?.open(race, {
            sb, user: state.user, isWishlisted: state.wishlist.has(race.id),
            onToggleWishlist: toggleWishlist, onBookRace: openBookingWizard, openModal, closeModal
          });
        },
        rerenderRaces: renderRaces,
        validatePromo: validatePromoCode,
        toast
      };
      window.SA_HOME_FEATURES?.init();
      // Re-render race cards once popularity RPC resolves
      setTimeout(() => renderRaces(), 650);
    } catch (err) {
      toast(err.message || 'Initialization failed.', true);
    }
  }

  init();
})();
