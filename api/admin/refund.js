'use strict';

const {
  getRazorpayEnv,
  sendJson,
  readJsonBody,
  getAuthenticatedUser,
  supabaseServiceFetch
} = require('../_lib/supabase');

// Admin-only refund initiation (never marks REFUNDED until provider confirms via webhook).
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
    if (!['admin', 'super_admin'].includes(user.role)) {
      return sendJson(res, 403, { error: 'Administrator privileges required.' });
    }

    const rzp = getRazorpayEnv();
    if (!rzp.configured) {
      return sendJson(res, 503, { error: 'Payment provider credentials not configured. Process refunds manually or add Razorpay keys.' });
    }

    const body = await readJsonBody(req);
    const refundId = String(body.refundId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(refundId)) {
      return sendJson(res, 400, { error: 'Invalid refund request ID.' });
    }

    const rows = await supabaseServiceFetch(`/rest/v1/refunds?select=*&id=eq.${encodeURIComponent(refundId)}&limit=1`);
    const refund = Array.isArray(rows) ? rows[0] : null;
    if (!refund) return sendJson(res, 404, { error: 'Refund request not found.' });
    if (!['REQUESTED', 'APPROVED'].includes(refund.status)) {
      return sendJson(res, 409, { error: `Refund cannot be initiated from status ${refund.status}.` });
    }

    const payRows = await supabaseServiceFetch(`/rest/v1/payments?select=*&booking_id=eq.${encodeURIComponent(refund.booking_id)}&status=eq.CAPTURED&limit=1`);
    const payment = Array.isArray(payRows) ? payRows[0] : null;
    if (!payment?.provider_payment_id) {
      return sendJson(res, 409, { error: 'No captured provider payment found for this booking.' });
    }

    const authHeader = 'Basic ' + Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');
    const rzpRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(payment.provider_payment_id)}/refund`, {
      method: 'POST',
      headers: { Authorization: authHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: Number(refund.amount_minor) })
    });
    const rzpData = await rzpRes.json();
    if (!rzpRes.ok || !rzpData?.id) {
      return sendJson(res, 502, { error: rzpData?.error?.description || 'Provider refund request failed.' });
    }

    await supabaseServiceFetch(`/rest/v1/refunds?id=eq.${encodeURIComponent(refund.id)}`, {
      method: 'PATCH',
      body: {
        provider_refund_id: rzpData.id,
        status: 'PENDING',
        reviewed_by: user.id,
        updated_at: new Date().toISOString()
      }
    });

    await supabaseServiceFetch('/rest/v1/audit_logs', {
      method: 'POST',
      body: {
        actor_id: user.id,
        actor_role: user.role,
        action: 'refund.initiated',
        entity_type: 'refund',
        entity_id: refund.id,
        details: { providerRefundId: rzpData.id, amountMinor: refund.amount_minor }
      }
    });

    return sendJson(res, 200, { ok: true, status: 'PENDING', providerRefundId: rzpData.id });
  } catch (err) {
    console.error('admin refund error:', err.message);
    return sendJson(res, err.status || 500, { error: 'Refund initiation failed.' });
  }
};
