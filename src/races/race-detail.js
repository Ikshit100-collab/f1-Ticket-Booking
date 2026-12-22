// Silver Arrow — Grand Prix Race Detail Modal
(() => {
  'use strict';

  const U = () => window.SA_UTILS;

  async function openRaceDetail(race, { sb, user, isWishlisted, onToggleWishlist, onBookRace, openModal, closeModal }) {
    const body = document.getElementById('race-detail-body');
    const eyebrow = document.getElementById('race-detail-eyebrow');
    const title = document.getElementById('race-detail-title');
    if (!body || !race) return;

    const u = U();
    eyebrow.textContent = `ROUND ${String(race.round).padStart(2, '0')} // ${race.seasonYear || 2026} SEASON · ${race.dateLabel}`;
    title.textContent = race.name;

    body.innerHTML = `<div style="text-align:center;padding:2rem;color:#98a6af;font-family:var(--font-mono);font-size:.8rem;">Loading race schedule &amp; circuit info…</div>`;
    openModal('modal-race-detail');

    let sessions = [];
    let circuitInfo = null;

    if (sb) {
      try {
        const [{ data: sessData }, { data: cData }] = await Promise.all([
          sb.from('race_sessions').select('*').eq('race_id', race.id).order('starts_at', { ascending: true }),
          race.circuitId
            ? sb.from('circuits').select('*').eq('id', race.circuitId).maybeSingle()
            : Promise.resolve({ data: null })
        ]);
        sessions = sessData || [];
        circuitInfo = cData || null;
      } catch {}
    }

    const countdown = u.computeCountdown(race.eventStart || (race.isoDate ? `${race.isoDate}T14:00:00Z` : null), race.eventEnd);
    const isSample = race.dataSource === 'sample_seed' || !race.dataSource;

    const tierRows = (race.tiers || []).map((t) => `
      <tr>
        <td><strong>${u.esc(t.name)}</strong>${t.reserved ? ' <span class="mini-tag">Reserved*</span>' : ''}</td>
        <td>${u.formatMoney(t.price)}</td>
        <td><span class="status-pill ${t.remaining === 0 ? 'status-soldout' : (t.remaining <= 8 ? 'status-limited' : 'status-available')}">${t.remaining === 0 ? 'SOLD OUT' : `${t.remaining} left`}</span></td>
        <td style="font-size:.76rem;color:#9cb0b8;">${(t.perks || []).map(u.esc).join(' · ')}</td>
      </tr>
    `).join('');

    const sessionsHtml = sessions.length > 0
      ? `<div class="session-list">${sessions.map((s) => `
          <div class="session-row">
            <span class="session-type">${u.esc(s.label || s.session_type)}</span>
            <span class="session-time">${u.formatDateTime(s.starts_at, race.timezone)}</span>
            <span class="status-pill ${u.statusBadgeClass(s.status)}">${u.esc(s.status)}</span>
          </div>`).join('')}</div>`
      : `<div class="form-info" style="margin:0;">Session timetable has not been imported from a verified calendar source yet. Check back or contact support before planning travel.</div>`;

    const travelHtml = circuitInfo && (circuitInfo.airport_info || circuitInfo.transport_info || circuitInfo.parking_info)
      ? `<div class="detail-info-grid">
          ${circuitInfo.airport_info ? `<div><span>Airport</span><p>${u.esc(circuitInfo.airport_info)}</p></div>` : ''}
          ${circuitInfo.transport_info ? `<div><span>Transport</span><p>${u.esc(circuitInfo.transport_info)}</p></div>` : ''}
          ${circuitInfo.parking_info ? `<div><span>Parking</span><p>${u.esc(circuitInfo.parking_info)}</p></div>` : ''}
        </div>`
      : `<div style="font-size:.82rem;color:#8f9ea6;">Travel, airport, and hotel guidance will appear here once verified circuit guides are attached in the Admin Dashboard. Silver Arrow does not bundle flights or hotels.</div>`;

    body.innerHTML = `
      <div class="detail-hero-strip">
        <div>
          <div class="detail-loc">${u.esc(race.city)}, ${u.esc(race.country)} · ${u.esc(race.circuit)}</div>
          <div class="detail-meta">${race.laps} Laps · ${u.esc(race.length)} · Time zone: ${u.esc(race.timezone || 'UTC')}</div>
        </div>
        <div class="countdown-box">
          <span>${countdown.state === 'upcoming' ? 'STARTS IN' : 'STATUS'}</span>
          <strong>${u.esc(countdown.label)}</strong>
        </div>
      </div>

      ${isSample ? `<div class="sample-banner"><strong>DATA SOURCE NOTICE:</strong> ${u.esc(race.sourceAttribution || 'Sample race catalogue entry — verify dates and schedules against an official FIA/Formula 1 calendar before live ticket sales.')}</div>` : ''}

      <div class="detail-section">
        <div class="field-label">Ticket Categories &amp; Availability</div>
        <div class="table-wrap">
          <table class="sa-table">
            <thead><tr><th>Category</th><th>3-Day From</th><th>Availability</th><th>Included</th></tr></thead>
            <tbody>${tierRows}</tbody>
          </table>
        </div>
        <p style="font-size:.72rem;color:#84939b;margin-top:.45rem;">* Interactive seating layouts are illustrative and not official circuit blueprints. Hospitality packages are independently curated subject to event terms.</p>
      </div>

      <div class="detail-section">
        <div class="field-label">Weekend Schedule</div>
        ${sessionsHtml}
      </div>

      <div class="detail-section">
        <div class="field-label">Travel &amp; Circuit Access</div>
        ${travelHtml}
      </div>

      <div class="detail-section">
        <div class="field-label">Live Timing Feed</div>
        <div style="font-size:.82rem;color:#8f9ea6;display:flex;align-items:center;justify-content:space-between;gap:.75rem;flex-wrap:wrap;padding:.75rem;border:1px dashed #2d3836;border-radius:8px;">
          <span>No licensed live timing API provider is configured on this deployment.</span>
          <span class="status-pill status-soldout">UNAVAILABLE</span>
        </div>
      </div>

      <div class="wizard-actions">
        <button type="button" class="btn-secondary-dark" id="rd-wishlist-btn">
          ${isWishlisted ? '♥ Saved to Wishlist' : '♡ Save to Wishlist'}
        </button>
        <div style="display:flex;gap:.65rem;flex-wrap:wrap;">
          <button type="button" class="btn-secondary-dark" data-close-modal="modal-race-detail">Close</button>
          <button type="button" class="book-btn" id="rd-book-btn" ${race.totalAvailable === 0 ? 'disabled' : ''}>
            ${race.totalAvailable === 0 ? 'Sold Out' : 'Select Tickets & Seats →'}
          </button>
        </div>
      </div>
    `;

    document.getElementById('rd-wishlist-btn')?.addEventListener('click', async () => {
      const saved = await onToggleWishlist(race.id);
      const btn = document.getElementById('rd-wishlist-btn');
      if (btn) btn.textContent = saved ? '♥ Saved to Wishlist' : '♡ Save to Wishlist';
    });

    document.getElementById('rd-book-btn')?.addEventListener('click', () => {
      closeModal('modal-race-detail');
      onBookRace(race.id);
    });
  }

  window.SA_RACE_DETAIL = Object.freeze({ open: openRaceDetail });
})();
