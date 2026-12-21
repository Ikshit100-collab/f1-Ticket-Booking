(() => {
  'use strict';

  // ─── State ────────────────────────────────────────────────────────
  const state = {
    user: null,
    activeBookings: 0,
    races: [],
    addOns: [],
    passes: [],
    filterRegion: 'all',
    searchQuery: '',
    sortBy: 'round',
    authTab: 'login',       // 'login' | 'register' | 'forgot' | 'reset'
    authReturnToCheckout: false,
    authDemoCode: null,
    authResetEmail: '',
    bookingsTab: 'upcoming',
    bookingsList: [],
    confirmCancelId: null,
    wizard: null            // Active booking draft object
  };

  // ─── DOM Helpers ──────────────────────────────────────────────────
  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function money(n) {
    return '$' + Number(n || 0).toLocaleString('en-US');
  }

  function initials(name) {
    const parts = String(name || 'F1').trim().split(/\s+/);
    return (parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '');
  }

  function toast(message, isError = false) {
    const stack = $('toast-stack');
    const el = document.createElement('div');
    el.className = 'toast' + (isError ? ' is-error' : '');
    el.textContent = message;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateX(12px)';
      el.style.transition = 'all 0.2s ease';
      setTimeout(() => el.remove(), 220);
    }, 3400);
  }

  async function api(path, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options
    };
    if (opts.body && typeof opts.body !== 'string') {
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch {}
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  // ─── Modal Management ─────────────────────────────────────────────
  function syncModalBodyFlag() {
    const anyOpen = document.querySelectorAll('.modal-backdrop:not([hidden])').length > 0;
    document.body.classList.toggle('modal-open', anyOpen);
  }

  function openModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = false;
    syncModalBodyFlag();
  }

  function closeModal(id) {
    const el = $(id);
    if (!el) return;
    el.hidden = true;
    syncModalBodyFlag();
  }

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close-modal]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.closeModal);
      return;
    }
    if (e.target.classList && e.target.classList.contains('modal-backdrop')) {
      e.target.hidden = true;
      syncModalBodyFlag();
    }
    // Close user dropdown if clicking outside
    const dd = $('user-dropdown');
    if (dd && !dd.hidden && !e.target.closest('#auth-slot')) {
      dd.hidden = true;
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const open = Array.from(document.querySelectorAll('.modal-backdrop:not([hidden])'));
      if (open.length > 0) {
        open[open.length - 1].hidden = true;
        syncModalBodyFlag();
      }
      const dd = $('user-dropdown');
      if (dd) dd.hidden = true;
    }
  });

  // ─── Password Strength Helper ─────────────────────────────────────
  function scorePassword(pw) {
    if (!pw) return { pct: 0, color: '#333' };
    let score = 0;
    if (pw.length >= 8) score++;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    const map = [
      { pct: 20, color: '#ff5449' },
      { pct: 40, color: '#f97316' },
      { pct: 68, color: '#eab308' },
      { pct: 86, color: '#22c55e' },
      { pct: 100, color: '#00d2be' }
    ];
    return map[score];
  }

  // ─── Deterministic Local SVG QR Generator ─────────────────────────
  function generateQrSvg(text) {
    const size = 21;
    const matrix = Array.from({ length: size }, () => Array(size).fill(false));

    const drawFinder = (r0, c0) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          matrix[r0 + r][c0 + c] = border || center;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      matrix[6][i] = i % 2 === 0;
      matrix[i][6] = i % 2 === 0;
    }

    // Seeded hash fill for data area
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const nextBit = () => {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      return (h & 1) === 1;
    };
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const inTL = r < 8 && c < 8;
        const inTR = r < 8 && c >= size - 8;
        const inBL = r >= size - 8 && c < 8;
        if (inTL || inTR || inBL || r === 6 || c === 6) continue;
        matrix[r][c] = nextBit();
      }
    }

    let rects = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) rects += `<rect x="${c}" y="${r}" width="1" height="1"/>`;
      }
    }
    return `<svg viewBox="0 0 ${size} ${size}" width="116" height="116" fill="#050809" aria-label="Ticket QR code">${rects}</svg>`;
  }

  // ─── Top Bar Auth Slot ────────────────────────────────────────────
  function syncHeroAuthButton() {
    const heroBtn = $('hero-cta-auth');
    if (!heroBtn) return;
    if (!state.user) {
      heroBtn.textContent = 'Sign In / Register';
    } else {
      heroBtn.textContent = state.activeBookings > 0
        ? `My Bookings (${state.activeBookings})`
        : 'My Account';
    }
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
    const av = esc(initials(state.user.name).toUpperCase());
    const badge = state.activeBookings > 0
      ? `<span class="user-count-badge" title="Confirmed bookings">${state.activeBookings}</span>`
      : '';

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
        </div>
        <button type="button" class="dropdown-item" id="dd-bookings">
          <span>My Bookings &amp; Tickets</span>
          <span style="color:#00d2be;font-family:var(--font-mono);font-size:.72rem;">${state.activeBookings}</span>
        </button>
        <button type="button" class="dropdown-item" id="dd-profile">
          <span>Profile &amp; Security</span>
        </button>
        <button type="button" class="dropdown-item is-danger" id="dd-logout">
          <span>Sign Out</span>
        </button>
      </div>
    `;

    $('user-pill-btn').addEventListener('click', () => {
      const dd = $('user-dropdown');
      const next = !dd.hidden;
      dd.hidden = next;
      $('user-pill-btn').setAttribute('aria-expanded', String(!next));
    });
    $('dd-bookings').addEventListener('click', () => {
      $('user-dropdown').hidden = true;
      openBookingsModal();
    });
    $('dd-profile').addEventListener('click', () => {
      $('user-dropdown').hidden = true;
      openProfileModal();
    });
    $('dd-logout').addEventListener('click', handleLogout);
  }

  async function handleLogout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {}
    state.user = null;
    state.activeBookings = 0;
    state.bookingsList = [];
    renderAuthSlot();
    toast('Signed out of your Paddock account.');
  }

  // ─── Auth Modal ───────────────────────────────────────────────────
  function openAuthModal(tab = 'login', returnToCheckout = false) {
    state.authTab = tab;
    state.authReturnToCheckout = returnToCheckout;
    state.authDemoCode = null;
    renderAuthModal();
    openModal('modal-auth');
  }

  function renderAuthModal(errorMsg = '', infoMsg = '') {
    const body = $('auth-modal-body');
    const titleEl = $('auth-modal-title');
    const isLogin = state.authTab === 'login';
    const isReg = state.authTab === 'register';
    const isForgot = state.authTab === 'forgot';
    const isReset = state.authTab === 'reset';

    if (isLogin) titleEl.textContent = 'Sign In to Book Tickets';
    else if (isReg) titleEl.textContent = 'Create Paddock Account';
    else if (isForgot) titleEl.textContent = 'Reset Your Password';
    else titleEl.textContent = 'Enter Reset Code';

    const tabsHtml = (isLogin || isReg) ? `
      <div class="seg-tabs">
        <button type="button" class="seg-tab ${isLogin ? 'is-active' : ''}" data-auth-tab="login">Sign In</button>
        <button type="button" class="seg-tab ${isReg ? 'is-active' : ''}" data-auth-tab="register">Create Account</button>
      </div>
    ` : '';

    const errHtml = errorMsg ? `<div class="form-error">${esc(errorMsg)}</div>` : '';
    const infoHtml = infoMsg ? `<div class="form-info">${esc(infoMsg)}</div>` : '';

    let formHtml = '';
    if (isLogin) {
      formHtml = `
        <form id="form-login" class="form-grid">
          <div>
            <label class="field-label" for="login-email">Email Address</label>
            <input type="email" id="login-email" class="bo-input" required placeholder="you@example.com" autocomplete="email" />
          </div>
          <div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.38rem;">
              <label class="field-label" for="login-pw" style="margin:0;">Password</label>
              <button type="button" class="link-btn" id="btn-go-forgot">Forgot password?</button>
            </div>
            <input type="password" id="login-pw" class="bo-input" required placeholder="Enter password" autocomplete="current-password" />
          </div>
          <label style="display:flex;align-items:center;gap:.5rem;font-size:.82rem;color:#b4c0c6;cursor:pointer;">
            <input type="checkbox" id="login-remember" checked style="accent-color:#00d2be;" />
            Keep me signed in for 30 days
          </label>
          <button type="submit" class="book-btn btn-full">Sign In</button>
        </form>
        <div class="demo-hint">
          <span>Demo fan account: <strong style="color:#56fae5;">fan@silverarrow.f1</strong> / <strong style="color:#56fae5;">Formula1!2026</strong></span>
          <button type="button" class="link-btn" id="btn-fill-demo">Fill demo</button>
        </div>
      `;
    } else if (isReg) {
      formHtml = `
        <form id="form-register" class="form-grid">
          <div>
            <label class="field-label" for="reg-name">Full Name</label>
            <input type="text" id="reg-name" class="bo-input" required placeholder="Alex Mercer" autocomplete="name" />
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="reg-email">Email Address</label>
              <input type="email" id="reg-email" class="bo-input" required placeholder="you@example.com" autocomplete="email" />
            </div>
            <div>
              <label class="field-label" for="reg-phone">Phone (Optional)</label>
              <input type="tel" id="reg-phone" class="bo-input" placeholder="+44 7700 900123" autocomplete="tel" />
            </div>
          </div>
          <div>
            <label class="field-label" for="reg-driver">Favorite Silver Arrows Driver</label>
            <select id="reg-driver" class="bo-input">
              <option value="George Russell #63">George Russell #63</option>
              <option value="Kimi Antonelli #12">Kimi Antonelli #12</option>
            </select>
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="reg-pw">Password (8+ chars)</label>
              <input type="password" id="reg-pw" class="bo-input" required minlength="8" autocomplete="new-password" />
              <div class="pw-meter"><div id="reg-pw-fill" class="pw-meter-fill"></div></div>
            </div>
            <div>
              <label class="field-label" for="reg-pw2">Confirm Password</label>
              <input type="password" id="reg-pw2" class="bo-input" required minlength="8" autocomplete="new-password" />
            </div>
          </div>
          <button type="submit" class="book-btn btn-full">Create Account &amp; Continue</button>
        </form>
      `;
    } else if (isForgot) {
      formHtml = `
        <form id="form-forgot" class="form-grid">
          <p style="font-size:.86rem;color:#b4c0c6;line-height:1.5;">
            Enter your account email to generate a 15-minute reset code (previewed locally since this localhost demo has no SMTP server).
          </p>
          <div>
            <label class="field-label" for="forgot-email">Account Email</label>
            <input type="email" id="forgot-email" class="bo-input" required placeholder="fan@silverarrow.f1" />
          </div>
          <button type="submit" class="book-btn btn-full">Send Reset Code</button>
          <button type="button" class="btn-secondary-dark btn-full" data-auth-tab="login">Back to Sign In</button>
        </form>
      `;
    } else {
      const preview = state.authDemoCode
        ? `<div class="form-info"><strong>Simulated Email Preview:</strong> Your one-time reset code is <strong style="letter-spacing:.15em;color:#fff;">${esc(state.authDemoCode)}</strong></div>`
        : '';
      formHtml = `
        ${preview}
        <form id="form-reset" class="form-grid">
          <div>
            <label class="field-label" for="reset-email">Account Email</label>
            <input type="email" id="reset-email" class="bo-input" required value="${esc(state.authResetEmail)}" />
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="reset-code">Reset Code</label>
              <input type="text" id="reset-code" class="bo-input" required placeholder="6-char code" value="${esc(state.authDemoCode || '')}" style="text-transform:uppercase;letter-spacing:.14em;" />
            </div>
            <div>
              <label class="field-label" for="reset-pw">New Password (8+)</label>
              <input type="password" id="reset-pw" class="bo-input" required minlength="8" />
            </div>
          </div>
          <button type="submit" class="book-btn btn-full">Update Password</button>
          <button type="button" class="btn-secondary-dark btn-full" data-auth-tab="login">Cancel</button>
        </form>
      `;
    }

    body.innerHTML = tabsHtml + errHtml + infoHtml + formHtml;

    body.querySelectorAll('[data-auth-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.authTab = btn.dataset.authTab;
        renderAuthModal();
      });
    });

    if (isLogin) {
      $('btn-go-forgot')?.addEventListener('click', () => {
        state.authTab = 'forgot';
        renderAuthModal();
      });
      $('btn-fill-demo')?.addEventListener('click', () => {
        $('login-email').value = 'fan@silverarrow.f1';
        $('login-pw').value = 'Formula1!2026';
      });
      $('form-login').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const data = await api('/api/auth/login', {
            method: 'POST',
            body: {
              email: $('login-email').value.trim(),
              password: $('login-pw').value,
              remember: $('login-remember').checked
            }
          });
          state.user = data.user;
          state.activeBookings = data.activeBookings || 0;
          renderAuthSlot();
          closeModal('modal-auth');
          toast(`Welcome back, ${data.user.name.split(' ')[0]}!`);
          if (state.authReturnToCheckout && state.wizard) {
            state.authReturnToCheckout = false;
            if (!state.wizard.holderName) state.wizard.holderName = data.user.name;
            if (!state.wizard.holderEmail) state.wizard.holderEmail = data.user.email;
            if (!state.wizard.holderPhone) state.wizard.holderPhone = data.user.phone || '';
            state.wizard.step = 3;
            renderBookingWizard();
          }
        } catch (err) {
          renderAuthModal(err.message);
        }
      });
    } else if (isReg) {
      $('reg-pw').addEventListener('input', (e) => {
        const s = scorePassword(e.target.value);
        const fill = $('reg-pw-fill');
        fill.style.width = s.pct + '%';
        fill.style.background = s.color;
      });
      $('form-register').addEventListener('submit', async (e) => {
        e.preventDefault();
        const pw = $('reg-pw').value;
        const pw2 = $('reg-pw2').value;
        if (pw !== pw2) {
          renderAuthModal('Passwords do not match.');
          return;
        }
        try {
          const data = await api('/api/auth/register', {
            method: 'POST',
            body: {
              name: $('reg-name').value.trim(),
              email: $('reg-email').value.trim(),
              phone: $('reg-phone').value.trim(),
              favoriteDriver: $('reg-driver').value,
              password: pw
            }
          });
          state.user = data.user;
          state.activeBookings = 0;
          renderAuthSlot();
          closeModal('modal-auth');
          toast(`Account created! Welcome, ${data.user.name.split(' ')[0]}.`);
          if (state.authReturnToCheckout && state.wizard) {
            state.authReturnToCheckout = false;
            state.wizard.holderName = data.user.name;
            state.wizard.holderEmail = data.user.email;
            state.wizard.holderPhone = data.user.phone || '';
            state.wizard.step = 3;
            renderBookingWizard();
          }
        } catch (err) {
          renderAuthModal(err.message);
        }
      });
    } else if (isForgot) {
      $('form-forgot').addEventListener('submit', async (e) => {
        e.preventDefault();
        const email = $('forgot-email').value.trim();
        try {
          const data = await api('/api/auth/forgot', { method: 'POST', body: { email } });
          state.authResetEmail = email;
          state.authDemoCode = data.demoCode || null;
          state.authTab = 'reset';
          renderAuthModal('', data.demoCode ? '' : data.message);
        } catch (err) {
          renderAuthModal(err.message);
        }
      });
    } else if (isReset) {
      $('form-reset').addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api('/api/auth/reset', {
            method: 'POST',
            body: {
              email: $('reset-email').value.trim(),
              code: $('reset-code').value.trim(),
              newPassword: $('reset-pw').value
            }
          });
          state.authTab = 'login';
          state.authDemoCode = null;
          renderAuthModal('', 'Password updated! Please sign in with your new password.');
        } catch (err) {
          renderAuthModal(err.message);
        }
      });
    }
  }

  // ─── Race Calendar / Live Box Office ──────────────────────────────
  function statusClass(status) {
    if (status === 'LIMITED') return 'status-limited';
    if (status === 'FAST SELLING') return 'status-fast';
    if (status === 'SOLD OUT') return 'status-soldout';
    return 'status-available';
  }

  function renderRaces() {
    const grid = $('race-grid');
    if (!grid) return;

    const q = state.searchQuery.trim().toLowerCase();
    let list = state.races.filter((r) => {
      const regionOk = state.filterRegion === 'all' || r.region === state.filterRegion;
      const queryOk = !q ||
        r.name.toLowerCase().includes(q) ||
        r.city.toLowerCase().includes(q) ||
        r.country.toLowerCase().includes(q) ||
        r.circuit.toLowerCase().includes(q);
      return regionOk && queryOk;
    });

    if (state.sortBy === 'price-asc') list.sort((a, b) => a.fromPrice - b.fromPrice);
    else if (state.sortBy === 'price-desc') list.sort((a, b) => b.fromPrice - a.fromPrice);
    else if (state.sortBy === 'seats-desc') list.sort((a, b) => b.totalAvailable - a.totalAvailable);
    else list.sort((a, b) => a.round - b.round);

    $('race-count-label').textContent = `${list.length} ${list.length === 1 ? 'Round' : 'Rounds'}`;

    if (list.length === 0) {
      grid.innerHTML = `<div style="grid-column:1/-1;padding:2.5rem;text-align:center;border:1px dashed #2a3230;border-radius:8px;color:#98a6af;font-family:var(--font-mono);font-size:.82rem;">No Grand Prix weekends match your filter. Try clearing search or choosing ALL ROUNDS.</div>`;
      return;
    }

    grid.innerHTML = list.map((r) => {
      const maxCap = r.tiers.reduce((s, t) => s + t.capacity, 0);
      const pctLeft = Math.round((r.totalAvailable / Math.max(1, maxCap)) * 100);
      const soldOut = r.totalAvailable === 0;
      return `
        <article class="race-card-live">
          <div>
            <div class="race-card-top">
              <div>
                <span class="race-round">ROUND ${String(r.round).padStart(2, '0')} // ${esc(r.dateLabel)}</span>
                <h3 class="race-name">${esc(r.name)}</h3>
              </div>
              <span class="status-pill ${statusClass(r.status)}">${esc(r.status)}</span>
            </div>
            <p class="race-circuit" style="margin-top:.75rem;">${esc(r.city)}, ${esc(r.country)} · ${esc(r.circuit)}</p>
            <div class="race-avail-bar">
              <div class="race-avail-fill ${pctLeft < 28 ? 'is-low' : ''}" style="width:${pctLeft}%"></div>
            </div>
            <div class="race-meta-row">
              <span>${r.laps} LAPS · ${esc(r.length)}</span>
              <span>${r.totalAvailable} passes left</span>
            </div>
          </div>
          <div class="race-card-foot">
            <div>
              <span class="race-price-label">From (3-Day)</span>
              <span class="race-price-val">${money(r.fromPrice)}</span>
            </div>
            <button type="button" class="book-btn" data-book-race="${esc(r.id)}" ${soldOut ? 'disabled' : ''}>
              ${soldOut ? 'Sold Out' : 'Book Tickets →'}
            </button>
          </div>
        </article>
      `;
    }).join('');

    grid.querySelectorAll('[data-book-race]').forEach((btn) => {
      btn.addEventListener('click', () => openBookingWizard(btn.dataset.bookRace));
    });
  }

  // Wire Region Filter Pills, Search, Sort
  function bindCalendarControls() {
    document.querySelectorAll('.race-filter').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filterRegion = btn.dataset.filter;
        document.querySelectorAll('.race-filter').forEach((b) => {
          const active = b.dataset.filter === state.filterRegion;
          b.className = active
            ? 'race-filter px-gutter-md py-gutter-sm bg-primary text-on-primary border border-primary rounded-sm font-label text-label-sm uppercase transition-colors duration-state-change'
            : 'race-filter px-gutter-md py-gutter-sm bg-surface-container text-on-surface-variant border border-outline-variant rounded-sm font-label text-label-sm uppercase hover:border-primary hover:text-primary transition-colors duration-state-change';
        });
        renderRaces();
      });
    });

    $('race-search')?.addEventListener('input', (e) => {
      state.searchQuery = e.target.value;
      renderRaces();
    });

    $('race-sort')?.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderRaces();
    });
  }

  // ─── Multi-Step Ticket Booking Wizard ─────────────────────────────
  async function openBookingWizard(raceId) {
    const race = state.races.find((r) => r.id === raceId);
    if (!race) return;

    const firstAvailTier = race.tiers.find((t) => t.reserved && t.remaining > 0) || race.tiers.find((t) => t.remaining > 0) || race.tiers[0];

    state.wizard = {
      step: 1,
      raceId: race.id,
      tierId: firstAvailTier.id,
      passId: '3day',
      quantity: 2,
      seats: [],
      seatMap: null,
      loadingSeats: false,
      addOns: [],
      promoCode: '',
      promoInfo: null,
      promoError: '',
      holderName: state.user ? state.user.name : '',
      holderEmail: state.user ? state.user.email : '',
      holderPhone: state.user ? (state.user.phone || '') : '',
      paymentMethod: 'card',
      cardNumber: '',
      cardExpiry: '',
      cardCvv: '',
      cardName: state.user ? state.user.name : '',
      upiId: '',
      submitting: false,
      error: ''
    };

    $('booking-modal-eyebrow').textContent = `ROUND ${String(race.round).padStart(2, '0')} // ${race.dateLabel} 2026`;
    $('booking-modal-title').textContent = race.name;
    openModal('modal-booking');
    await loadSeatsForWizard();
  }

  async function loadSeatsForWizard() {
    const w = state.wizard;
    if (!w) return;
    w.loadingSeats = true;
    renderBookingWizard();
    try {
      const data = await api(`/api/races/${encodeURIComponent(w.raceId)}/seats?tier=${encodeURIComponent(w.tierId)}`);
      w.seatMap = data;
      // Ensure quantity doesn't exceed live availability
      if (data.remaining > 0 && w.quantity > data.remaining) {
        w.quantity = data.remaining;
      }
      // Drop any seat that became unavailable
      if (data.reserved) {
        const bookedSet = new Set(data.seats.filter((s) => s.booked).map((s) => s.id));
        w.seats = w.seats.filter((s) => !bookedSet.has(s)).slice(0, w.quantity);
      } else {
        w.seats = [];
      }
    } catch (err) {
      w.error = err.message;
    } finally {
      w.loadingSeats = false;
      renderBookingWizard();
    }
  }

  function computeDraftTotals(w) {
    const race = state.races.find((r) => r.id === w.raceId);
    const tier = race.tiers.find((t) => t.id === w.tierId);
    const pass = state.passes.find((p) => p.id === w.passId) || { id: '3day', label: '3-Day Weekend Pass', factor: 1 };
    const unitPrice = Math.round(tier.price * pass.factor);
    const ticketSubtotal = unitPrice * w.quantity;
    const addOnTotal = w.addOns.reduce((sum, id) => {
      const item = state.addOns.find((a) => a.id === id);
      return sum + (item ? item.price * w.quantity : 0);
    }, 0);
    const subtotal = ticketSubtotal + addOnTotal;
    let discount = 0;
    if (w.promoInfo) {
      if (ticketSubtotal >= w.promoInfo.minSubtotal) {
        discount = w.promoInfo.type === 'percent'
          ? Math.round(ticketSubtotal * (w.promoInfo.value / 100))
          : Math.min(ticketSubtotal, w.promoInfo.value);
      }
    }
    const fee = Math.round(Math.max(0, subtotal - discount) * 0.05);
    const total = Math.max(0, subtotal - discount) + fee;
    return { race, tier, pass, unitPrice, ticketSubtotal, addOnTotal, subtotal, discount, fee, total };
  }

  function renderOrderSummary(w, t) {
    const seatText = t.tier.reserved
      ? (w.seats.length ? w.seats.join(', ') : `Pick ${w.quantity} seat(s)`)
      : `${w.quantity}× General Admission Zone`;

    const addonLines = w.addOns.map((id) => {
      const a = state.addOns.find((x) => x.id === id);
      return a ? `<div class="sum-line"><span>${esc(a.label)} (×${w.quantity})</span><span>${money(a.price * w.quantity)}</span></div>` : '';
    }).join('');

    return `
      <aside class="order-summary">
        <div class="summary-title">Order Summary</div>
        <div class="summary-race">${esc(t.race.name)}</div>
        <div class="summary-sub">${esc(t.race.circuit)} · ${esc(t.race.dateLabel)} 2026</div>
        <div class="sum-line"><span>${esc(t.tier.name)}</span><span>${money(t.unitPrice)} × ${w.quantity}</span></div>
        <div class="sum-line" style="font-size:.76rem;color:#8f9ea6;"><span>${esc(t.pass.label)}</span><span>${esc(seatText)}</span></div>
        ${addonLines}
        ${t.discount > 0 ? `<div class="sum-line is-discount"><span>Promo (${esc(w.promoInfo.code)})</span><span>−${money(t.discount)}</span></div>` : ''}
        <div class="sum-line"><span>Service &amp; Ticketing Fee (5%)</span><span>${money(t.fee)}</span></div>
        <div class="sum-total">
          <span>Total USD</span>
          <strong>${money(t.total)}</strong>
        </div>
      </aside>
    `;
  }

  function renderBookingWizard() {
    const w = state.wizard;
    const body = $('booking-modal-body');
    if (!w || !body) return;
    const t = computeDraftTotals(w);

    const stepHeader = `
      <div class="wizard-steps">
        <div class="w-step ${w.step === 1 ? 'is-active' : 'is-done'}"><span class="w-step-num">${w.step > 1 ? '✓' : '1'}</span>Tickets &amp; Seats</div>
        <div class="w-divider"></div>
        <div class="w-step ${w.step === 2 ? 'is-active' : (w.step > 2 ? 'is-done' : '')}"><span class="w-step-num">${w.step > 2 ? '✓' : '2'}</span>Details &amp; Add-Ons</div>
        <div class="w-divider"></div>
        <div class="w-step ${w.step === 3 ? 'is-active' : ''}"><span class="w-step-num">3</span>Checkout</div>
      </div>
    `;

    const errBanner = w.error ? `<div class="form-error">${esc(w.error)}</div>` : '';
    let mainHtml = '';

    if (w.step === 1) {
      const tiersHtml = t.race.tiers.map((tier) => `
        <button type="button" class="tier-card ${tier.id === w.tierId ? 'is-selected' : ''}" data-pick-tier="${esc(tier.id)}" ${tier.remaining === 0 ? 'disabled' : ''}>
          <div class="tier-head">
            <span class="tier-name">${esc(tier.name)}</span>
            <span class="tier-price">${money(Math.round(tier.price * t.pass.factor))}</span>
          </div>
          <span class="tier-left">${tier.remaining === 0 ? 'Sold out' : `${tier.remaining} remaining`}</span>
          <ul class="tier-perks">${tier.perks.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
        </button>
      `).join('');

      const passesHtml = state.passes.map((p) => `
        <button type="button" class="pass-btn ${p.id === w.passId ? 'is-selected' : ''}" data-pick-pass="${esc(p.id)}">
          <strong>${esc(p.label)}</strong>
          <span>${esc(p.days)}</span>
        </button>
      `).join('');

      let seatSection = '';
      if (t.tier.reserved) {
        if (w.loadingSeats) {
          seatSection = `<div class="seatmap-box" style="text-align:center;color:#98a6af;font-family:var(--font-mono);font-size:.78rem;">Loading live grandstand seats…</div>`;
        } else if (w.seatMap && w.seatMap.seats.length > 0) {
          const rows = ['A', 'B', 'C', 'D'];
          const rowsHtml = rows.map((row) => {
            const seats = w.seatMap.seats.filter((s) => s.row === row);
            return `
              <div class="seat-row">
                <span class="seat-row-lbl">${row}</span>
                ${seats.map((s) => {
                  const sel = w.seats.includes(s.id);
                  return `<button type="button" class="seat-btn ${sel ? 'is-selected' : ''}" data-seat="${esc(s.id)}" ${s.booked ? 'disabled' : ''} title="${esc(s.id)} ${s.booked ? '(Booked)' : '(Available)'}">${String(s.number).padStart(2, '0')}</button>`;
                }).join('')}
              </div>
            `;
          }).join('');
          seatSection = `
            <div class="seatmap-box">
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.65rem;">
                <span class="field-label" style="margin:0;">Select ${w.quantity} Reserved Seat(s)</span>
                <span style="font-family:var(--font-mono);font-size:.7rem;color:#00d2be;">${w.seats.length} / ${w.quantity} selected</span>
              </div>
              <div class="track-banner">▼ MAIN STRAIGHT / CIRCUIT TRACK VIEW ▼</div>
              <div class="seat-rows">${rowsHtml}</div>
              <div class="seat-legend">
                <span><i class="lg-avail"></i>Available</span>
                <span><i class="lg-sel"></i>Selected</span>
                <span><i class="lg-taken"></i>Booked</span>
              </div>
            </div>
          `;
        }
      } else {
        seatSection = `<div class="form-info" style="margin:0;">General Admission grants roaming access across all open banking zones and giant trackside screens—no fixed seat assignment required.</div>`;
      }

      const seatsReady = !t.tier.reserved || w.seats.length === w.quantity;
      mainHtml = `
        <div class="field-label">1. Pass Duration</div>
        <div class="pass-row">${passesHtml}</div>

        <div class="field-label">2. Ticket Tier</div>
        <div class="tier-grid">${tiersHtml}</div>

        <div class="qty-bar">
          <div>
            <strong style="font-family:'Space Grotesk',sans-serif;font-size:.96rem;">Number of Tickets</strong>
            <div style="font-size:.74rem;color:#8f9ea6;">Max 8 tickets per booking</div>
          </div>
          <div class="qty-controls">
            <button type="button" class="qty-btn" id="qty-minus">−</button>
            <span class="qty-val">${w.quantity}</span>
            <button type="button" class="qty-btn" id="qty-plus">+</button>
          </div>
        </div>

        ${seatSection}

        <div class="wizard-actions">
          <button type="button" class="btn-secondary-dark" data-close-modal="modal-booking">Cancel</button>
          <button type="button" class="book-btn" id="w-next-2" ${seatsReady ? '' : 'disabled'}>
            ${seatsReady ? 'Continue to Add-Ons →' : `Select ${w.quantity - w.seats.length} More Seat(s)`}
          </button>
        </div>
      `;
    } else if (w.step === 2) {
      const addOnsHtml = state.addOns.map((a) => {
        const checked = w.addOns.includes(a.id);
        return `
          <label class="addon-row">
            <div class="addon-left">
              <input type="checkbox" data-addon="${esc(a.id)}" ${checked ? 'checked' : ''} />
              <div>
                <div style="font-weight:600;font-size:.88rem;color:#fff;">${esc(a.label)}</div>
                <div style="font-size:.74rem;color:#8f9ea6;">Applied per ticket (×${w.quantity})</div>
              </div>
            </div>
            <span style="font-family:var(--font-mono);color:#00d2be;font-weight:700;">+${money(a.price)}</span>
          </label>
        `;
      }).join('');

      mainHtml = `
        <div class="form-grid">
          <div class="field-label" style="margin-bottom:0;">Ticket Holder Information</div>
          <div>
            <label class="field-label" for="w-holder-name">Full Name</label>
            <input type="text" id="w-holder-name" class="bo-input" value="${esc(w.holderName)}" placeholder="Alex Mercer" />
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="w-holder-email">Confirmation Email</label>
              <input type="email" id="w-holder-email" class="bo-input" value="${esc(w.holderEmail)}" placeholder="you@example.com" />
            </div>
            <div>
              <label class="field-label" for="w-holder-phone">Mobile Number</label>
              <input type="tel" id="w-holder-phone" class="bo-input" value="${esc(w.holderPhone)}" placeholder="+44 7700 900123" />
            </div>
          </div>

          <div class="field-label" style="margin-top:.6rem;margin-bottom:0;">Optional Experience Add-Ons</div>
          <div class="form-grid" style="gap:.6rem;">${addOnsHtml}</div>

          <div style="margin-top:.6rem;">
            <label class="field-label" for="w-promo">Promo Code (PETRONAS15 · SILVER10 · W16VIP)</label>
            <div class="promo-inline">
              <input type="text" id="w-promo" class="bo-input" value="${esc(w.promoCode)}" placeholder="Enter promo code" style="text-transform:uppercase;" />
              <button type="button" class="btn-secondary-dark" id="btn-apply-promo">Apply</button>
            </div>
            ${w.promoError ? `<div style="color:#ff8e86;font-size:.76rem;margin-top:.35rem;">${esc(w.promoError)}</div>` : ''}
            ${w.promoInfo ? `<div style="color:#56fae5;font-size:.76rem;margin-top:.35rem;">✓ Applied ${esc(w.promoInfo.code)}: ${esc(w.promoInfo.label)}</div>` : ''}
          </div>
        </div>

        <div class="wizard-actions">
          <button type="button" class="btn-secondary-dark" id="w-back-1">← Back</button>
          <button type="button" class="book-btn" id="w-next-3">Proceed to Checkout →</button>
        </div>
      `;
    } else if (w.step === 3) {
      if (!state.user) {
        mainHtml = `
          <div style="padding:1.75rem;border:1px dashed #00d2be;border-radius:10px;background:rgba(0,210,190,.05);text-align:center;">
            <div class="modal-eyebrow">Authentication Required</div>
            <h3 style="font-family:'Space Grotesk',sans-serif;font-size:1.35rem;font-weight:700;margin-bottom:.5rem;">Sign in to lock your seats</h3>
            <p style="font-size:.86rem;color:#b4c0c6;margin-bottom:1.25rem;line-height:1.5;">
              Your selected tickets, seats, and promo code are saved. Sign in or create a free Paddock account to complete checkout and receive your digital e-ticket.
            </p>
            <div style="display:flex;justify-content:center;gap:.75rem;flex-wrap:wrap;">
              <button type="button" class="book-btn" id="w-auth-login">Sign In</button>
              <button type="button" class="btn-secondary-dark" id="w-auth-reg">Create Account</button>
            </div>
          </div>
          <div class="wizard-actions">
            <button type="button" class="btn-secondary-dark" id="w-back-2">← Back</button>
          </div>
        `;
      } else {
        let payFields = '';
        if (w.paymentMethod === 'card') {
          payFields = `
            <div>
              <label class="field-label" for="pay-card">Card Number (Demo — e.g. 4242 4242 4242 4242)</label>
              <input type="text" id="pay-card" class="bo-input" inputmode="numeric" maxlength="19" placeholder="4242 4242 4242 4242" value="${esc(w.cardNumber)}" />
            </div>
            <div class="form-row-2">
              <div>
                <label class="field-label" for="pay-exp">Expiry (MM/YY)</label>
                <input type="text" id="pay-exp" class="bo-input" maxlength="5" placeholder="12/28" value="${esc(w.cardExpiry)}" />
              </div>
              <div>
                <label class="field-label" for="pay-cvv">CVV</label>
                <input type="password" id="pay-cvv" class="bo-input" maxlength="4" placeholder="123" value="${esc(w.cardCvv)}" />
              </div>
            </div>
            <div>
              <label class="field-label" for="pay-name">Name on Card</label>
              <input type="text" id="pay-name" class="bo-input" value="${esc(w.cardName)}" placeholder="Alex Mercer" />
            </div>
          `;
        } else if (w.paymentMethod === 'upi') {
          payFields = `
            <div>
              <label class="field-label" for="pay-upi">UPI ID</label>
              <input type="text" id="pay-upi" class="bo-input" placeholder="name@okaxis" value="${esc(w.upiId)}" />
            </div>
          `;
        } else {
          payFields = `
            <div class="form-info" style="margin:0;">
              Express demo wallet selected (Apple Pay / Google Pay simulation). Click confirm to issue your instant e-ticket.
            </div>
          `;
        }

        mainHtml = `
          <div class="form-info" style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;">
            <span><strong>DEMO CHECKOUT</strong> — Local test booking only. No real card is charged or stored.</span>
          </div>

          <div class="seg-tabs is-three">
            <button type="button" class="seg-tab ${w.paymentMethod === 'card' ? 'is-active' : ''}" data-pay="card">Card</button>
            <button type="button" class="seg-tab ${w.paymentMethod === 'upi' ? 'is-active' : ''}" data-pay="upi">UPI</button>
            <button type="button" class="seg-tab ${w.paymentMethod === 'wallet' ? 'is-active' : ''}" data-pay="wallet">Wallet</button>
          </div>

          <div class="form-grid">${payFields}</div>

          <div class="wizard-actions">
            <button type="button" class="btn-secondary-dark" id="w-back-2">← Back</button>
            <button type="button" class="book-btn" id="w-confirm-pay" ${w.submitting ? 'disabled' : ''}>
              ${w.submitting ? 'Issuing Ticket…' : `Pay ${money(t.total)} & Issue Ticket`}
            </button>
          </div>
        `;
      }
    }

    body.innerHTML = `${stepHeader}${errBanner}<div class="wizard-layout"><div>${mainHtml}</div>${renderOrderSummary(w, t)}</div>`;

    // Bind Step 1 Events
    body.querySelectorAll('[data-pick-pass]').forEach((btn) => {
      btn.addEventListener('click', () => {
        w.passId = btn.dataset.pickPass;
        renderBookingWizard();
      });
    });
    body.querySelectorAll('[data-pick-tier]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        w.tierId = btn.dataset.pickTier;
        w.seats = [];
        w.error = '';
        await loadSeatsForWizard();
      });
    });
    $('qty-minus')?.addEventListener('click', () => {
      if (w.quantity > 1) {
        w.quantity--;
        w.seats = w.seats.slice(0, w.quantity);
        renderBookingWizard();
      }
    });
    $('qty-plus')?.addEventListener('click', () => {
      const maxAllowed = Math.min(8, t.tier.remaining);
      if (w.quantity < maxAllowed) {
        w.quantity++;
        renderBookingWizard();
      }
    });
    body.querySelectorAll('[data-seat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.seat;
        if (w.seats.includes(sid)) {
          w.seats = w.seats.filter((s) => s !== sid);
        } else if (w.seats.length < w.quantity) {
          w.seats.push(sid);
        } else {
          toast(`You already selected ${w.quantity} seat(s). Deselect one or increase quantity.`);
        }
        renderBookingWizard();
      });
    });
    $('w-next-2')?.addEventListener('click', () => {
      w.error = '';
      if (state.user) {
        if (!w.holderName) w.holderName = state.user.name;
        if (!w.holderEmail) w.holderEmail = state.user.email;
        if (!w.holderPhone) w.holderPhone = state.user.phone || '';
      }
      w.step = 2;
      renderBookingWizard();
    });

    // Bind Step 2 Events
    $('w-holder-name')?.addEventListener('input', (e) => { w.holderName = e.target.value; });
    $('w-holder-email')?.addEventListener('input', (e) => { w.holderEmail = e.target.value; });
    $('w-holder-phone')?.addEventListener('input', (e) => { w.holderPhone = e.target.value; });
    body.querySelectorAll('[data-addon]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const id = cb.dataset.addon;
        if (cb.checked && !w.addOns.includes(id)) w.addOns.push(id);
        if (!cb.checked) w.addOns = w.addOns.filter((x) => x !== id);
        renderBookingWizard();
      });
    });
    $('w-promo')?.addEventListener('input', (e) => { w.promoCode = e.target.value.toUpperCase(); });
    $('btn-apply-promo')?.addEventListener('click', async () => {
      const code = ($('w-promo').value || '').trim().toUpperCase();
      w.promoCode = code;
      w.promoError = '';
      w.promoInfo = null;
      if (!code) { renderBookingWizard(); return; }
      try {
        const res = await api('/api/promo', {
          method: 'POST',
          body: { raceId: w.raceId, tierId: w.tierId, passId: w.passId, quantity: w.quantity, addOns: w.addOns, code }
        });
        w.promoInfo = res.promo;
        toast(`Promo ${res.promo.code} applied!`);
      } catch (err) {
        w.promoError = err.message;
      }
      renderBookingWizard();
    });
    $('w-back-1')?.addEventListener('click', () => { w.step = 1; w.error = ''; renderBookingWizard(); });
    $('w-next-3')?.addEventListener('click', () => {
      w.error = '';
      if (state.user) {
        if (w.holderName.trim().length < 2) { w.error = 'Please enter ticket holder full name.'; renderBookingWizard(); return; }
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(w.holderEmail.trim())) { w.error = 'Please enter a valid confirmation email.'; renderBookingWizard(); return; }
      }
      w.step = 3;
      renderBookingWizard();
    });

    // Bind Step 3 Events
    $('w-back-2')?.addEventListener('click', () => { w.step = 2; w.error = ''; renderBookingWizard(); });
    $('w-auth-login')?.addEventListener('click', () => openAuthModal('login', true));
    $('w-auth-reg')?.addEventListener('click', () => openAuthModal('register', true));
    body.querySelectorAll('[data-pay]').forEach((btn) => {
      btn.addEventListener('click', () => {
        w.paymentMethod = btn.dataset.pay;
        w.error = '';
        renderBookingWizard();
      });
    });
    $('pay-card')?.addEventListener('input', (e) => {
      const digits = e.target.value.replace(/\D/g, '').slice(0, 16);
      const formatted = digits.replace(/(\d{4})(?=\d)/g, '$1 ');
      e.target.value = formatted;
      w.cardNumber = formatted;
    });
    $('pay-exp')?.addEventListener('input', (e) => {
      let v = e.target.value.replace(/\D/g, '').slice(0, 4);
      if (v.length >= 3) v = v.slice(0, 2) + '/' + v.slice(2);
      e.target.value = v;
      w.cardExpiry = v;
    });
    $('pay-cvv')?.addEventListener('input', (e) => { w.cardCvv = e.target.value.replace(/\D/g, '').slice(0, 4); e.target.value = w.cardCvv; });
    $('pay-name')?.addEventListener('input', (e) => { w.cardName = e.target.value; });
    $('pay-upi')?.addEventListener('input', (e) => { w.upiId = e.target.value; });

    $('w-confirm-pay')?.addEventListener('click', async () => {
      w.error = '';
      if (w.holderName.trim().length < 2) { w.holderName = state.user.name; }
      if (!w.holderEmail.trim()) { w.holderEmail = state.user.email; }
      w.submitting = true;
      renderBookingWizard();

      try {
        const res = await api('/api/bookings', {
          method: 'POST',
          body: {
            raceId: w.raceId,
            tierId: w.tierId,
            passId: w.passId,
            quantity: w.quantity,
            seats: w.seats,
            addOns: w.addOns,
            promoCode: w.promoInfo ? w.promoInfo.code : '',
            holderName: w.holderName.trim(),
            holderEmail: w.holderEmail.trim(),
            holderPhone: w.holderPhone.trim(),
            paymentMethod: w.paymentMethod,
            cardNumber: w.cardNumber,
            upiId: w.upiId
          }
        });

        // Update live race inventory and auth badge
        const idx = state.races.findIndex((r) => r.id === res.race.id);
        if (idx >= 0) state.races[idx] = res.race;
        state.activeBookings = res.activeBookings;
        renderRaces();
        renderAuthSlot();

        state.wizard = null;
        closeModal('modal-booking');
        openTicketModal(res.booking);
        toast(`Booking confirmed! Ref ${res.booking.reference}`);
      } catch (err) {
        w.submitting = false;
        w.error = err.message;
        renderBookingWizard();
      }
    });
  }

  // ─── Digital E-Ticket Modal ───────────────────────────────────────
  function openTicketModal(booking) {
    const body = $('ticket-modal-body');
    const qr = generateQrSvg(`${booking.reference}|${booking.raceId}|${booking.seats.join(',')}`);
    const isCancelled = booking.status === 'CANCELLED';

    body.innerHTML = `
      <div class="eticket" style="${isCancelled ? 'border-color:#ff5449;opacity:.8;' : ''}">
        <div class="eticket-main">
          <div class="eticket-badge">
            <span class="pulse-dot" style="${isCancelled ? 'background:#ff5449;box-shadow:none;' : ''}"></span>
            <span>${isCancelled ? 'CANCELLED PASS' : 'CONFIRMED // OFFICIAL ENTRY'}</span>
          </div>
          <div class="eticket-race">${esc(booking.raceName)}</div>
          <div class="eticket-circuit">${esc(booking.city)} · ${esc(booking.circuit)}</div>

          <div class="eticket-grid">
            <div class="eticket-field"><span>Date</span><strong>${esc(booking.dateLabel)}</strong></div>
            <div class="eticket-field"><span>Pass Type</span><strong>${esc(booking.passLabel)}</strong></div>
            <div class="eticket-field"><span>Tier</span><strong>${esc(booking.tierName)}</strong></div>
            <div class="eticket-field"><span>Seat(s)</span><strong>${esc((booking.seats || []).join(', '))}</strong></div>
            <div class="eticket-field"><span>Ticket Holder</span><strong>${esc(booking.holderName)}</strong></div>
            <div class="eticket-field"><span>Total Paid</span><strong>${money(booking.total)} (${esc(booking.payment?.brand || 'Demo')} · ${esc(booking.payment?.last4 || '')})</strong></div>
          </div>

          ${(booking.addOns && booking.addOns.length) ? `<div style="font-family:var(--font-mono);font-size:.66rem;color:#56fae5;">ADD-ONS: ${booking.addOns.map((a) => esc(a.label)).join(' · ')}</div>` : ''}
        </div>
        <div class="eticket-stub">
          <div class="eticket-qr">${qr}</div>
          <div class="eticket-ref">${esc(booking.reference)}</div>
          <div style="font-family:var(--font-mono);font-size:.6rem;color:#8f9ea6;">SCAN AT CIRCUIT GATE</div>
        </div>
      </div>

      <div class="ticket-actions" style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.75rem;margin-top:1.25rem;">
        <div style="display:flex;gap:.6rem;flex-wrap:wrap;">
          <button type="button" class="book-btn" id="btn-print-ticket">Print / Save PDF</button>
          <button type="button" class="btn-secondary-dark" id="btn-copy-ref">Copy Ref</button>
        </div>
        <button type="button" class="btn-secondary-dark" id="btn-ticket-view-all">View My Bookings</button>
      </div>
    `;

    $('btn-print-ticket').addEventListener('click', () => window.print());
    $('btn-copy-ref').addEventListener('click', () => {
      navigator.clipboard?.writeText(booking.reference).then(
        () => toast(`Copied ${booking.reference}`),
        () => toast(`Booking Ref: ${booking.reference}`)
      );
    });
    $('btn-ticket-view-all').addEventListener('click', () => {
      closeModal('modal-ticket');
      openBookingsModal();
    });

    openModal('modal-ticket');
  }

  // ─── My Bookings Dashboard Modal ──────────────────────────────────
  async function openBookingsModal() {
    if (!state.user) {
      openAuthModal('login');
      return;
    }
    state.confirmCancelId = null;
    $('bookings-modal-body').innerHTML = `<div style="text-align:center;padding:2rem;color:#98a6af;font-family:var(--font-mono);font-size:.8rem;">Loading your bookings…</div>`;
    openModal('modal-bookings');

    try {
      const data = await api('/api/bookings');
      state.bookingsList = data.bookings || [];
      renderBookingsModal();
    } catch (err) {
      $('bookings-modal-body').innerHTML = `<div class="form-error">${esc(err.message)}</div>`;
    }
  }

  function renderBookingsModal() {
    const body = $('bookings-modal-body');
    const tabs = `
      <div class="seg-tabs is-three">
        <button type="button" class="seg-tab ${state.bookingsTab === 'upcoming' ? 'is-active' : ''}" data-btab="upcoming">Confirmed</button>
        <button type="button" class="seg-tab ${state.bookingsTab === 'cancelled' ? 'is-active' : ''}" data-btab="cancelled">Cancelled</button>
        <button type="button" class="seg-tab ${state.bookingsTab === 'all' ? 'is-active' : ''}" data-btab="all">All Orders</button>
      </div>
    `;

    const filtered = state.bookingsList.filter((b) => {
      if (state.bookingsTab === 'upcoming') return b.status === 'CONFIRMED';
      if (state.bookingsTab === 'cancelled') return b.status === 'CANCELLED';
      return true;
    });

    const listHtml = filtered.length === 0
      ? `<div style="text-align:center;padding:2.5rem;border:1px dashed #2a3230;border-radius:8px;color:#98a6af;">No bookings in this tab yet. Explore the 2026 race calendar to reserve your seats!</div>`
      : `<div class="form-grid" style="gap:.85rem;">${filtered.map((b) => {
          const cancelled = b.status === 'CANCELLED';
          const confirming = state.confirmCancelId === b.id;
          return `
            <div class="booking-card ${cancelled ? 'is-cancelled' : ''}">
              <div class="booking-card-top">
                <div>
                  <span class="booking-ref">${esc(b.reference)}</span>
                  <div style="font-family:'Space Grotesk',sans-serif;font-size:1.15rem;font-weight:700;color:#fff;">${esc(b.raceName)}</div>
                  <div style="font-size:.78rem;color:#98a6af;">${esc(b.circuit)} · ${esc(b.dateLabel)}</div>
                </div>
                <span class="status-pill ${cancelled ? 'status-limited' : 'status-available'}">${esc(b.status)}</span>
              </div>
              <div class="booking-meta-grid">
                <div><span>Tier</span><strong>${esc(b.tierName)}</strong></div>
                <div><span>Pass</span><strong>${esc(b.passLabel)}</strong></div>
                <div><span>Seat(s)</span><strong>${esc((b.seats || []).join(', '))}</strong></div>
                <div><span>Total</span><strong>${money(b.total)}</strong></div>
              </div>
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:.65rem;">
                <button type="button" class="btn-secondary-dark" data-view-ticket="${esc(b.id)}">View E-Ticket &amp; QR</button>
                ${!cancelled ? (confirming
                  ? `<div style="display:flex;gap:.5rem;align-items:center;">
                      <span style="font-size:.76rem;color:#ff9c95;">Release seats &amp; cancel?</span>
                      <button type="button" class="btn-danger-outline" data-cancel-yes="${esc(b.id)}">Confirm Cancel</button>
                      <button type="button" class="link-btn" data-cancel-no="1">Keep</button>
                    </div>`
                  : `<button type="button" class="btn-danger-outline" data-cancel-ask="${esc(b.id)}">Cancel Booking</button>`) : ''}
              </div>
            </div>
          `;
        }).join('')}</div>`;

    body.innerHTML = tabs + listHtml;

    body.querySelectorAll('[data-btab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bookingsTab = btn.dataset.btab;
        renderBookingsModal();
      });
    });
    body.querySelectorAll('[data-view-ticket]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const b = state.bookingsList.find((x) => x.id === btn.dataset.viewTicket);
        if (b) { closeModal('modal-bookings'); openTicketModal(b); }
      });
    });
    body.querySelectorAll('[data-cancel-ask]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.confirmCancelId = btn.dataset.cancelAsk;
        renderBookingsModal();
      });
    });
    body.querySelectorAll('[data-cancel-no]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.confirmCancelId = null;
        renderBookingsModal();
      });
    });
    body.querySelectorAll('[data-cancel-yes]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        try {
          const res = await api(`/api/bookings/${encodeURIComponent(btn.dataset.cancelYes)}/cancel`, { method: 'POST' });
          const idx = state.bookingsList.findIndex((x) => x.id === res.booking.id);
          if (idx >= 0) state.bookingsList[idx] = res.booking;
          state.activeBookings = res.activeBookings;
          state.confirmCancelId = null;
          renderAuthSlot();
          renderBookingsModal();
          // Refresh live race inventory so released seats immediately reappear
          const raceData = await api('/api/races');
          state.races = raceData.races;
          renderRaces();
          toast('Booking cancelled. Reserved seats have been released.');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  }

  // ─── Profile & Security Modal ─────────────────────────────────────
  function openProfileModal(errMsg = '', okMsg = '') {
    if (!state.user) { openAuthModal('login'); return; }
    const u = state.user;
    $('profile-modal-body').innerHTML = `
      ${errMsg ? `<div class="form-error">${esc(errMsg)}</div>` : ''}
      ${okMsg ? `<div class="form-info">${esc(okMsg)}</div>` : ''}
      <form id="form-profile" class="form-grid" style="padding-bottom:1.25rem;border-bottom:1px solid #242b29;margin-bottom:1.25rem;">
        <div class="field-label" style="margin:0;color:#00d2be;">Profile Details</div>
        <div>
          <label class="field-label" for="prof-name">Full Name</label>
          <input type="text" id="prof-name" class="bo-input" required value="${esc(u.name)}" />
        </div>
        <div class="form-row-2">
          <div>
            <label class="field-label" for="prof-phone">Phone</label>
            <input type="tel" id="prof-phone" class="bo-input" value="${esc(u.phone || '')}" />
          </div>
          <div>
            <label class="field-label" for="prof-country">Country</label>
            <input type="text" id="prof-country" class="bo-input" value="${esc(u.country || '')}" />
          </div>
        </div>
        <div>
          <label class="field-label" for="prof-driver">Favorite Driver</label>
          <select id="prof-driver" class="bo-input">
            <option value="George Russell #63" ${u.favoriteDriver === 'George Russell #63' ? 'selected' : ''}>George Russell #63</option>
            <option value="Kimi Antonelli #12" ${u.favoriteDriver === 'Kimi Antonelli #12' ? 'selected' : ''}>Kimi Antonelli #12</option>
          </select>
        </div>
        <button type="submit" class="book-btn">Save Profile</button>
      </form>

      <form id="form-change-pw" class="form-grid">
        <div class="field-label" style="margin:0;color:#00d2be;">Change Password</div>
        <div>
          <label class="field-label" for="cpw-old">Current Password</label>
          <input type="password" id="cpw-old" class="bo-input" required />
        </div>
        <div>
          <label class="field-label" for="cpw-new">New Password (8+ chars)</label>
          <input type="password" id="cpw-new" class="bo-input" required minlength="8" />
        </div>
        <button type="submit" class="btn-secondary-dark">Update Password</button>
      </form>
    `;

    $('form-profile').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/profile', {
          method: 'POST',
          body: {
            name: $('prof-name').value.trim(),
            phone: $('prof-phone').value.trim(),
            country: $('prof-country').value.trim(),
            favoriteDriver: $('prof-driver').value
          }
        });
        state.user = res.user;
        renderAuthSlot();
        openProfileModal('', 'Profile updated successfully.');
      } catch (err) {
        openProfileModal(err.message);
      }
    });

    $('form-change-pw').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/auth/password', {
          method: 'POST',
          body: { currentPassword: $('cpw-old').value, newPassword: $('cpw-new').value }
        });
        openProfileModal('', 'Password changed. Other active sessions were signed out.');
      } catch (err) {
        openProfileModal(err.message);
      }
    });

    openModal('modal-profile');
  }

  // ─── Initialize ───────────────────────────────────────────────────
  async function init() {
    bindCalendarControls();
    $('hero-cta-auth')?.addEventListener('click', () => {
      if (state.user) openBookingsModal();
      else openAuthModal('login');
    });
    renderAuthSlot();

    try {
      const [me, catalog] = await Promise.all([
        api('/api/auth/me'),
        api('/api/races')
      ]);
      state.user = me.user;
      state.activeBookings = me.activeBookings || 0;
      state.races = catalog.races || [];
      state.addOns = catalog.addOns || [];
      state.passes = catalog.passes || [];
      renderAuthSlot();
      renderRaces();
    } catch (err) {
      toast('Could not connect to the booking API.', true);
    }
  }

  init();
})();
