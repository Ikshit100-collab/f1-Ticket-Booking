// =============================================================================
// Silver Arrow — Modular Homepage Discovery & Interactive Features (Items 1–21)
// All race, pricing, inventory, popularity, session, circuit, alert & FAQ data
// comes directly from Supabase (zero hardcoded live prices or fake hype).
// =============================================================================
(() => {
  'use strict';

  const U = () => window.SA_UTILS;
  const RECENT_KEY = 'sa_recently_viewed_races_v1';

  // Indicative display conversion rates only. Server checkout always bills in authoritative DB USD.
  const CURRENCIES = {
    USD: { symbol: '$', rate: 1, label: 'USD (Authoritative)' },
    EUR: { symbol: '€', rate: 0.92, label: 'EUR (Est.)' },
    GBP: { symbol: '£', rate: 0.79, label: 'GBP (Est.)' },
    INR: { symbol: '₹', rate: 84.0, label: 'INR (Est.)' }
  };

  // Approximate geographic coordinates for inline stylized SVG map projection (lon/lat)
  const CIRCUIT_COORDS = {
    'albert-park':     { lon: 144.97, lat: -37.85 },
    'suzuka':          { lon: 136.54, lat: 34.84 },
    'miami-autodrome': { lon: -80.24, lat: 25.96 },
    'monaco':          { lon: 7.42,   lat: 43.73 },
    'silverstone':     { lon: -1.02,  lat: 52.07 },
    'monza':           { lon: 9.28,   lat: 45.62 },
    'marina-bay':      { lon: 103.86, lat: 1.29 },
    'cota':            { lon: -97.64, lat: 30.13 },
    'yas-marina':      { lon: 54.60,  lat: 24.47 }
  };

  // Simplified stylized world continent outlines in 1000x500 equirectangular viewBox
  const MAP_CONTINENTS_PATH =
    'M80,75 L255,60 L295,120 L265,175 L220,210 L215,245 L185,240 L165,200 L115,160 Z ' + // North America
    'M230,255 L295,260 L330,320 L295,415 L255,455 L235,380 L215,305 Z ' + // South America
    'M450,75 L545,65 L565,130 L515,155 L465,150 L440,120 Z ' + // Europe
    'M455,165 L545,165 L585,245 L550,355 L505,365 L475,270 L445,220 Z ' + // Africa
    'M565,65 L840,70 L895,145 L845,235 L760,260 L675,250 L610,205 L565,155 Z ' + // Asia
    'M790,325 L895,320 L915,395 L845,420 L785,385 Z'; // Australia

  const homeState = {
    currency: 'USD',
    tzMode: 'event', // 'event' | 'local' | 'utc'
    compareIds: [],
    selectedMapRaceId: null,
    explorerRaceId: null,
    popularity: {},
    circuits: {},
    faqs: [],
    faqQuery: '',
    calcRaceId: null,
    calcTierId: 'grandstand',
    calcPassId: '3day',
    calcQty: 2,
    calcAddOns: [],
    calcPromoCode: '',
    calcPromoInfo: null,
    calcPromoError: '',
    priceAlerts: [],
    loadedOnce: false
  };

  const $ = (id) => document.getElementById(id);
  const esc = (s) => U().esc(s);

  function fmtMoney(usdAmount) {
    const cur = CURRENCIES[homeState.currency] || CURRENCIES.USD;
    const converted = Number(usdAmount || 0) * cur.rate;
    try {
      return new Intl.NumberFormat(homeState.currency === 'INR' ? 'en-IN' : 'en-US', {
        style: 'currency',
        currency: homeState.currency,
        maximumFractionDigits: 0
      }).format(converted);
    } catch {
      return `${cur.symbol}${Math.round(converted).toLocaleString('en-US')}`;
    }
  }

  function resolveTz(race) {
    if (homeState.tzMode === 'utc') return 'UTC';
    if (homeState.tzMode === 'local') return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    return race?.timezone || 'UTC';
  }

  function projectLonLat(lon, lat) {
    const x = ((lon + 180) / 360) * 1000;
    const y = ((90 - lat) / 180) * 500;
    return { x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
  }

  function readRecent() {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(raw) ? raw.slice(0, 6) : [];
    } catch { return []; }
  }

  function recordRecent(raceId) {
    if (!raceId) return;
    try {
      const next = [raceId, ...readRecent().filter((id) => id !== raceId)].slice(0, 6);
      localStorage.setItem(RECENT_KEY, JSON.stringify(next));
      renderRecentlyViewed();
    } catch {}
  }

  function getApi() { return window.SA_HOME_API || null; }

  async function loadSupplementalData() {
    const api = getApi();
    if (!api || !api.sb) return;
    const sb = api.sb;
    try {
      const [popRes, cirRes, faqRes] = await Promise.all([
        sb.rpc('get_race_popularity'),
        sb.from('circuits').select('*'),
        sb.from('faqs').select('*').eq('is_published', true).order('sort_order', { ascending: true })
      ]);
      if (Array.isArray(popRes.data)) {
        const map = {};
        popRes.data.forEach((row) => { map[row.race_id] = row; });
        homeState.popularity = map;
      }
      if (Array.isArray(cirRes.data)) {
        const cmap = {};
        cirRes.data.forEach((c) => { cmap[c.id] = c; });
        homeState.circuits = cmap;
      }
      if (Array.isArray(faqRes.data)) homeState.faqs = faqRes.data;
    } catch {}

    await loadUserAlerts();
    homeState.loadedOnce = true;
  }

  async function loadUserAlerts() {
    const api = getApi();
    if (!api?.sb || !api.getUser()) { homeState.priceAlerts = []; return; }
    try {
      const { data } = await api.sb.from('price_alerts').select('*').eq('user_id', api.getUser().id).order('created_at', { ascending: false });
      homeState.priceAlerts = Array.isArray(data) ? data : [];
    } catch {
      homeState.priceAlerts = [];
    }
  }

  // ─── #4 Featured Carousel ───────────────────────────────────────────
  function renderCarousel() {
    const el = $('sa-carousel-section');
    const api = getApi();
    if (!el || !api) return;
    const races = api.getRaces();
    if (!races.length) { el.innerHTML = ''; return; }

    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">FEATURED // SEASON LINEUP</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Explore Grand Prix Weekends</h3>
        </div>
        <div class="carousel-controls">
          <button type="button" class="carousel-btn" id="car-prev" aria-label="Scroll left">←</button>
          <button type="button" class="carousel-btn" id="car-next" aria-label="Scroll right">→</button>
        </div>
      </div>
      <div class="race-carousel" id="sa-race-carousel">
        ${races.map((r) => {
          const pop = homeState.popularity[r.id];
          const confirmed = Number(pop?.confirmed_bookings || 0);
          const holds = Number(pop?.active_holds || 0);
          const popText = confirmed > 0 ? `${confirmed} booked` : (holds > 0 ? `${holds} held now` : 'New listing');
          return `
            <article class="carousel-card">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;margin-bottom:.45rem;">
                  <span class="race-round">${r.seasonYear} · RND ${String(r.round).padStart(2, '0')}</span>
                  <span class="pop-badge ${confirmed > 0 || holds > 0 ? '' : 'is-neutral'}">${esc(popText)}</span>
                </div>
                <h4 class="race-name" style="font-size:1.15rem;">${esc(r.name)}</h4>
                <p class="race-circuit">${esc(r.city)}, ${esc(r.country)} · ${esc(r.dateLabel)}</p>
                <div class="race-chips">
                  <span class="race-chip">${esc(r.tiers.length)} Tiers</span>
                  <span class="race-chip">${esc(r.totalAvailable)} left</span>
                  <span class="race-chip">${esc(resolveTz(r))}</span>
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;gap:.5rem;">
                <div>
                  <span class="race-price-label">From</span>
                  <strong style="font-family:'Space Grotesk',sans-serif;font-size:1.2rem;color:#00d2be;">${fmtMoney(r.fromPrice)}</strong>
                </div>
                <div style="display:flex;gap:.4rem;">
                  <button type="button" class="btn-secondary-dark" style="padding:.48rem .65rem;font-size:.66rem;" data-hf-detail="${esc(r.id)}">Details</button>
                  <button type="button" class="book-btn" style="padding:.48rem .75rem;font-size:.66rem;" data-hf-book="${esc(r.id)}">Book</button>
                </div>
              </div>
            </article>`;
        }).join('')}
      </div>
    `;

    const track = $('sa-race-carousel');
    $('car-prev')?.addEventListener('click', () => track?.scrollBy({ left: -360, behavior: 'smooth' }));
    $('car-next')?.addEventListener('click', () => track?.scrollBy({ left: 360, behavior: 'smooth' }));
    bindCommonActions(el);
  }

  // ─── #3 Interactive World Map ───────────────────────────────────────
  function renderWorldMap() {
    const el = $('sa-world-map-section');
    const api = getApi();
    if (!el || !api) return;
    const races = api.getRaces();
    if (!races.length) { el.innerHTML = ''; return; }

    if (!homeState.selectedMapRaceId || !races.some((r) => r.id === homeState.selectedMapRaceId)) {
      homeState.selectedMapRaceId = races[0].id;
    }
    const active = races.find((r) => r.id === homeState.selectedMapRaceId);

    const pins = races.map((r) => {
      const coord = CIRCUIT_COORDS[r.circuitId] || CIRCUIT_COORDS[r.id.replace(/-\d{4}$/, '')] || { lon: 10, lat: 42 };
      const pt = projectLonLat(coord.lon, coord.lat);
      const isAct = r.id === active.id;
      return `
        <g class="map-pin ${isAct ? 'is-active' : ''}" data-map-race="${esc(r.id)}" tabindex="0" role="button" aria-label="${esc(r.name)} (${esc(r.city)})">
          <circle class="pin-pulse" cx="${pt.x}" cy="${pt.y}" r="${isAct ? 14 : 9}"></circle>
          <circle class="pin-dot" cx="${pt.x}" cy="${pt.y}" r="${isAct ? 6.5 : 5}"></circle>
          ${isAct ? `<text x="${pt.x}" y="${pt.y - 16}" text-anchor="middle" fill="#fff" font-size="11" font-family="JetBrains Mono, monospace">${esc(r.city.toUpperCase())}</text>` : ''}
        </g>`;
    }).join('');

    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">GLOBAL CALENDAR // INTERACTIVE MAP</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Grand Prix Locations</h3>
        </div>
        <span class="prefs-note">Stylized illustrative projection · Click any pin to inspect</span>
      </div>
      <div class="world-map-wrap">
        <svg viewBox="0 0 1000 500" class="world-map-svg" role="img" aria-label="Interactive Grand Prix world map">
          <defs>
            <pattern id="mapGrid" width="50" height="50" patternUnits="userSpaceOnUse">
              <path d="M 50 0 L 0 0 0 50" fill="none" stroke="rgba(255,255,255,0.04)" stroke-width="1"/>
            </pattern>
          </defs>
          <rect width="1000" height="500" fill="url(#mapGrid)"/>
          <path d="${MAP_CONTINENTS_PATH}" fill="#141c20" stroke="rgba(0,210,190,0.22)" stroke-width="1.2"/>
          ${pins}
        </svg>
        <div class="map-info-bar">
          <div>
            <span class="race-round">${active.seasonYear} · RND ${String(active.round).padStart(2, '0')} · ${esc(active.dateLabel)}</span>
            <div style="font-family:'Space Grotesk',sans-serif;font-size:1.25rem;font-weight:700;color:#fff;">${esc(active.name)}</div>
            <div style="font-size:.82rem;color:#9eb0b9;">${esc(active.city)}, ${esc(active.country)} · ${esc(active.circuit)} · ${active.totalAvailable} seats left</div>
          </div>
          <div style="display:flex;gap:.55rem;flex-wrap:wrap;align-items:center;">
            <strong style="font-family:var(--font-mono);color:#00d2be;font-size:1rem;">From ${fmtMoney(active.fromPrice)}</strong>
            <button type="button" class="btn-secondary-dark" data-hf-detail="${esc(active.id)}">Details &amp; Travel</button>
            <button type="button" class="book-btn" data-hf-book="${esc(active.id)}">Book →</button>
          </div>
        </div>
      </div>
    `;

    el.querySelectorAll('[data-map-race]').forEach((pin) => {
      const select = () => { homeState.selectedMapRaceId = pin.dataset.mapRace; renderWorldMap(); };
      pin.addEventListener('click', select);
      pin.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); } });
    });
    bindCommonActions(el);
  }

  // ─── #13 Recently Viewed Strip ──────────────────────────────────────
  function renderRecentlyViewed() {
    const el = $('sa-recent-strip');
    const api = getApi();
    if (!el || !api) return;
    const ids = readRecent();
    const races = ids.map((id) => api.getRaces().find((r) => r.id === id)).filter(Boolean);
    if (!races.length) { el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<span class="prefs-label">Recently Viewed:</span>` +
      races.map((r) => `<button type="button" class="recent-chip" data-hf-detail="${esc(r.id)}">${esc(r.name)} (${esc(r.city)})</button>`).join('');
    bindCommonActions(el);
  }

  // ─── #7 Ticket Comparison & #10 Hospitality Showcase ────────────────
  function renderTicketComparisonAndHospitality() {
    const el = $('sa-tiers-section');
    const api = getApi();
    if (!el || !api) return;
    const races = api.getRaces();
    if (!races.length) { el.innerHTML = ''; return; }

    const tierIds = ['ga', 'grandstand', 'platinum', 'vip'];
    const summaries = tierIds.map((tid) => {
      const found = [];
      races.forEach((r) => {
        const t = r.tiers.find((x) => x.id === tid);
        if (t) found.push(t);
      });
      if (!found.length) return null;
      const min = Math.min(...found.map((t) => t.price));
      const max = Math.max(...found.map((t) => t.price));
      const avail = found.reduce((s, t) => s + t.remaining, 0);
      return {
        id: tid,
        name: found[0].name,
        reserved: found[0].reserved,
        perks: found[0].perks || [],
        min, max, avail
      };
    }).filter(Boolean);

    const vip = summaries.find((s) => s.id === 'vip');

    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">TICKETS // TIER COMPARISON</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Compare Ticket Packages</h3>
        </div>
        <span class="prefs-note">Calculated live from Supabase inventory (${esc(homeState.currency)})</span>
      </div>
      <div class="compare-tier-grid">
        ${summaries.map((s) => `
          <div class="tier-showcase-card ${s.id === 'vip' ? 'is-vip' : (s.id === 'platinum' ? 'is-highlight' : '')}">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <span class="mini-tag">${s.reserved ? 'Reserved Seat*' : 'Open Access'}</span>
              <span class="prefs-note">${s.avail} total left</span>
            </div>
            <h4 style="font-family:'Space Grotesk',sans-serif;font-size:1.2rem;font-weight:700;color:#fff;">${esc(s.name)}</h4>
            <div style="font-family:var(--font-mono);font-size:1.15rem;color:#00d2be;font-weight:700;">
              ${fmtMoney(s.min)} – ${fmtMoney(s.max)}
            </div>
            <ul class="tier-perks">${s.perks.map((p) => `<li>${esc(p)}</li>`).join('')}</ul>
            <a href="#calendar" class="btn-secondary-dark" style="text-align:center;margin-top:auto;">Filter ${esc(s.name.split(' ')[0])}</a>
          </div>
        `).join('')}
      </div>
      ${vip ? `
      <div class="featured-banner" style="margin-top:1.25rem;border-color:rgba(225,29,72,0.45);">
        <div>
          <div class="featured-eyebrow" style="color:#fda4af;"><span class="pulse-dot" style="background:#e11d48;box-shadow:0 0 10px #e11d48;"></span><span>HOSPITALITY SHOWCASE · INDEPENDENT PACKAGE</span></div>
          <h4 class="featured-title">${esc(vip.name)}</h4>
          <p class="featured-sub">3-day packages from ${fmtMoney(vip.min)} · ${vip.avail} total seats across catalogue. Inclusions are verified per event and independently curated (not official F1 Paddock Club).</p>
        </div>
        <a href="#calendar" class="book-btn">Browse Availability →</a>
      </div>` : ''}
    `;
  }

  // ─── #8 Circuit Explorer, #9 Timetable & #18 Destination Guides ─────
  async function renderCircuitExplorer() {
    const el = $('sa-explorer-section');
    const api = getApi();
    if (!el || !api) return;
    const races = api.getRaces();
    if (!races.length) { el.innerHTML = ''; return; }

    if (!homeState.explorerRaceId || !races.some((r) => r.id === homeState.explorerRaceId)) {
      homeState.explorerRaceId = races[0].id;
    }
    const race = races.find((r) => r.id === homeState.explorerRaceId);
    const circuit = homeState.circuits[race.circuitId] || null;

    let sessions = [];
    try {
      const { data } = await api.sb.from('race_sessions').select('*').eq('race_id', race.id).order('starts_at', { ascending: true });
      sessions = Array.isArray(data) ? data : [];
    } catch {}

    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">CIRCUITS // EXPLORER, TIMETABLE &amp; TRAVEL</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Circuit &amp; Weekend Guide</h3>
        </div>
        <select id="exp-race-select" class="bo-select" aria-label="Select circuit to explore">
          ${races.map((r) => `<option value="${esc(r.id)}" ${r.id === race.id ? 'selected' : ''}>${esc(r.name)} — ${esc(r.circuit)}</option>`).join('')}
        </select>
      </div>
      <div class="explorer-grid">
        <div class="sa-panel">
          <div class="field-label" style="color:#00d2be;">Circuit &amp; Seating Overview (Illustrative Inventory)</div>
          <h4 style="font-family:'Space Grotesk',sans-serif;font-size:1.35rem;font-weight:700;color:#fff;margin-bottom:.25rem;">${esc(race.circuit)}</h4>
          <p style="font-size:.82rem;color:#9eb0b9;margin-bottom:1rem;">${esc(race.city)}, ${esc(race.country)} · ${esc(race.length)} · ${race.laps} Laps · Time zone: ${esc(resolveTz(race))}</p>
          <div class="table-wrap" style="margin-bottom:1rem;">
            <table class="sa-table">
              <thead><tr><th>Zone / Category</th><th>3-Day Price</th><th>Remaining</th></tr></thead>
              <tbody>${race.tiers.map((t) => `<tr><td>${esc(t.name)}</td><td>${fmtMoney(t.price)}</td><td>${t.remaining} / ${t.capacity}</td></tr>`).join('')}</tbody>
            </table>
          </div>
          <div class="field-label" style="color:#00d2be;">Weekend Timetable (${esc(resolveTz(race))})</div>
          ${sessions.length
            ? `<div class="session-list">${sessions.map((s) => `<div class="session-row"><span class="session-type">${esc(s.label || s.session_type)}</span><span class="session-time">${U().formatDateTime(s.starts_at, resolveTz(race))}</span><span class="status-pill ${U().statusBadgeClass(s.status)}">${esc(s.status)}</span></div>`).join('')}</div>`
            : `<div class="form-info" style="margin:0;">Official Practice, Qualifying, Sprint, and Race session times have not been imported for this event yet. Verify weekend schedule before booking travel.</div>`}
        </div>
        <div class="sa-panel">
          <div class="field-label" style="color:#00d2be;">Destination, Hotels &amp; Transport</div>
          ${circuit
            ? `<div class="form-grid" style="gap:.85rem;">
                 <div><span class="prefs-label">Nearest Airport(s)</span><p style="font-size:.84rem;color:#d6e2e7;margin-top:.2rem;">${esc(circuit.airport_info)}</p></div>
                 <div><span class="prefs-label">Public Transport</span><p style="font-size:.84rem;color:#d6e2e7;margin-top:.2rem;">${esc(circuit.transport_info)}</p></div>
                 <div><span class="prefs-label">Parking</span><p style="font-size:.84rem;color:#d6e2e7;margin-top:.2rem;">${esc(circuit.parking_info)}</p></div>
                 <div><span class="prefs-label">Travel &amp; Stay Guidance</span><p style="font-size:.84rem;color:#d6e2e7;margin-top:.2rem;">${esc(circuit.travel_guidance)}</p></div>
                 <p class="prefs-note">Silver Arrow does not sell flights, parking permits, or hotel rooms.</p>
               </div>`
            : `<div class="empty-box">Verified destination guidance not yet attached for this circuit.</div>`}
          <div style="display:flex;gap:.55rem;flex-wrap:wrap;margin-top:1.1rem;">
            <button type="button" class="book-btn" data-hf-book="${esc(race.id)}">Reserve Seats →</button>
            <button type="button" class="btn-secondary-dark" data-hf-alert="${esc(race.id)}">Set Price Alert</button>
          </div>
        </div>
      </div>
    `;

    $('exp-race-select')?.addEventListener('change', (e) => {
      homeState.explorerRaceId = e.target.value;
      renderCircuitExplorer();
    });
    bindCommonActions(el);
  }

  // ─── #16 Transparent Pricing Calculator ─────────────────────────────
  function renderPricingCalculator() {
    const el = $('sa-calculator-section');
    const api = getApi();
    if (!el || !api) return;
    const races = api.getRaces();
    if (!races.length) { el.innerHTML = ''; return; }

    if (!homeState.calcRaceId || !races.some((r) => r.id === homeState.calcRaceId)) {
      homeState.calcRaceId = races[0].id;
    }
    const race = races.find((r) => r.id === homeState.calcRaceId);
    const tier = race.tiers.find((t) => t.id === homeState.calcTierId) || race.tiers[0];
    homeState.calcTierId = tier.id;
    const passFactors = { '3day': 1.0, sun: 0.72, sat: 0.45 };
    const unitUsd = Math.round(tier.price * (passFactors[homeState.calcPassId] || 1));
    const ticketSub = unitUsd * homeState.calcQty;
    const addOnDefs = [
      { id: 'pitwalk', label: 'Pit-Lane Walk Access', price: 85 },
      { id: 'shuttle', label: 'Circuit Shuttle Pass', price: 45 },
      { id: 'merch',   label: 'Team Cap Bundle', price: 55 }
    ];
    const addOnTotal = homeState.calcAddOns.reduce((s, id) => {
      const a = addOnDefs.find((x) => x.id === id);
      return s + (a ? a.price * homeState.calcQty : 0);
    }, 0);
    const subtotal = ticketSub + addOnTotal;
    const discount = (homeState.calcPromoInfo && ticketSub >= homeState.calcPromoInfo.minSubtotal)
      ? (homeState.calcPromoInfo.type === 'percent' ? Math.round(ticketSub * (homeState.calcPromoInfo.value / 100)) : Math.min(ticketSub, homeState.calcPromoInfo.value))
      : 0;
    const serviceFee = Math.round(Math.max(0, subtotal - discount) * 0.05);
    const totalUsd = Math.max(0, subtotal - discount) + serviceFee;

    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">TRANSPARENCY // PRICING CALCULATOR</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Estimate Your Weekend Cost</h3>
        </div>
        <span class="prefs-note">Authoritative total is always recalculated server-side in USD</span>
      </div>
      <div class="sa-panel calc-grid">
        <div class="form-grid" style="gap:.85rem;">
          <div class="form-row-2">
            <div>
              <label class="field-label" for="calc-race">Grand Prix</label>
              <select id="calc-race" class="bo-input">${races.map((r) => `<option value="${esc(r.id)}" ${r.id === race.id ? 'selected' : ''}>${esc(r.name)}</option>`).join('')}</select>
            </div>
            <div>
              <label class="field-label" for="calc-tier">Category</label>
              <select id="calc-tier" class="bo-input">${race.tiers.map((t) => `<option value="${esc(t.id)}" ${t.id === tier.id ? 'selected' : ''}>${esc(t.name)} (${fmtMoney(t.price)})</option>`).join('')}</select>
            </div>
          </div>
          <div class="form-row-2">
            <div>
              <label class="field-label" for="calc-pass">Pass Duration</label>
              <select id="calc-pass" class="bo-input">
                <option value="3day" ${homeState.calcPassId === '3day' ? 'selected' : ''}>3-Day Weekend (100%)</option>
                <option value="sun" ${homeState.calcPassId === 'sun' ? 'selected' : ''}>Race Day Sunday (72%)</option>
                <option value="sat" ${homeState.calcPassId === 'sat' ? 'selected' : ''}>Qualifying Saturday (45%)</option>
              </select>
            </div>
            <div>
              <label class="field-label" for="calc-qty">Tickets (1–8)</label>
              <input id="calc-qty" type="number" min="1" max="8" class="bo-input" value="${homeState.calcQty}" />
            </div>
          </div>
          <div>
            <span class="field-label">Optional Add-Ons (per ticket)</span>
            <div style="display:flex;flex-wrap:wrap;gap:.5rem;">
              ${addOnDefs.map((a) => `<label class="compare-chk-btn ${homeState.calcAddOns.includes(a.id) ? 'is-selected' : ''}" style="display:inline-flex;align-items:center;gap:.35rem;padding:.45rem .7rem;"><input type="checkbox" data-calc-addon="${a.id}" ${homeState.calcAddOns.includes(a.id) ? 'checked' : ''} /> ${esc(a.label)} (+${fmtMoney(a.price)})</label>`).join('')}
            </div>
          </div>
          <div>
            <label class="field-label" for="calc-promo">Promo Code (optional — checked against Supabase)</label>
            <div class="promo-inline">
              <input id="calc-promo" type="text" class="bo-input" value="${esc(homeState.calcPromoCode)}" placeholder="Active promo code" style="text-transform:uppercase;" />
              <button type="button" class="btn-secondary-dark" id="calc-apply-promo">Check</button>
            </div>
            ${homeState.calcPromoError ? `<div style="font-size:.74rem;color:#ff8e86;margin-top:.25rem;">${esc(homeState.calcPromoError)}</div>` : ''}
            ${homeState.calcPromoInfo ? `<div style="font-size:.74rem;color:#56fae5;margin-top:.25rem;">✓ ${esc(homeState.calcPromoInfo.code)} active</div>` : ''}
          </div>
        </div>
        <div class="calc-result-box">
          <div class="summary-title">Transparent Breakdown</div>
          <div class="sum-line"><span>Tickets (${fmtMoney(unitUsd)} × ${homeState.calcQty})</span><span>${fmtMoney(ticketSub)}</span></div>
          <div class="sum-line"><span>Add-Ons</span><span>${fmtMoney(addOnTotal)}</span></div>
          ${discount > 0 ? `<div class="sum-line is-discount"><span>Discount (${esc(homeState.calcPromoInfo.code)})</span><span>−${fmtMoney(discount)}</span></div>` : ''}
          <div class="sum-line"><span>Service Fee (5%)</span><span>${fmtMoney(serviceFee)}</span></div>
          <div class="sum-line"><span>Est. Taxes</span><span>$0 (calculated at invoicing if applicable)</span></div>
          <div class="sum-total"><span>Total (${esc(homeState.currency)})</span><strong>${fmtMoney(totalUsd)}</strong></div>
          ${homeState.currency !== 'USD' ? `<p class="prefs-note" style="margin-top:.45rem;">Authoritative USD total: $${totalUsd.toLocaleString('en-US')}. Displayed ${esc(homeState.currency)} rate is indicative.</p>` : ''}
          <button type="button" class="book-btn btn-full" style="margin-top:1rem;" data-hf-book="${esc(race.id)}">Start Booking →</button>
        </div>
      </div>
    `;

    $('calc-race')?.addEventListener('change', (e) => { homeState.calcRaceId = e.target.value; renderPricingCalculator(); });
    $('calc-tier')?.addEventListener('change', (e) => { homeState.calcTierId = e.target.value; renderPricingCalculator(); });
    $('calc-pass')?.addEventListener('change', (e) => { homeState.calcPassId = e.target.value; renderPricingCalculator(); });
    $('calc-qty')?.addEventListener('change', (e) => { homeState.calcQty = Math.min(8, Math.max(1, Number(e.target.value) || 1)); renderPricingCalculator(); });
    el.querySelectorAll('[data-calc-addon]').forEach((cb) => cb.addEventListener('change', () => {
      const id = cb.dataset.calcAddon;
      homeState.calcAddOns = cb.checked ? [...new Set([...homeState.calcAddOns, id])] : homeState.calcAddOns.filter((x) => x !== id);
      renderPricingCalculator();
    }));
    $('calc-promo')?.addEventListener('input', (e) => { homeState.calcPromoCode = e.target.value.toUpperCase(); });
    $('calc-apply-promo')?.addEventListener('click', async () => {
      const code = ($('calc-promo')?.value || '').trim().toUpperCase();
      homeState.calcPromoCode = code; homeState.calcPromoError = ''; homeState.calcPromoInfo = null;
      if (!code) return renderPricingCalculator();
      try {
        homeState.calcPromoInfo = await api.validatePromo(code, ticketSub, race.id, tier.id);
      } catch (err) {
        homeState.calcPromoError = err.message || 'Promo code invalid or inactive.';
      }
      renderPricingCalculator();
    });
    bindCommonActions(el);
  }

  // ─── #19 Editorial Circuit Guides & Weekend Prep ────────────────────
  function renderEditorial() {
    const el = $('sa-editorial-section');
    if (!el) return;
    el.innerHTML = `
      <div class="sa-section-head">
        <div>
          <span class="font-label text-label-sm text-primary uppercase">JOURNAL // RACE-WEEKEND GUIDES</span>
          <h3 class="font-display text-headline-lg text-on-surface uppercase">Before You Head to the Track</h3>
        </div>
        <span class="prefs-note">Licensed circuit photography not yet attached</span>
      </div>
      <div class="editorial-grid">
        <article class="editorial-card">
          <span class="editorial-tag">TICKETING</span>
          <h4 style="font-family:'Space Grotesk',sans-serif;font-weight:700;color:#fff;">How Atomic 10-Minute Seat Holds Protect You</h4>
          <p style="font-size:.82rem;color:#aebdc5;line-height:1.5;">Seats picked at checkout are locked inside PostgreSQL transactions so another buyer cannot claim them while you complete payment verification.</p>
        </article>
        <article class="editorial-card">
          <span class="editorial-tag">TRACKSIDE PREP</span>
          <h4 style="font-family:'Space Grotesk',sans-serif;font-weight:700;color:#fff;">Choosing Between GA, Grandstand &amp; Turn 1</h4>
          <p style="font-size:.82rem;color:#aebdc5;line-height:1.5;">General Admission gives flexible banking views, covered Grandstands offer guaranteed shaded seating, and Turn 1 zones overlook key braking action.</p>
        </article>
        <article class="editorial-card">
          <span class="editorial-tag">VERIFICATION</span>
          <h4 style="font-family:'Space Grotesk',sans-serif;font-weight:700;color:#fff;">Opaque QR Passes — Zero Personal Data Inside</h4>
          <p style="font-size:.82rem;color:#aebdc5;line-height:1.5;">Every confirmed seat receives a random verification token stored as a SHA-256 hash. Staff scan atomically to prevent duplicate gate entry.</p>
        </article>
      </div>
    `;
  }

  // ─── #12 Race Comparison Modal ──────────────────────────────────────
  function openCompareModal() {
    const api = getApi();
    if (!api) return;
    const races = homeState.compareIds.map((id) => api.getRaces().find((r) => r.id === id)).filter(Boolean);
    const body = $('compare-modal-body');
    if (!body) return;
    if (races.length < 2) {
      api.toast('Select 2 or 3 races to compare using the Compare buttons on race cards.', true);
      return;
    }
    body.innerHTML = `
      <div class="table-wrap">
        <table class="sa-table">
          <thead><tr><th>Metric</th>${races.map((r) => `<th>${esc(r.name)}</th>`).join('')}</tr></thead>
          <tbody>
            <tr><td>Season / Round</td>${races.map((r) => `<td>${r.seasonYear} · RND ${r.round}</td>`).join('')}</tr>
            <tr><td>Dates</td>${races.map((r) => `<td>${esc(r.dateLabel)}</td>`).join('')}</tr>
            <tr><td>Circuit</td>${races.map((r) => `<td>${esc(r.circuit)} (${esc(r.city)})</td>`).join('')}</tr>
            <tr><td>Length / Laps</td>${races.map((r) => `<td>${esc(r.length)} · ${r.laps} laps</td>`).join('')}</tr>
            <tr><td>Time Zone</td>${races.map((r) => `<td>${esc(resolveTz(r))}</td>`).join('')}</tr>
            <tr><td>3-Day Starting Price</td>${races.map((r) => `<td style="color:#00d2be;font-weight:700;">${fmtMoney(r.fromPrice)}</td>`).join('')}</tr>
            <tr><td>Seats Remaining</td>${races.map((r) => `<td>${r.totalAvailable}</td>`).join('')}</tr>
            <tr><td>Confirmed Bookings</td>${races.map((r) => `<td>${homeState.popularity[r.id]?.confirmed_bookings || 0}</td>`).join('')}</tr>
            <tr><td>Action</td>${races.map((r) => `<td><button type="button" class="book-btn" style="padding:.4rem .7rem;font-size:.66rem;" data-cmp-book="${esc(r.id)}">Book</button></td>`).join('')}</tr>
          </tbody>
        </table>
      </div>
      <div class="wizard-actions">
        <button type="button" class="btn-secondary-dark" id="cmp-clear-btn">Clear Selection</button>
        <button type="button" class="btn-secondary-dark" data-close-modal="modal-compare">Close</button>
      </div>
    `;
    body.querySelectorAll('[data-cmp-book]').forEach((b) => b.addEventListener('click', () => { api.closeModal('modal-compare'); api.openBooking(b.dataset.cmpBook); }));
    $('cmp-clear-btn')?.addEventListener('click', () => { homeState.compareIds = []; syncStickyBar(); api.closeModal('modal-compare'); api.rerenderRaces(); });
    api.openModal('modal-compare');
  }

  // ─── #14 Price Alerts & Race Reminders Modal ────────────────────────
  async function openPriceAlertModal(raceId) {
    const api = getApi();
    if (!api) return;
    if (!api.getUser()) { api.openAuth('login'); return; }
    await loadUserAlerts();
    const race = api.getRaces().find((r) => r.id === raceId) || api.getRaces()[0];
    const body = $('alerts-modal-body');
    if (!body || !race) return;

    const existingHtml = homeState.priceAlerts.length
      ? homeState.priceAlerts.map((a) => {
          const r = api.getRaces().find((x) => x.id === a.race_id);
          return `<div class="mini-row">
            <div><strong style="color:#fff;">${esc(r ? r.name : a.race_id)}</strong><div style="font-size:.72rem;color:#8f9ea6;">Tier: ${esc(a.tier_id)} · Target: $${esc(a.target_price)} · Reminder: ${a.remind_days_before}d before</div></div>
            <button type="button" class="btn-danger-outline" data-del-alert="${esc(a.id)}">Remove</button>
          </div>`;
        }).join('')
      : `<div class="empty-box">No active price alerts or race reminders yet.</div>`;

    body.innerHTML = `
      <form id="form-price-alert" class="form-grid" style="margin-bottom:1.1rem;">
        <div class="field-label" style="color:#00d2be;margin:0;">Create Price Alert &amp; Race Reminder</div>
        <select id="pa-race" class="bo-input">${api.getRaces().map((r) => `<option value="${esc(r.id)}" ${r.id === race.id ? 'selected' : ''}>${esc(r.name)} (from $${r.fromPrice})</option>`).join('')}</select>
        <div class="form-row-2">
          <select id="pa-tier" class="bo-input">
            <option value="ga">General Admission</option>
            <option value="grandstand">Trackside Grandstand</option>
            <option value="platinum">Turn 1 Platinum</option>
            <option value="vip">Hospitality Lounge</option>
          </select>
          <input type="number" id="pa-target" class="bo-input" min="1" required value="${Math.max(50, Math.round(race.fromPrice * 0.9))}" placeholder="Target USD price" />
        </div>
        <div class="form-row-2">
          <input type="number" id="pa-days" class="bo-input" min="1" max="60" value="7" placeholder="Remind days before race" />
          <button type="submit" class="book-btn">Save Alert</button>
        </div>
        <p class="prefs-note">Alerts are stored in Supabase. Automated email delivery activates when RESEND_API_KEY is configured.</p>
      </form>
      <div class="field-label">Your Saved Alerts</div>
      <div class="form-grid" style="gap:.5rem;">${existingHtml}</div>
    `;

    $('form-price-alert')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const { error } = await api.sb.from('price_alerts').upsert({
          user_id: api.getUser().id,
          race_id: $('pa-race').value,
          tier_id: $('pa-tier').value,
          target_price: Number($('pa-target').value),
          remind_days_before: Number($('pa-days').value) || 7,
          is_active: true
        }, { onConflict: 'user_id,race_id,tier_id' });
        if (error) throw error;
        api.toast('Price alert & race reminder saved!');
        openPriceAlertModal($('pa-race').value);
      } catch (err) {
        api.toast(err.message || 'Could not save alert.', true);
      }
    });
    body.querySelectorAll('[data-del-alert]').forEach((b) => b.addEventListener('click', async () => {
      await api.sb.from('price_alerts').delete().eq('id', b.dataset.delAlert);
      openPriceAlertModal(race.id);
    }));
    api.openModal('modal-alerts');
  }

  // ─── #15 Sticky Action Bar ──────────────────────────────────────────
  function syncStickyBar() {
    const bar = $('sa-sticky-bar');
    if (!bar) return;
    const count = homeState.compareIds.length;
    bar.classList.toggle('is-visible', count > 0);
    const info = $('sa-sticky-info');
    if (info) info.textContent = `${count} race${count === 1 ? '' : 's'} selected to compare (max 3)`;
    const cmpBtn = $('sa-sticky-compare');
    if (cmpBtn) cmpBtn.disabled = count < 2;
  }

  function toggleCompare(raceId) {
    const api = getApi();
    if (homeState.compareIds.includes(raceId)) {
      homeState.compareIds = homeState.compareIds.filter((id) => id !== raceId);
    } else if (homeState.compareIds.length >= 3) {
      api?.toast('You can compare up to 3 races at once.', true);
      return false;
    } else {
      homeState.compareIds.push(raceId);
    }
    syncStickyBar();
    return homeState.compareIds.includes(raceId);
  }

  // ─── #20 Support Assistant Widget (DB FAQs + Real Support Tickets) ──
  function renderAssistantBody() {
    const body = $('sa-assistant-body');
    const api = getApi();
    if (!body) return;
    const q = homeState.faqQuery.trim().toLowerCase();
    const list = homeState.faqs.filter((f) => {
      if (!q) return true;
      return f.question.toLowerCase().includes(q) || f.answer.toLowerCase().includes(q) || (f.keywords || []).some((k) => k.toLowerCase().includes(q));
    });

    body.innerHTML = `
      <input type="search" id="asst-search" class="bo-input" value="${esc(homeState.faqQuery)}" placeholder="Search FAQs (refund, hold, QR, payment…)" />
      ${list.length
        ? list.map((f) => `<details class="faq-item"><summary>${esc(f.question)}</summary><p>${esc(f.answer)}</p></details>`).join('')
        : `<div class="empty-box" style="padding:1rem;">No FAQ matches "${esc(q)}". Submit a message below.</div>`}
      <form id="asst-ticket-form" class="form-grid" style="padding-top:.75rem;border-top:1px solid rgba(255,255,255,0.1);gap:.5rem;">
        <span class="field-label" style="margin:0;color:#00d2be;">Need Human Support?</span>
        <input type="text" id="asst-subject" class="bo-input" required placeholder="Subject" />
        <textarea id="asst-msg" class="bo-input" rows="2" required placeholder="How can we help?"></textarea>
        <button type="submit" class="book-btn">${api?.getUser() ? 'Send Support Ticket' : 'Sign In to Send Ticket'}</button>
      </form>
    `;

    $('asst-search')?.addEventListener('input', (e) => {
      homeState.faqQuery = e.target.value;
      renderAssistantBody();
      const inp = $('asst-search');
      if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
    });
    $('asst-ticket-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!api?.getUser()) { $('sa-assistant-panel').hidden = true; api?.openAuth('login'); return; }
      try {
        const subject = $('asst-subject').value.trim();
        const text = $('asst-msg').value.trim();
        const { data: tk, error } = await api.sb.from('support_tickets').insert({ user_id: api.getUser().id, subject, category: 'general' }).select('*').single();
        if (error) throw error;
        await api.sb.from('support_messages').insert({ ticket_id: tk.id, sender_id: api.getUser().id, sender_role: 'customer', body: text });
        api.toast('Support ticket created! View replies in My Dashboard → Support.');
        $('sa-assistant-panel').hidden = true;
      } catch (err) {
        api.toast(err.message || 'Could not submit support request.', true);
      }
    });
  }

  function bindCommonActions(root) {
    const api = getApi();
    if (!api) return;
    root.querySelectorAll('[data-hf-detail]').forEach((b) => b.addEventListener('click', () => {
      recordRecent(b.dataset.hfDetail);
      api.openDetail(b.dataset.hfDetail);
    }));
    root.querySelectorAll('[data-hf-book]').forEach((b) => b.addEventListener('click', () => {
      recordRecent(b.dataset.hfBook);
      api.openBooking(b.dataset.hfBook);
    }));
    root.querySelectorAll('[data-hf-alert]').forEach((b) => b.addEventListener('click', () => openPriceAlertModal(b.dataset.hfAlert)));
  }

  function bindShellControls() {
    $('pref-currency')?.addEventListener('change', (e) => {
      homeState.currency = CURRENCIES[e.target.value] ? e.target.value : 'USD';
      refreshAll();
      getApi()?.rerenderRaces();
    });
    $('pref-timezone')?.addEventListener('change', (e) => {
      homeState.tzMode = e.target.value;
      refreshAll();
      getApi()?.rerenderRaces();
    });
    $('btn-open-alerts')?.addEventListener('click', () => openPriceAlertModal(getApi()?.getRaces()[0]?.id));
    $('sa-sticky-compare')?.addEventListener('click', openCompareModal);
    $('sa-sticky-clear')?.addEventListener('click', () => {
      homeState.compareIds = [];
      syncStickyBar();
      getApi()?.rerenderRaces();
    });
    $('sa-assistant-fab')?.addEventListener('click', () => {
      const panel = $('sa-assistant-panel');
      if (!panel) return;
      panel.hidden = !panel.hidden;
      if (!panel.hidden) renderAssistantBody();
    });
    $('sa-assistant-close')?.addEventListener('click', () => {
      const panel = $('sa-assistant-panel');
      if (panel) panel.hidden = true;
    });
  }

  async function refreshAll(reloadDb = false) {
    if (reloadDb || !homeState.loadedOnce) await loadSupplementalData();
    renderCarousel();
    renderWorldMap();
    renderRecentlyViewed();
    renderTicketComparisonAndHospitality();
    renderCircuitExplorer();
    renderPricingCalculator();
    renderEditorial();
    syncStickyBar();
  }

  // Expose public helper API used by booking.js
  window.SA_HOME_FEATURES = Object.freeze({
    init: () => { bindShellControls(); refreshAll(true); },
    refresh: (reloadDb = false) => refreshAll(reloadDb),
    fmtMoney,
    resolveTz,
    getCurrency: () => homeState.currency,
    getPopularity: (raceId) => homeState.popularity[raceId] || null,
    isCompared: (raceId) => homeState.compareIds.includes(raceId),
    toggleCompare,
    recordRecent,
    openCompareModal,
    openPriceAlertModal
  });
})();
