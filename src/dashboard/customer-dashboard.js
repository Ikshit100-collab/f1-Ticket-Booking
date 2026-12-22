// Silver Arrow — Customer Dashboard (Overview, Bookings, Tickets, Wishlist, Payments, Notifications, Support, Profile)
(() => {
  'use strict';

  const U = () => window.SA_UTILS;

  const TABS = [
    { id: 'overview',      label: 'Overview' },
    { id: 'bookings',      label: 'Bookings' },
    { id: 'tickets',       label: 'Tickets' },
    { id: 'wishlist',      label: 'Wishlist' },
    { id: 'payments',      label: 'Payments' },
    { id: 'notifications', label: 'Alerts' },
    { id: 'support',       label: 'Support' },
    { id: 'profile',       label: 'Profile' }
  ];

  async function openDashboard(initialTab = 'overview', ctx) {
    const { sb, user, openModal } = ctx;
    if (!user || !sb) {
      ctx.openAuthModal('login');
      return;
    }

    const body = document.getElementById('dashboard-modal-body');
    if (!body) return;
    let activeTab = TABS.some((t) => t.id === initialTab) ? initialTab : 'overview';
    let selectedTicketId = null;

    openModal('modal-dashboard');

    async function render() {
      const u = U();
      const navHtml = `<div class="dash-nav" role="tablist">${TABS.map((t) => `
        <button type="button" class="dash-tab ${activeTab === t.id ? 'is-active' : ''}" data-dtab="${t.id}">${t.label}</button>
      `).join('')}</div>`;

      body.innerHTML = `${navHtml}<div style="padding:2rem;text-align:center;color:#98a6af;font-family:var(--font-mono);font-size:.78rem;">Loading ${activeTab}…</div>`;
      bindNav();

      try {
        let contentHtml = '';

        if (activeTab === 'overview') {
          const [{ data: bookings }, { count: ticketCount }, { count: notifCount }, { data: wishRows }] = await Promise.all([
            sb.from('bookings').select('id, status, race_name, reference, total, currency, date_label').eq('user_id', user.id).order('created_at', { ascending: false }).limit(5),
            sb.from('tickets').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('status', 'VALID'),
            sb.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', user.id).eq('is_read', false),
            sb.from('wishlists').select('race_id').eq('user_id', user.id)
          ]);
          const list = bookings || [];
          const awaiting = list.filter((b) => ['AWAITING_PAYMENT', 'PENDING', 'PAYMENT_PROCESSING'].includes(b.status)).length;
          contentHtml = `
            <div class="kpi-grid">
              <div class="kpi-card"><span>Active Tickets</span><strong>${ticketCount || 0}</strong></div>
              <div class="kpi-card"><span>Awaiting Payment</span><strong>${awaiting}</strong></div>
              <div class="kpi-card"><span>Saved Races</span><strong>${(wishRows || []).length}</strong></div>
              <div class="kpi-card"><span>Unread Alerts</span><strong>${notifCount || 0}</strong></div>
            </div>
            <div class="field-label" style="margin-top:1.25rem;">Recent Bookings</div>
            ${list.length === 0
              ? `<div class="empty-box">No bookings yet. Browse the race calendar to reserve your seats.</div>`
              : `<div class="form-grid" style="gap:.6rem;">${list.map((b) => `
                  <div class="mini-row">
                    <div>
                      <span class="booking-ref">${u.esc(b.reference)}</span>
                      <div style="font-weight:600;color:#fff;">${u.esc(b.race_name)}</div>
                      <div style="font-size:.74rem;color:#8f9ea6;">${u.esc(b.date_label)}</div>
                    </div>
                    <div style="text-align:right;">
                      <span class="status-pill ${u.statusBadgeClass(b.status)}">${u.esc(u.statusLabel(b.status))}</span>
                      <div style="font-family:var(--font-mono);font-size:.82rem;margin-top:.3rem;color:#fff;">${u.formatMoney(b.total, b.currency)}</div>
                    </div>
                  </div>`).join('')}</div>`}
          `;
        } else if (activeTab === 'bookings') {
          const { data, error } = await sb.from('bookings').select('*').eq('user_id', user.id).order('created_at', { ascending: false });
          if (error) throw error;
          const rows = data || [];
          contentHtml = rows.length === 0
            ? `<div class="empty-box">No bookings found for your account yet.</div>`
            : `<div class="form-grid" style="gap:.85rem;">${rows.map((b) => `
                <div class="booking-card ${b.status === 'CANCELLED' ? 'is-cancelled' : ''}">
                  <div class="booking-card-top">
                    <div>
                      <span class="booking-ref">${u.esc(b.reference)}${b.is_test_transaction ? ' · SANDBOX TEST' : ''}</span>
                      <div style="font-family:'Space Grotesk',sans-serif;font-size:1.1rem;font-weight:700;color:#fff;">${u.esc(b.race_name)}</div>
                      <div style="font-size:.76rem;color:#98a6af;">${u.esc(b.circuit)} · ${u.esc(b.date_label)}</div>
                    </div>
                    <span class="status-pill ${u.statusBadgeClass(b.status)}">${u.esc(u.statusLabel(b.status))}</span>
                  </div>
                  <div class="booking-meta-grid">
                    <div><span>Category</span><strong>${u.esc(b.tier_name)}</strong></div>
                    <div><span>Pass</span><strong>${u.esc(b.pass_label)}</strong></div>
                    <div><span>Seats</span><strong>${u.esc((b.seats || []).join(', '))}</strong></div>
                    <div><span>Total</span><strong>${u.formatMoney(b.total, b.currency)}</strong></div>
                  </div>
                  <div style="display:flex;flex-wrap:wrap;justify-content:space-between;gap:.65rem;align-items:center;">
                    <div style="display:flex;gap:.5rem;flex-wrap:wrap;">
                      <button type="button" class="btn-secondary-dark" data-open-booking-summary="${u.esc(b.id)}">View Summary</button>
                      ${['AWAITING_PAYMENT', 'PAYMENT_FAILED'].includes(b.status)
                        ? `<button type="button" class="book-btn" data-pay-booking="${u.esc(b.id)}">Pay Now</button>`
                        : ''}
                    </div>
                    ${['PENDING', 'AWAITING_PAYMENT', 'PAYMENT_FAILED', 'CONFIRMED'].includes(b.status)
                      ? `<button type="button" class="btn-danger-outline" data-cancel-booking="${u.esc(b.id)}">${b.status === 'CONFIRMED' ? 'Request Cancel / Refund' : 'Cancel Hold'}</button>`
                      : ''}
                  </div>
                </div>`).join('')}</div>`;
        } else if (activeTab === 'tickets') {
          const { data, error } = await sb.from('tickets').select('*').eq('user_id', user.id).order('issued_at', { ascending: false });
          if (error) throw error;
          const tickets = data || [];
          contentHtml = tickets.length === 0
            ? `<div class="empty-box">No verified entry tickets issued yet. Digital tickets are generated automatically only after a payment is verified by the payment provider.</div>`
            : `<div class="form-grid" style="gap:.85rem;">${tickets.map((t) => `
                <div class="booking-card">
                  <div class="booking-card-top">
                    <div>
                      <span class="booking-ref">${u.esc(t.ticket_code)}</span>
                      <div style="font-family:'Space Grotesk',sans-serif;font-size:1.08rem;font-weight:700;color:#fff;">${u.esc(t.tier_name)} — Seat ${u.esc(t.seat_code)}</div>
                      <div style="font-size:.76rem;color:#98a6af;">Race: ${u.esc(t.race_id)} · Holder: ${u.esc(t.holder_name)}</div>
                    </div>
                    <span class="status-pill ${u.statusBadgeClass(t.status)}">${u.esc(t.status)}</span>
                  </div>
                  <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:.65rem;">
                    <span style="font-size:.74rem;color:#8f9ea6;">Opaque QR verification token contains zero personal customer data.</span>
                    ${['VALID', 'CHECKED_IN'].includes(t.status)
                      ? `<button type="button" class="book-btn" data-view-ticket-pass="${u.esc(t.id)}">View Pass &amp; QR</button>`
                      : ''}
                  </div>
                </div>`).join('')}</div>`;
        } else if (activeTab === 'wishlist') {
          const { data, error } = await sb.from('wishlists').select('race_id, created_at').eq('user_id', user.id).order('created_at', { ascending: false });
          if (error) throw error;
          const rows = data || [];
          contentHtml = rows.length === 0
            ? `<div class="empty-box">Your wishlist is empty. Save Grand Prix weekends from any race detail page.</div>`
            : `<div class="form-grid" style="gap:.65rem;">${rows.map((w) => {
                const race = ctx.races.find((r) => r.id === w.race_id);
                return `<div class="mini-row">
                  <div>
                    <div style="font-weight:700;color:#fff;">${u.esc(race ? race.name : w.race_id)}</div>
                    <div style="font-size:.74rem;color:#8f9ea6;">${race ? `${u.esc(race.circuit)} · ${u.esc(race.dateLabel)}` : ''}</div>
                  </div>
                  <div style="display:flex;gap:.5rem;">
                    ${race ? `<button type="button" class="book-btn" data-wl-book="${u.esc(race.id)}">Book</button>` : ''}
                    <button type="button" class="btn-danger-outline" data-wl-rm="${u.esc(w.race_id)}">Remove</button>
                  </div>
                </div>`;
              }).join('')}</div>`;
        } else if (activeTab === 'payments') {
          const { data, error } = await sb.from('payments').select('id, provider, provider_order_id, provider_payment_id, amount_minor, currency, status, is_test, created_at').eq('user_id', user.id).order('created_at', { ascending: false });
          if (error) throw error;
          const rows = data || [];
          contentHtml = rows.length === 0
            ? `<div class="empty-box">No verified payment transactions yet. No raw card numbers or CVVs are ever stored.</div>`
            : `<div class="table-wrap"><table class="sa-table">
                <thead><tr><th>Date</th><th>Provider</th><th>Order Ref</th><th>Amount</th><th>Status</th></tr></thead>
                <tbody>${rows.map((p) => `<tr>
                  <td>${u.formatDateTime(p.created_at)}</td>
                  <td>${u.esc(p.provider)}${p.is_test ? ' <span class="mini-tag">TEST</span>' : ''}</td>
                  <td style="font-family:var(--font-mono);font-size:.72rem;">${u.esc(p.provider_order_id || '—')}</td>
                  <td>${u.formatMoney(p.amount_minor, p.currency, true)}</td>
                  <td><span class="status-pill ${u.statusBadgeClass(p.status)}">${u.esc(p.status)}</span></td>
                </tr>`).join('')}</tbody>
              </table></div>`;
        } else if (activeTab === 'notifications') {
          const { data, error } = await sb.from('notifications').select('*').eq('user_id', user.id).order('created_at', { ascending: false }).limit(25);
          if (error) throw error;
          const rows = data || [];
          contentHtml = rows.length === 0
            ? `<div class="empty-box">You have no notifications yet.</div>`
            : `<div class="form-grid" style="gap:.6rem;">${rows.map((n) => `
                <div class="mini-row" style="${n.is_read ? 'opacity:.68;' : 'border-color:rgba(0,210,190,0.45);'}">
                  <div>
                    <div style="font-weight:600;color:#fff;font-size:.88rem;">${u.esc(n.title)}</div>
                    <div style="font-size:.78rem;color:#b4c0c6;">${u.esc(n.body)}</div>
                    <div style="font-size:.68rem;color:#7d8f96;margin-top:.2rem;">${u.formatDateTime(n.created_at)}</div>
                  </div>
                  ${!n.is_read ? `<button type="button" class="link-btn" data-mark-read="${u.esc(n.id)}">Mark read</button>` : ''}
                </div>`).join('')}</div>`;
        } else if (activeTab === 'support') {
          const { data: tks, error } = await sb.from('support_tickets').select('*').eq('user_id', user.id).order('updated_at', { ascending: false });
          if (error) throw error;
          const tickets = tks || [];
          let threadHtml = '';
          if (selectedTicketId) {
            const { data: msgs } = await sb.from('support_messages').select('*').eq('ticket_id', selectedTicketId).order('created_at', { ascending: true });
            const activeT = tickets.find((x) => x.id === selectedTicketId);
            threadHtml = `
              <div style="margin-top:1rem;padding:1rem;border:1px solid #2a3230;border-radius:8px;background:#0b0f11;">
                <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:.75rem;">
                  <strong style="color:#fff;">${u.esc(activeT?.subject || 'Ticket')}</strong>
                  <button type="button" class="link-btn" id="sup-close-thread">Close thread</button>
                </div>
                <div class="form-grid" style="gap:.5rem;margin-bottom:.85rem;">
                  ${(msgs || []).map((m) => `<div class="msg-bubble ${m.sender_role === 'customer' ? 'is-me' : 'is-staff'}"><span class="msg-meta">${u.esc(m.sender_role)} · ${u.formatDateTime(m.created_at)}</span><div>${u.esc(m.body)}</div></div>`).join('') || '<div style="font-size:.8rem;color:#8f9ea6;">No messages yet.</div>'}
                </div>
                <form id="form-sup-reply" class="promo-inline">
                  <input type="text" id="sup-reply-text" class="bo-input" required placeholder="Write a message to support…" />
                  <button type="submit" class="book-btn">Send</button>
                </form>
              </div>
            `;
          }
          contentHtml = `
            <form id="form-new-support" class="form-grid" style="padding:1rem;border:1px solid #2a3230;border-radius:8px;background:#0d1113;margin-bottom:1.1rem;">
              <div class="field-label" style="margin:0;color:#00d2be;">Open a Support Request</div>
              <div class="form-row-2">
                <input type="text" id="sup-subject" class="bo-input" required placeholder="Subject (e.g. Refund question)" />
                <select id="sup-category" class="bo-input">
                  <option value="booking">Booking</option>
                  <option value="payment">Payment / Refund</option>
                  <option value="ticket">Ticket / QR</option>
                  <option value="account">Account</option>
                </select>
              </div>
              <textarea id="sup-body" class="bo-input" rows="2" required placeholder="Describe how we can help…"></textarea>
              <button type="submit" class="book-btn" style="justify-self:start;">Submit Support Ticket</button>
            </form>
            ${tickets.length === 0
              ? `<div class="empty-box">No support tickets submitted yet.</div>`
              : `<div class="form-grid" style="gap:.55rem;">${tickets.map((t) => `
                  <div class="mini-row">
                    <div>
                      <div style="font-weight:600;color:#fff;">${u.esc(t.subject)}</div>
                      <div style="font-size:.72rem;color:#8f9ea6;">${u.esc(t.category)} · ${u.formatDateTime(t.updated_at)}</div>
                    </div>
                    <div style="display:flex;align-items:center;gap:.6rem;">
                      <span class="status-pill ${u.statusBadgeClass(t.status)}">${u.esc(t.status)}</span>
                      <button type="button" class="btn-secondary-dark" data-open-thread="${u.esc(t.id)}">Open</button>
                    </div>
                  </div>`).join('')}</div>`}
            ${threadHtml}
          `;
        } else if (activeTab === 'profile') {
          contentHtml = `
            <form id="dash-form-profile" class="form-grid" style="padding-bottom:1.2rem;border-bottom:1px solid #242b29;margin-bottom:1.2rem;">
              <div class="field-label" style="margin:0;color:#00d2be;">Profile Details</div>
              <div>
                <label class="field-label" for="dp-name">Full Name</label>
                <input type="text" id="dp-name" class="bo-input" required value="${u.esc(user.name)}" />
              </div>
              <div class="form-row-2">
                <div>
                  <label class="field-label" for="dp-phone">Phone</label>
                  <input type="tel" id="dp-phone" class="bo-input" value="${u.esc(user.phone || '')}" />
                </div>
                <div>
                  <label class="field-label" for="dp-country">Country</label>
                  <input type="text" id="dp-country" class="bo-input" value="${u.esc(user.country || '')}" />
                </div>
              </div>
              <div>
                <label class="field-label" for="dp-driver">Favorite Driver</label>
                <select id="dp-driver" class="bo-input">
                  <option value="George Russell #63" ${user.favoriteDriver === 'George Russell #63' ? 'selected' : ''}>George Russell #63</option>
                  <option value="Kimi Antonelli #12" ${user.favoriteDriver === 'Kimi Antonelli #12' ? 'selected' : ''}>Kimi Antonelli #12</option>
                </select>
              </div>
              <button type="submit" class="book-btn" style="justify-self:start;">Save Profile</button>
            </form>
            <form id="dash-form-pw" class="form-grid">
              <div class="field-label" style="margin:0;color:#00d2be;">Account Security — Change Password</div>
              <div class="form-row-2">
                <input type="password" id="dp-new-pw" class="bo-input" required minlength="8" placeholder="New password (8+ chars)" autocomplete="new-password" />
                <button type="submit" class="btn-secondary-dark">Update Password</button>
              </div>
              <p style="font-size:.76rem;color:#8f9ea6;">Role: <strong style="color:#56fae5;">${u.esc(ctx.role || 'customer')}</strong> · Email: ${u.esc(user.email)}</p>
            </form>
            <div class="danger-zone">
              <div class="field-label" style="margin:0 0 .35rem;color:#ff8e86;">Account Deletion Request</div>
              <p style="font-size:.78rem;color:#c5d1d6;margin-bottom:.75rem;">Submit a permanent account deletion request. For booking reconciliation and refund compliance, an administrator reviews requests and records completion in the audit log.</p>
              <form id="dash-form-delete" class="promo-inline">
                <input type="text" id="dp-del-reason" class="bo-input" placeholder="Optional reason for leaving" />
                <button type="submit" class="btn-danger-outline">Request Deletion</button>
              </form>
            </div>
          `;
        }

        body.innerHTML = `${navHtml}<div class="dash-content">${contentHtml}</div>`;
        bindNav();
        bindContentEvents();
      } catch (err) {
        body.innerHTML = `${navHtml}<div class="form-error">${u.esc(err.message || 'Unable to load dashboard data. Run supabase/migrations/002_production_upgrade.sql first.')}</div>`;
        bindNav();
      }
    }

    function bindNav() {
      body.querySelectorAll('[data-dtab]').forEach((btn) => {
        btn.addEventListener('click', () => { activeTab = btn.dataset.dtab; selectedTicketId = null; render(); });
      });
    }

    function bindContentEvents() {
      body.querySelectorAll('[data-open-booking-summary]').forEach((btn) => {
        btn.addEventListener('click', () => ctx.openBookingSummaryById(btn.dataset.openBookingSummary));
      });
      body.querySelectorAll('[data-view-ticket-pass]').forEach((btn) => {
        btn.addEventListener('click', () => ctx.openTicketPassById?.(btn.dataset.viewTicketPass));
      });
      body.querySelectorAll('[data-pay-booking]').forEach((btn) => {
        btn.addEventListener('click', () => ctx.initiatePaymentForBooking(btn.dataset.payBooking));
      });
      body.querySelectorAll('[data-cancel-booking]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          if (!confirm('Cancel this reservation or request a refund?')) return;
          try {
            const { error } = await sb.rpc('cancel_booking', { p_booking_id: btn.dataset.cancelBooking });
            if (error) throw error;
            ctx.toast('Booking status updated.');
            await ctx.refreshAll();
            render();
          } catch (err) {
            ctx.toast(err.message || 'Cancellation failed.', true);
          }
        });
      });
      body.querySelectorAll('[data-wl-book]').forEach((btn) => {
        btn.addEventListener('click', () => { ctx.closeModal('modal-dashboard'); ctx.openBookingWizard(btn.dataset.wlBook); });
      });
      body.querySelectorAll('[data-wl-rm]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await ctx.toggleWishlist(btn.dataset.wlRm);
          render();
        });
      });
      body.querySelectorAll('[data-mark-read]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          await sb.from('notifications').update({ is_read: true }).eq('id', btn.dataset.markRead);
          render();
        });
      });
      body.querySelector('#form-new-support')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const subject = document.getElementById('sup-subject').value.trim();
          const category = document.getElementById('sup-category').value;
          const text = document.getElementById('sup-body').value.trim();
          const { data: tk, error } = await sb.from('support_tickets').insert({ user_id: user.id, subject, category }).select('*').single();
          if (error) throw error;
          await sb.from('support_messages').insert({ ticket_id: tk.id, sender_id: user.id, sender_role: 'customer', body: text });
          selectedTicketId = tk.id;
          ctx.toast('Support ticket submitted.');
          render();
        } catch (err) {
          ctx.toast(err.message || 'Failed to submit ticket.', true);
        }
      });
      body.querySelectorAll('[data-open-thread]').forEach((btn) => {
        btn.addEventListener('click', () => { selectedTicketId = btn.dataset.openThread; render(); });
      });
      body.querySelector('#sup-close-thread')?.addEventListener('click', () => { selectedTicketId = null; render(); });
      body.querySelector('#form-sup-reply')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const text = document.getElementById('sup-reply-text').value.trim();
        if (!text) return;
        await sb.from('support_messages').insert({ ticket_id: selectedTicketId, sender_id: user.id, sender_role: 'customer', body: text });
        render();
      });
      body.querySelector('#dash-form-profile')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const updates = {
            id: user.id,
            email: user.email,
            name: document.getElementById('dp-name').value.trim(),
            phone: document.getElementById('dp-phone').value.trim(),
            country: document.getElementById('dp-country').value.trim(),
            favorite_driver: document.getElementById('dp-driver').value,
            updated_at: new Date().toISOString()
          };
          const { error } = await sb.from('profiles').upsert(updates);
          if (error) throw error;
          ctx.updateUserLocal(updates);
          ctx.toast('Profile saved.');
        } catch (err) {
          ctx.toast(err.message || 'Failed to save profile.', true);
        }
      });
      body.querySelector('#dash-form-pw')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          const { error } = await sb.auth.updateUser({ password: document.getElementById('dp-new-pw').value });
          if (error) throw error;
          ctx.toast('Password updated.');
        } catch (err) {
          ctx.toast(err.message || 'Password update failed.', true);
        }
      });
      body.querySelector('#dash-form-delete')?.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!confirm('Submit a permanent account deletion request?')) return;
        try {
          const reason = document.getElementById('dp-del-reason')?.value.trim() || '';
          const { error } = await sb.rpc('request_account_deletion', { p_reason: reason });
          if (error) throw error;
          ctx.toast('Account deletion request logged with support.');
        } catch (err) {
          ctx.toast(err.message || 'Failed to submit deletion request (run migration 003 first).', true);
        }
      });
    }

    render();
  }

  window.SA_DASHBOARD = Object.freeze({ open: openDashboard });
})();
