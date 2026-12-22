// Silver Arrow — Protected Role-Based Admin Dashboard
// Every operation is enforced server-side by Supabase RLS & SECURITY DEFINER RPCs.
(() => {
  'use strict';

  const U = () => window.SA_UTILS;
  const STAFF_ROLES = ['support_agent', 'inventory_manager', 'admin', 'super_admin'];

  const ADMIN_TABS = [
    { id: 'overview',  label: 'Analytics' },
    { id: 'bookings',  label: 'Bookings' },
    { id: 'payments',  label: 'Payments' },
    { id: 'races',     label: 'Races' },
    { id: 'inventory', label: 'Inventory' },
    { id: 'customers', label: 'Customers' },
    { id: 'promos',    label: 'Promos' },
    { id: 'refunds',   label: 'Refunds' },
    { id: 'scanner',   label: 'QR Scanner' },
    { id: 'support',   label: 'Support' },
    { id: 'audit',     label: 'Audit Logs' }
  ];

  async function openAdminPortal(ctx) {
    const { sb, user, role, openModal } = ctx;
    const body = document.getElementById('admin-modal-body');
    if (!body) return;
    openModal('modal-admin');

    if (!user || !STAFF_ROLES.includes(role)) {
      body.innerHTML = `
        <div class="form-error">
          <strong>403 — Authorised Staff Access Required.</strong><br/>
          Your current role is <code>${U().esc(role || 'guest')}</code>. Admin access is enforced server-side in PostgreSQL via <code>public.user_roles</code> and RLS policies.
        </div>`;
      return;
    }

    let activeTab = 'overview';
    let scanResultHtml = '';
    let activeSupportTicketId = null;
    let cameraStream = null;
    let cameraInterval = null;
    let customerSearch = '';

    function stopCamera() {
      if (cameraInterval) { clearInterval(cameraInterval); cameraInterval = null; }
      if (cameraStream) {
        cameraStream.getTracks().forEach((t) => t.stop());
        cameraStream = null;
      }
    }

    async function render() {
      stopCamera();
      const u = U();
      const nav = `<div class="dash-nav">${ADMIN_TABS.map((t) => `<button type="button" class="dash-tab ${activeTab === t.id ? 'is-active' : ''}" data-atab="${t.id}">${t.label}</button>`).join('')}</div>`;
      body.innerHTML = `${nav}<div style="padding:2rem;text-align:center;color:#98a6af;font-family:var(--font-mono);font-size:.78rem;">Loading ${activeTab}…</div>`;
      bindNav();

      try {
        let html = '';
        let afterBind = null;

        if (activeTab === 'overview') {
          const { data, error } = await sb.rpc('admin_get_overview');
          if (error) throw error;
          html = `
            <div class="kpi-grid">
              <div class="kpi-card"><span>Total Bookings</span><strong>${data.totalBookings}</strong></div>
              <div class="kpi-card"><span>Confirmed</span><strong>${data.confirmedBookings}</strong></div>
              <div class="kpi-card"><span>Awaiting Payment</span><strong>${data.awaitingPayment}</strong></div>
              <div class="kpi-card"><span>Cancelled</span><strong>${data.cancelledBookings}</strong></div>
              <div class="kpi-card"><span>Refund Requests</span><strong>${data.refundRequests}</strong></div>
              <div class="kpi-card"><span>Tickets Issued</span><strong>${data.ticketsIssued}</strong></div>
              <div class="kpi-card"><span>Live Revenue (USD)</span><strong>${u.formatMoney(data.confirmedRevenueUsd)}</strong></div>
              <div class="kpi-card"><span>Sandbox Revenue</span><strong>${u.formatMoney(data.testRevenueUsd)}</strong></div>
              <div class="kpi-card"><span>Published Races</span><strong>${data.publishedRaces ?? '—'}</strong></div>
              <div class="kpi-card"><span>Open Support</span><strong>${data.openSupportTickets ?? '—'}</strong></div>
            </div>
            <p style="font-size:.76rem;color:#8f9ea6;margin-top:1rem;">All metrics are computed live from Supabase PostgreSQL. Sandbox/test transactions are separated from verified live revenue.</p>
          `;
        } else if (activeTab === 'bookings') {
          const { data, error } = await sb.from('bookings').select('*').order('created_at', { ascending: false }).limit(100);
          if (error) throw error;
          const rows = data || [];
          html = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;margin-bottom:.85rem;">
              <span class="field-label" style="margin:0;">Latest ${rows.length} Bookings</span>
              <button type="button" class="btn-secondary-dark" id="adm-export-bookings">Export CSV</button>
            </div>
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Ref</th><th>Race</th><th>Holder</th><th>Total</th><th>Status</th><th>Mode</th></tr></thead>
              <tbody>${rows.map((b) => `<tr>
                <td style="font-family:var(--font-mono);font-size:.72rem;">${u.esc(b.reference)}</td>
                <td>${u.esc(b.race_name)}</td>
                <td>${u.esc(b.holder_name)}<br/><span style="font-size:.68rem;color:#8f9ea6;">${u.esc(b.holder_email)}</span></td>
                <td>${u.formatMoney(b.total, b.currency)}</td>
                <td><span class="status-pill ${u.statusBadgeClass(b.status)}">${u.esc(b.status)}</span></td>
                <td>${b.is_test_transaction ? '<span class="mini-tag">TEST</span>' : 'LIVE'}</td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
          afterBind = () => {
            document.getElementById('adm-export-bookings')?.addEventListener('click', () => {
              u.downloadCsv(
                'silver-arrow-bookings.csv',
                ['Reference', 'Race', 'Holder', 'Email', 'Tier', 'Seats', 'Total', 'Currency', 'Status', 'IsTest', 'CreatedAt'],
                rows.map((b) => [b.reference, b.race_name, b.holder_name, b.holder_email, b.tier_name, (b.seats || []).join('|'), b.total, b.currency, b.status, b.is_test_transaction, b.created_at])
              );
            });
          };
        } else if (activeTab === 'payments') {
          const { data, error } = await sb.from('payments').select('*').order('created_at', { ascending: false }).limit(100);
          if (error) throw error;
          const rows = data || [];
          html = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;margin-bottom:.85rem;">
              <span class="field-label" style="margin:0;">Latest ${rows.length} Payment Records (Read-Only Ledger)</span>
              <button type="button" class="btn-secondary-dark" id="adm-export-payments">Export CSV</button>
            </div>
            ${rows.length === 0 ? `<div class="empty-box">No payment records yet.</div>` : `
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Date</th><th>Provider</th><th>Order / Payment ID</th><th>Amount</th><th>Status</th><th>Mode</th></tr></thead>
              <tbody>${rows.map((p) => `<tr>
                <td style="font-size:.72rem;">${u.formatDateTime(p.created_at)}</td>
                <td>${u.esc(p.provider)}</td>
                <td style="font-family:var(--font-mono);font-size:.7rem;">${u.esc(p.provider_order_id || '—')}<br/><span style="color:#8f9ea6;">${u.esc(p.provider_payment_id || '')}</span></td>
                <td>${u.formatMoney(p.amount_minor, p.currency, true)}</td>
                <td><span class="status-pill ${u.statusBadgeClass(p.status)}">${u.esc(p.status)}</span></td>
                <td>${p.is_test ? '<span class="mini-tag">TEST</span>' : 'LIVE'}</td>
              </tr>`).join('')}</tbody>
            </table></div>`}
          `;
          afterBind = () => {
            document.getElementById('adm-export-payments')?.addEventListener('click', () => {
              u.downloadCsv(
                'silver-arrow-payments.csv',
                ['CreatedAt', 'Provider', 'OrderID', 'PaymentID', 'AmountMinor', 'Currency', 'Status', 'IsTest'],
                rows.map((p) => [p.created_at, p.provider, p.provider_order_id, p.provider_payment_id, p.amount_minor, p.currency, p.status, p.is_test])
              );
            });
          };
        } else if (activeTab === 'races') {
          const { data, error } = await sb.from('races').select('*').order('season_year', { ascending: false }).order('round', { ascending: true });
          if (error) throw error;
          const rows = data || [];
          html = `
            <form id="adm-form-race" class="form-grid" style="padding:1rem;border:1px solid #2a3230;border-radius:8px;background:#0d1113;margin-bottom:1.1rem;">
              <div class="field-label" style="margin:0;color:#00d2be;">Create / Update Grand Prix Event</div>
              <div class="form-row-2">
                <input type="text" id="rc-id" class="bo-input" required placeholder="ID (e.g. esp-2027)" />
                <input type="text" id="rc-name" class="bo-input" required placeholder="Grand Prix Name" />
              </div>
              <div class="form-row-2">
                <input type="number" id="rc-year" class="bo-input" required min="2024" max="2040" value="2027" placeholder="Season Year" />
                <input type="number" id="rc-round" class="bo-input" required min="1" max="30" placeholder="Round #" />
              </div>
              <div class="form-row-2">
                <input type="text" id="rc-date-label" class="bo-input" required placeholder="Date Label (e.g. 05–07 JUN)" />
                <input type="date" id="rc-iso" class="bo-input" required />
              </div>
              <div class="form-row-2">
                <input type="text" id="rc-city" class="bo-input" required placeholder="City" />
                <input type="text" id="rc-country" class="bo-input" required placeholder="Country" />
              </div>
              <div class="form-row-2">
                <input type="text" id="rc-circuit" class="bo-input" required placeholder="Circuit Name" />
                <select id="rc-region" class="bo-input">
                  <option value="europe">Europe</option>
                  <option value="asia-pacific">Asia-Pacific</option>
                  <option value="americas">Americas</option>
                </select>
              </div>
              <div class="form-row-2">
                <input type="text" id="rc-length" class="bo-input" value="5.000 km" placeholder="Track Length" />
                <input type="number" id="rc-laps" class="bo-input" min="1" value="58" placeholder="Laps" />
              </div>
              <input type="text" id="rc-source" class="bo-input" placeholder="Data source attribution (e.g. Official FIA Calendar)" />
              <button type="submit" class="book-btn" style="justify-self:start;">Save Draft Race</button>
            </form>
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Season</th><th>Rnd</th><th>Grand Prix</th><th>Dates</th><th>Source</th><th>Published</th></tr></thead>
              <tbody>${rows.map((r) => `<tr>
                <td>${r.season_year}</td>
                <td>${r.round}</td>
                <td><strong>${u.esc(r.name)}</strong><br/><span style="font-size:.68rem;color:#8f9ea6;">${u.esc(r.city)}, ${u.esc(r.country)}</span></td>
                <td>${u.esc(r.date_label)}</td>
                <td><span class="mini-tag">${u.esc(r.data_source)}</span></td>
                <td><button type="button" class="chip-btn ${r.is_published ? 'is-active' : ''}" data-toggle-pub="${u.esc(r.id)}" data-cur="${r.is_published ? '1' : '0'}">${r.is_published ? 'Published' : 'Draft'}</button></td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
        } else if (activeTab === 'inventory') {
          const [{ data: races }, { data: holds }] = await Promise.all([
            sb.from('races').select('id, name, season_year, tiers, booked_seats').order('season_year', { ascending: false }).order('round', { ascending: true }),
            sb.from('seat_holds').select('*').eq('status', 'ACTIVE').order('expires_at', { ascending: true }).limit(50)
          ]);
          const invRows = [];
          (races || []).forEach((r) => {
            (r.tiers || []).forEach((t) => {
              const sold = t.reserved ? (Array.isArray(r.booked_seats?.[t.id]) ? r.booked_seats[t.id].length : 0) : (Number(t.capacity) - Number(t.remaining));
              invRows.push({ raceId: r.id, raceName: r.name, seasonYear: r.season_year, tierId: t.id, tierName: t.name, price: t.price, capacity: t.capacity, remaining: t.remaining, sold, reserved: Boolean(t.reserved) });
            });
          });
          html = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;margin-bottom:.85rem;">
              <span class="field-label" style="margin:0;">Ticket Inventory &amp; Active Seat Holds (${(holds || []).length} active holds)</span>
              <button type="button" class="btn-secondary-dark" id="adm-export-inv">Export CSV</button>
            </div>
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Event</th><th>Category</th><th>Price (USD)</th><th>Sold</th><th>Remaining</th><th>Action</th></tr></thead>
              <tbody>${invRows.slice(0, 80).map((row) => `<tr>
                <td>${u.esc(row.raceName)} <span class="mini-tag">${row.seasonYear}</span></td>
                <td>${u.esc(row.tierName)}</td>
                <td><input type="number" class="bo-input" style="width:92px;padding:.35rem .5rem;" min="1" value="${row.price}" data-inv-price="${u.esc(row.raceId)}::${u.esc(row.tierId)}" /></td>
                <td>${row.sold}</td>
                <td>${row.remaining} / ${row.capacity}</td>
                <td><button type="button" class="btn-secondary-dark" style="padding:.35rem .6rem;" data-save-inv-price="${u.esc(row.raceId)}::${u.esc(row.tierId)}">Update $</button></td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
          afterBind = () => {
            document.getElementById('adm-export-inv')?.addEventListener('click', () => {
              u.downloadCsv(
                'silver-arrow-inventory.csv',
                ['RaceID', 'RaceName', 'Season', 'TierID', 'TierName', 'PriceUSD', 'Sold', 'Remaining', 'Capacity'],
                invRows.map((x) => [x.raceId, x.raceName, x.seasonYear, x.tierId, x.tierName, x.price, x.sold, x.remaining, x.capacity])
              );
            });
            body.querySelectorAll('[data-save-inv-price]').forEach((btn) => {
              btn.addEventListener('click', async () => {
                const key = btn.dataset.saveInvPrice;
                const [raceId, tierId] = key.split('::');
                const input = body.querySelector(`[data-inv-price="${CSS.escape(key)}"]`);
                const newPrice = Number(input?.value || 0);
                if (!Number.isFinite(newPrice) || newPrice <= 0) return ctx.toast('Enter a valid price.', true);
                const race = (races || []).find((x) => x.id === raceId);
                if (!race) return;
                const updatedTiers = (race.tiers || []).map((t) => t.id === tierId ? { ...t, price: Math.round(newPrice) } : t);
                const { error } = await sb.from('races').update({ tiers: updatedTiers, updated_at: new Date().toISOString() }).eq('id', raceId);
                if (error) return ctx.toast(error.message, true);
                ctx.toast(`Updated ${race.name} (${tierId}) price to $${Math.round(newPrice)}.`);
                await ctx.refreshAll();
                render();
              });
            });
          };
        } else if (activeTab === 'customers') {
          const { data: profs, error } = await sb.from('profiles').select('id, name, email, phone, country, created_at').order('created_at', { ascending: false }).limit(100);
          if (error) throw error;
          const q = customerSearch.trim().toLowerCase();
          const rows = (profs || []).filter((p) => !q || String(p.name).toLowerCase().includes(q) || String(p.email).toLowerCase().includes(q));
          html = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;margin-bottom:.85rem;">
              <input type="search" id="adm-cust-search" class="bo-input" style="max-width:300px;" value="${u.esc(customerSearch)}" placeholder="Search customer name or email…" />
              <button type="button" class="btn-secondary-dark" id="adm-export-cust">Export CSV</button>
            </div>
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Name</th><th>Email</th><th>Country</th><th>Joined</th></tr></thead>
              <tbody>${rows.map((p) => `<tr>
                <td><strong>${u.esc(p.name || '—')}</strong></td>
                <td style="font-size:.78rem;">${u.esc(p.email)}</td>
                <td>${u.esc(p.country || '—')}</td>
                <td style="font-size:.72rem;">${u.formatDateTime(p.created_at)}</td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
          afterBind = () => {
            document.getElementById('adm-cust-search')?.addEventListener('change', (e) => { customerSearch = e.target.value; render(); });
            document.getElementById('adm-export-cust')?.addEventListener('click', () => {
              u.downloadCsv('silver-arrow-customers.csv', ['ID', 'Name', 'Email', 'Phone', 'Country', 'CreatedAt'], rows.map((p) => [p.id, p.name, p.email, p.phone, p.country, p.created_at]));
            });
          };
        } else if (activeTab === 'promos') {
          const { data, error } = await sb.from('promo_codes').select('*').order('code', { ascending: true });
          if (error) throw error;
          html = `
            <form id="adm-form-promo" class="form-grid" style="padding:1rem;border:1px solid #2a3230;border-radius:8px;background:#0d1113;margin-bottom:1.1rem;">
              <div class="field-label" style="margin:0;color:#00d2be;">Create / Update Authorised Promo Code</div>
              <div class="form-row-2">
                <input type="text" id="pr-code" class="bo-input" required placeholder="CODE (e.g. SPRING10)" style="text-transform:uppercase;" />
                <select id="pr-type" class="bo-input"><option value="percent">Percent (%)</option><option value="fixed">Fixed USD ($)</option></select>
              </div>
              <div class="form-row-2">
                <input type="number" id="pr-val" class="bo-input" required min="1" placeholder="Value (e.g. 10)" />
                <input type="number" id="pr-min" class="bo-input" min="0" value="0" placeholder="Min subtotal ($)" />
              </div>
              <div class="form-row-2">
                <input type="number" id="pr-max" class="bo-input" min="1" placeholder="Max redemptions (optional)" />
                <input type="date" id="pr-exp" class="bo-input" title="Expiry date (optional)" />
              </div>
              <input type="text" id="pr-label" class="bo-input" required placeholder="Description (e.g. 10% Spring offer)" />
              <button type="submit" class="book-btn" style="justify-self:start;">Save Promo Code</button>
            </form>
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Code</th><th>Offer</th><th>Redeemed</th><th>Demo?</th><th>Status</th></tr></thead>
              <tbody>${(data || []).map((p) => `<tr>
                <td style="font-family:var(--font-mono);color:#56fae5;">${u.esc(p.code)}</td>
                <td>${u.esc(p.label)}</td>
                <td>${p.redeemed_count || 0}${p.max_redemptions ? ` / ${p.max_redemptions}` : ''}</td>
                <td>${p.is_demo ? '<span class="mini-tag">DEMO</span>' : 'No'}</td>
                <td><button type="button" class="chip-btn ${p.active ? 'is-active' : ''}" data-toggle-promo="${u.esc(p.code)}" data-cur="${p.active ? '1' : '0'}">${p.active ? 'Active' : 'Disabled'}</button></td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
        } else if (activeTab === 'refunds') {
          const { data, error } = await sb.from('refunds').select('*').order('created_at', { ascending: false });
          if (error) throw error;
          const rows = data || [];
          html = `
            <div style="display:flex;justify-content:space-between;align-items:center;gap:.75rem;flex-wrap:wrap;margin-bottom:.85rem;">
              <span class="field-label" style="margin:0;">Refund Queue (${rows.length})</span>
              ${rows.length ? `<button type="button" class="btn-secondary-dark" id="adm-export-refunds">Export CSV</button>` : ''}
            </div>
            ${rows.length === 0 ? `<div class="empty-box">No refund requests.</div>` : `
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Booking</th><th>Amount</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>${rows.map((r) => `<tr>
                <td style="font-family:var(--font-mono);font-size:.7rem;">${u.esc(r.booking_id.slice(0, 8))}…</td>
                <td>${u.formatMoney(r.amount_minor, r.currency, true)}</td>
                <td>${u.esc(r.reason)}</td>
                <td><span class="status-pill ${u.statusBadgeClass(r.status)}">${u.esc(r.status)}</span></td>
                <td>
                  <div style="display:flex;gap:.35rem;flex-wrap:wrap;">
                    ${r.status === 'REQUESTED' ? `<button type="button" class="chip-btn is-active" data-rev-refund="${u.esc(r.id)}" data-dec="APPROVED">Approve</button><button type="button" class="chip-btn" data-rev-refund="${u.esc(r.id)}" data-dec="REJECTED">Reject</button>` : ''}
                    ${['REQUESTED', 'APPROVED'].includes(r.status) ? `<button type="button" class="btn-secondary-dark" style="padding:.28rem .55rem;font-size:.66rem;" data-init-refund="${u.esc(r.id)}">Send to Provider</button>` : ''}
                  </div>
                </td>
              </tr>`).join('')}</tbody>
            </table></div>`}
          `;
          afterBind = () => {
            document.getElementById('adm-export-refunds')?.addEventListener('click', () => {
              u.downloadCsv('silver-arrow-refunds.csv', ['ID', 'BookingID', 'AmountMinor', 'Currency', 'Status', 'ProviderRefundID', 'Reason'], rows.map((r) => [r.id, r.booking_id, r.amount_minor, r.currency, r.status, r.provider_refund_id, r.reason]));
            });
          };
        } else if (activeTab === 'scanner') {
          const canCamera = typeof navigator !== 'undefined' && navigator.mediaDevices && 'BarcodeDetector' in window;
          html = `
            <div style="padding:1.2rem;border:1px solid #2a3230;border-radius:10px;background:#0d1113;">
              <div class="field-label" style="color:#00d2be;">Staff Ticket QR Verifier &amp; Atomic Check-In</div>
              <p style="font-size:.82rem;color:#9cb0b8;margin-bottom:1rem;">Scan with your device camera (where supported) or paste the opaque QR verification token. Check-in is atomic and prevents duplicate entry.</p>
              <form id="adm-form-scan" class="form-grid">
                <input type="text" id="scan-token" class="bo-input" required placeholder="Paste opaque QR token (min 16 chars)" autocomplete="off" style="font-family:var(--font-mono);" />
                <div style="display:flex;gap:.65rem;flex-wrap:wrap;">
                  <button type="submit" class="btn-secondary-dark">Verify Only</button>
                  <button type="button" class="book-btn" id="btn-scan-checkin">Verify &amp; Check In</button>
                  ${canCamera ? `<button type="button" class="btn-secondary-dark" id="btn-scan-camera">Use Camera</button>` : `<span class="mini-tag" style="align-self:center;">Camera BarcodeDetector unavailable — use manual input</span>`}
                </div>
              </form>
              <div id="scanner-video-container"></div>
              <div id="scan-result" style="margin-top:1rem;">${scanResultHtml}</div>
            </div>
          `;
        } else if (activeTab === 'support') {
          const { data, error } = await sb.from('support_tickets').select('*').order('updated_at', { ascending: false }).limit(50);
          if (error) throw error;
          const rows = data || [];
          let threadHtml = '';
          if (activeSupportTicketId) {
            const { data: msgs } = await sb.from('support_messages').select('*').eq('ticket_id', activeSupportTicketId).order('created_at', { ascending: true });
            const activeT = rows.find((x) => x.id === activeSupportTicketId);
            threadHtml = `
              <div style="margin-top:1rem;padding:1rem;border:1px solid #2a3230;border-radius:8px;background:#0b0f11;">
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.5rem;margin-bottom:.75rem;">
                  <strong style="color:#fff;">${u.esc(activeT?.subject || 'Support Thread')}</strong>
                  <div style="display:flex;gap:.45rem;align-items:center;">
                    <select id="adm-sup-status" class="bo-select">
                      ${['OPEN', 'IN_PROGRESS', 'RESOLVED', 'CLOSED'].map((st) => `<option value="${st}" ${activeT?.status === st ? 'selected' : ''}>${st}</option>`).join('')}
                    </select>
                    <button type="button" class="link-btn" id="adm-sup-close">Close</button>
                  </div>
                </div>
                <div class="form-grid" style="gap:.5rem;margin-bottom:.85rem;">
                  ${(msgs || []).map((m) => `<div class="msg-bubble ${m.sender_role === 'customer' ? '' : 'is-me'}"><span class="msg-meta">${u.esc(m.sender_role)} · ${u.formatDateTime(m.created_at)}</span><div>${u.esc(m.body)}</div></div>`).join('') || '<div style="font-size:.8rem;color:#8f9ea6;">No messages yet.</div>'}
                </div>
                <form id="adm-sup-reply-form" class="promo-inline">
                  <input type="text" id="adm-sup-reply-txt" class="bo-input" required placeholder="Reply as staff…" />
                  <button type="submit" class="book-btn">Send Reply</button>
                </form>
              </div>
            `;
          }
          html = rows.length === 0
            ? `<div class="empty-box">No customer support tickets yet.</div>`
            : `<div class="table-wrap"><table class="sa-table">
                <thead><tr><th>Subject</th><th>Category</th><th>Priority</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>${rows.map((t) => `<tr>
                  <td>${u.esc(t.subject)}</td>
                  <td>${u.esc(t.category)}</td>
                  <td><span class="mini-tag">${u.esc(t.priority)}</span></td>
                  <td><span class="status-pill ${u.statusBadgeClass(t.status)}">${u.esc(t.status)}</span></td>
                  <td><button type="button" class="btn-secondary-dark" style="padding:.28rem .6rem;" data-adm-open-sup="${u.esc(t.id)}">Manage</button></td>
                </tr>`).join('')}</tbody>
              </table></div>${threadHtml}`;
        } else if (activeTab === 'audit') {
          const { data, error } = await sb.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(80);
          if (error) throw error;
          html = `<div class="table-wrap"><table class="sa-table">
            <thead><tr><th>Time</th><th>Role</th><th>Action</th><th>Entity</th></tr></thead>
            <tbody>${(data || []).map((a) => `<tr>
              <td style="font-size:.72rem;">${u.formatDateTime(a.created_at)}</td>
              <td>${u.esc(a.actor_role)}</td>
              <td style="font-family:var(--font-mono);font-size:.72rem;color:#56fae5;">${u.esc(a.action)}</td>
              <td>${u.esc(a.entity_type)}</td>
            </tr>`).join('')}</tbody>
          </table></div>`;
        }

        body.innerHTML = `${nav}<div class="dash-content">${html}</div>`;
        bindNav();
        bindEvents();
        if (afterBind) afterBind();
      } catch (err) {
        body.innerHTML = `${nav}<div class="form-error">${u.esc(err.message || 'Admin query failed.')}</div>`;
        bindNav();
      }
    }

    function bindNav() {
      body.querySelectorAll('[data-atab]').forEach((btn) => {
        btn.addEventListener('click', () => { activeTab = btn.dataset.atab; activeSupportTicketId = null; render(); });
      });
    }

    function bindEvents() {
      body.querySelectorAll('[data-toggle-pub]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.cur !== '1';
          const { error } = await sb.from('races').update({ is_published: next, updated_at: new Date().toISOString() }).eq('id', btn.dataset.togglePub);
          if (error) return ctx.toast(error.message, true);
          ctx.toast(`Race ${next ? 'published' : 'set to draft'}.`);
          await ctx.refreshAll();
          render();
        });
      });

      body.querySelector('#adm-form-race')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const year = Number(document.getElementById('rc-year').value);
        const seasonId = `season-${year}`;
        await sb.from('seasons').upsert({ id: seasonId, year, label: `${year} Season`, status: 'upcoming', data_source: 'admin_manual' });
        const payload = {
          id: document.getElementById('rc-id').value.trim().toLowerCase(),
          name: document.getElementById('rc-name').value.trim(),
          season_id: seasonId,
          season_year: year,
          round: Number(document.getElementById('rc-round').value),
          date_label: document.getElementById('rc-date-label').value.trim().toUpperCase(),
          iso_date: document.getElementById('rc-iso').value,
          city: document.getElementById('rc-city').value.trim(),
          country: document.getElementById('rc-country').value.trim(),
          circuit: document.getElementById('rc-circuit').value.trim(),
          region: document.getElementById('rc-region').value,
          continent: document.getElementById('rc-region').value,
          length: document.getElementById('rc-length').value.trim(),
          laps: Number(document.getElementById('rc-laps').value) || 58,
          data_source: 'admin_manual',
          source_attribution: document.getElementById('rc-source').value.trim() || 'Added by administrator',
          is_published: false,
          tiers: [
            { id: 'ga', name: 'General Admission', price: 199, capacity: 120, remaining: 120, reserved: false, prefix: 'GA', perks: ['Open banking zones', 'Giant screens'] },
            { id: 'grandstand', name: 'Trackside Grandstand', price: 425, capacity: 32, remaining: 32, reserved: true, prefix: 'GS', perks: ['Reserved seat', 'Illustrative map'] }
          ],
          booked_seats: {}
        };
        const { error } = await sb.from('races').upsert(payload);
        if (error) return ctx.toast(error.message, true);
        ctx.toast(`Race ${payload.name} saved as draft.`);
        await ctx.refreshAll();
        render();
      });

      body.querySelectorAll('[data-toggle-promo]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const next = btn.dataset.cur !== '1';
          const { error } = await sb.from('promo_codes').update({ active: next }).eq('code', btn.dataset.togglePromo);
          if (error) return ctx.toast(error.message, true);
          ctx.toast(`Promo ${btn.dataset.togglePromo} ${next ? 'activated' : 'disabled'}.`);
          render();
        });
      });

      body.querySelector('#adm-form-promo')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const code = document.getElementById('pr-code').value.trim().toUpperCase();
        const maxR = document.getElementById('pr-max').value;
        const expD = document.getElementById('pr-exp').value;
        const payload = {
          code,
          type: document.getElementById('pr-type').value,
          value: Number(document.getElementById('pr-val').value),
          min_subtotal: Number(document.getElementById('pr-min').value) || 0,
          max_redemptions: maxR ? Number(maxR) : null,
          expires_at: expD ? new Date(`${expD}T23:59:59Z`).toISOString() : null,
          label: document.getElementById('pr-label').value.trim(),
          active: true,
          is_demo: false
        };
        const { error } = await sb.from('promo_codes').upsert(payload);
        if (error) return ctx.toast(error.message, true);
        ctx.toast(`Promo ${code} saved.`);
        render();
      });

      body.querySelectorAll('[data-rev-refund]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const { error } = await sb.rpc('admin_review_refund', {
            p_refund_id: btn.dataset.revRefund,
            p_decision: btn.dataset.dec
          });
          if (error) return ctx.toast(error.message, true);
          ctx.toast(`Refund marked ${btn.dataset.dec}.`);
          render();
        });
      });

      body.querySelectorAll('[data-init-refund]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          try {
            const { data: sess } = await sb.auth.getSession();
            const res = await fetch('/api/admin/refund', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${sess?.session?.access_token || ''}`
              },
              body: JSON.stringify({ refundId: btn.dataset.initRefund })
            });
            const data = await res.json();
            if (!res.ok) throw new Error(data.error || 'Refund API failed.');
            ctx.toast(`Refund initiated (${data.providerRefundId}). Status stays PENDING until provider confirms.`);
            render();
          } catch (err) {
            ctx.toast(err.message, true);
          }
        });
      });

      const runScan = async (commit) => {
        const token = document.getElementById('scan-token')?.value.trim() || '';
        const { data, error } = await sb.rpc('verify_and_checkin_ticket', {
          p_qr_token: token,
          p_expected_race_id: null,
          p_commit_checkin: commit
        });
        if (error) {
          scanResultHtml = `<div class="form-error">${U().esc(error.message)}</div>`;
        } else {
          scanResultHtml = data.valid
            ? `<div class="form-info"><strong>${U().esc(data.reason)}:</strong> ${U().esc(data.message)}<br/>Ticket: <code>${U().esc(data.ticketCode)}</code> · Seat: ${U().esc(data.seatCode)} · ${U().esc(data.tierName)}</div>`
            : `<div class="form-error"><strong>${U().esc(data.reason)}:</strong> ${U().esc(data.message)}</div>`;
        }
        render();
      };

      body.querySelector('#adm-form-scan')?.addEventListener('submit', (e) => { e.preventDefault(); runScan(false); });
      body.querySelector('#btn-scan-checkin')?.addEventListener('click', () => runScan(true));
      body.querySelector('#btn-scan-camera')?.addEventListener('click', async () => {
        const wrap = document.getElementById('scanner-video-container');
        if (!wrap) return;
        try {
          stopCamera();
          cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
          wrap.innerHTML = `<div class="scanner-video-wrap"><video autoplay playsinline muted></video></div>`;
          const video = wrap.querySelector('video');
          video.srcObject = cameraStream;
          const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
          cameraInterval = setInterval(async () => {
            if (document.getElementById('modal-admin')?.hidden) { stopCamera(); return; }
            try {
              const codes = await detector.detect(video);
              if (codes && codes[0]?.rawValue) {
                const input = document.getElementById('scan-token');
                if (input) input.value = codes[0].rawValue;
                stopCamera();
                runScan(false);
              }
            } catch {}
          }, 450);
        } catch (err) {
          ctx.toast(err.message || 'Camera access denied.', true);
        }
      });

      body.querySelectorAll('[data-adm-open-sup]').forEach((btn) => {
        btn.addEventListener('click', () => { activeSupportTicketId = btn.dataset.admOpenSup; render(); });
      });
      body.querySelector('#adm-sup-close')?.addEventListener('click', () => { activeSupportTicketId = null; render(); });
      body.querySelector('#adm-sup-status')?.addEventListener('change', async (e) => {
        const { error } = await sb.from('support_tickets').update({ status: e.target.value, updated_at: new Date().toISOString() }).eq('id', activeSupportTicketId);
        if (error) return ctx.toast(error.message, true);
        ctx.toast(`Ticket status updated to ${e.target.value}.`);
        render();
      });
      body.querySelector('#adm-sup-reply-form')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = document.getElementById('adm-sup-reply-txt').value.trim();
        if (!text) return;
        const { error } = await sb.from('support_messages').insert({
          ticket_id: activeSupportTicketId,
          sender_id: user.id,
          sender_role: role,
          body: text
        });
        if (error) return ctx.toast(error.message, true);
        await sb.from('support_tickets').update({ status: 'IN_PROGRESS', updated_at: new Date().toISOString() }).eq('id', activeSupportTicketId);
        ctx.toast('Reply sent.');
        render();
      });
    }

    render();
  }

  window.SA_ADMIN = Object.freeze({ open: openAdminPortal });
})();
