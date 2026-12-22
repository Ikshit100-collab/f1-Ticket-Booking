// Silver Arrow — Protected Role-Based Admin Dashboard
// Every operation is enforced server-side by Supabase RLS & SECURITY DEFINER RPCs.
(() => {
  'use strict';

  const U = () => window.SA_UTILS;
  const STAFF_ROLES = ['support_agent', 'inventory_manager', 'admin', 'super_admin'];

  const ADMIN_TABS = [
    { id: 'overview', label: 'Analytics' },
    { id: 'bookings', label: 'Bookings' },
    { id: 'races',    label: 'Races' },
    { id: 'promos',   label: 'Promos' },
    { id: 'refunds',  label: 'Refunds' },
    { id: 'scanner',  label: 'QR Scanner' },
    { id: 'support',  label: 'Support' },
    { id: 'audit',    label: 'Audit Logs' }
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

    async function render() {
      const u = U();
      const nav = `<div class="dash-nav">${ADMIN_TABS.map((t) => `<button type="button" class="dash-tab ${activeTab === t.id ? 'is-active' : ''}" data-atab="${t.id}">${t.label}</button>`).join('')}</div>`;
      body.innerHTML = `${nav}<div style="padding:2rem;text-align:center;color:#98a6af;font-family:var(--font-mono);font-size:.78rem;">Loading ${activeTab}…</div>`;
      bindNav();

      try {
        let html = '';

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
          body.innerHTML = `${nav}<div class="dash-content">${html}</div>`;
          bindNav();
          document.getElementById('adm-export-bookings')?.addEventListener('click', () => {
            u.downloadCsv(
              'silver-arrow-bookings.csv',
              ['Reference', 'Race', 'Holder', 'Email', 'Tier', 'Seats', 'Total', 'Currency', 'Status', 'IsTest', 'CreatedAt'],
              rows.map((b) => [b.reference, b.race_name, b.holder_name, b.holder_email, b.tier_name, (b.seats || []).join('|'), b.total, b.currency, b.status, b.is_test_transaction, b.created_at])
            );
          });
          return;
        } else if (activeTab === 'races') {
          const { data, error } = await sb.from('races').select('id, round, season_year, name, city, date_label, is_published, data_source').order('season_year', { ascending: false }).order('round', { ascending: true });
          if (error) throw error;
          html = `
            <div class="table-wrap"><table class="sa-table">
              <thead><tr><th>Season</th><th>Rnd</th><th>Grand Prix</th><th>Dates</th><th>Source</th><th>Published</th></tr></thead>
              <tbody>${(data || []).map((r) => `<tr>
                <td>${r.season_year}</td>
                <td>${r.round}</td>
                <td><strong>${u.esc(r.name)}</strong><br/><span style="font-size:.68rem;color:#8f9ea6;">${u.esc(r.city)}</span></td>
                <td>${u.esc(r.date_label)}</td>
                <td><span class="mini-tag">${u.esc(r.data_source)}</span></td>
                <td><button type="button" class="chip-btn ${r.is_published ? 'is-active' : ''}" data-toggle-pub="${u.esc(r.id)}" data-cur="${r.is_published ? '1' : '0'}">${r.is_published ? 'Published' : 'Draft'}</button></td>
              </tr>`).join('')}</tbody>
            </table></div>
          `;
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
          html = rows.length === 0
            ? `<div class="empty-box">No refund requests.</div>`
            : `<div class="table-wrap"><table class="sa-table">
                <thead><tr><th>Booking</th><th>Amount</th><th>Reason</th><th>Status</th><th>Action</th></tr></thead>
                <tbody>${rows.map((r) => `<tr>
                  <td style="font-family:var(--font-mono);font-size:.7rem;">${u.esc(r.booking_id.slice(0, 8))}…</td>
                  <td>${u.formatMoney(r.amount_minor, r.currency, true)}</td>
                  <td>${u.esc(r.reason)}</td>
                  <td><span class="status-pill ${u.statusBadgeClass(r.status)}">${u.esc(r.status)}</span></td>
                  <td>${['REQUESTED', 'APPROVED'].includes(r.status) ? `<button type="button" class="btn-secondary-dark" data-init-refund="${u.esc(r.id)}">Initiate Refund</button>` : '—'}</td>
                </tr>`).join('')}</tbody>
              </table></div>`;
        } else if (activeTab === 'scanner') {
          html = `
            <div style="padding:1.2rem;border:1px solid #2a3230;border-radius:10px;background:#0d1113;">
              <div class="field-label" style="color:#00d2be;">Staff Ticket QR Verifier &amp; Atomic Check-In</div>
              <p style="font-size:.82rem;color:#9cb0b8;margin-bottom:1rem;">Enter the opaque QR verification token from a customer's ticket. Check-in is atomic and prevents duplicate entry.</p>
              <form id="adm-form-scan" class="form-grid">
                <input type="text" id="scan-token" class="bo-input" required placeholder="Paste opaque QR token (min 16 chars)" autocomplete="off" style="font-family:var(--font-mono);" />
                <div style="display:flex;gap:.65rem;flex-wrap:wrap;">
                  <button type="submit" class="btn-secondary-dark" data-mode="check">Verify Only</button>
                  <button type="button" class="book-btn" id="btn-scan-checkin">Verify &amp; Check In</button>
                </div>
              </form>
              <div id="scan-result" style="margin-top:1rem;">${scanResultHtml}</div>
            </div>
          `;
        } else if (activeTab === 'support') {
          const { data, error } = await sb.from('support_tickets').select('*').order('updated_at', { ascending: false }).limit(50);
          if (error) throw error;
          const rows = data || [];
          html = rows.length === 0
            ? `<div class="empty-box">No customer support tickets yet.</div>`
            : `<div class="table-wrap"><table class="sa-table">
                <thead><tr><th>Subject</th><th>Category</th><th>Status</th><th>Updated</th></tr></thead>
                <tbody>${rows.map((t) => `<tr>
                  <td>${u.esc(t.subject)}</td>
                  <td>${u.esc(t.category)}</td>
                  <td><span class="status-pill ${u.statusBadgeClass(t.status)}">${u.esc(t.status)}</span></td>
                  <td>${u.formatDateTime(t.updated_at)}</td>
                </tr>`).join('')}</tbody>
              </table></div>`;
        } else if (activeTab === 'audit') {
          const { data, error } = await sb.from('audit_logs').select('*').order('created_at', { ascending: false }).limit(60);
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
      } catch (err) {
        body.innerHTML = `${nav}<div class="form-error">${u.esc(err.message || 'Admin query failed.')}</div>`;
        bindNav();
      }
    }

    function bindNav() {
      body.querySelectorAll('[data-atab]').forEach((btn) => {
        btn.addEventListener('click', () => { activeTab = btn.dataset.atab; render(); });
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
        const payload = {
          code,
          type: document.getElementById('pr-type').value,
          value: Number(document.getElementById('pr-val').value),
          min_subtotal: Number(document.getElementById('pr-min').value) || 0,
          label: document.getElementById('pr-label').value.trim(),
          active: true,
          is_demo: false
        };
        const { error } = await sb.from('promo_codes').upsert(payload);
        if (error) return ctx.toast(error.message, true);
        ctx.toast(`Promo ${code} saved.`);
        render();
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
    }

    render();
  }

  window.SA_ADMIN = Object.freeze({ open: openAdminPortal });
})();
