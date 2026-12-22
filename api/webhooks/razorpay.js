'use strict';

const {
  getRazorpayEnv,
  sendJson,
  readRawBody,
  supabaseServiceFetch,
  verifyRazorpaySignature
} = require('../_lib/supabase');

// Idempotent Razorpay webhook handler (raw body HMAC-SHA256 verification).
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rzp = getRazorpayEnv();
  if (!rzp.webhookSecret) {
    return sendJson(res, 503, { error: 'Webhook secret not configured.' });
  }

  try {
    const raw = await readRawBody(req);
    const sig = String(req.headers['x-razorpay-signature'] || '');
    if (!verifyRazorpaySignature(raw, sig, rzp.webhookSecret)) {
      return sendJson(res, 401, { error: 'Invalid webhook signature.' });
    }

    const event = JSON.parse(raw.toString('utf8'));
    const eventId = String(req.headers['x-razorpay-event-id'] || event.id || `${event.event}:${event.created_at || Date.now()}`);
    const eventType = String(event.event || 'unknown');

    // Idempotency check
    const existing = await supabaseServiceFetch(`/rest/v1/webhook_events?select=id&provider=eq.razorpay&event_id=eq.${encodeURIComponent(eventId)}&limit=1`);
    if (Array.isArray(existing) && existing.length > 0) {
      return sendJson(res, 200, { ok: true, duplicate: true });
    }

    await supabaseServiceFetch('/rest/v1/webhook_events', {
      method: 'POST',
      body: {
        provider: 'razorpay',
        event_id: eventId,
        event_type: eventType,
        status: 'RECEIVED',
        payload_summary: { account_id: event.account_id || null }
      }
    });

    if (eventType === 'payment.captured') {
      const entity = event.payload?.payment?.entity;
      const bookingId = entity?.notes?.booking_id;
      if (bookingId && entity?.id && entity?.order_id) {
        await supabaseServiceFetch('/rest/v1/rpc/confirm_paid_booking', {
          method: 'POST',
          body: {
            p_booking_id: bookingId,
            p_provider: 'razorpay',
            p_provider_order_id: entity.order_id,
            p_provider_payment_id: entity.id,
            p_amount_minor: Number(entity.amount),
            p_currency: String(entity.currency || 'USD').toUpperCase(),
            p_is_test: rzp.isTest
          }
        });
      }
    } else if (eventType === 'payment.failed') {
      const entity = event.payload?.payment?.entity;
      const bookingId = entity?.notes?.booking_id;
      if (bookingId) {
        await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}&status=in.(PENDING,AWAITING_PAYMENT,PAYMENT_PROCESSING)`, {
          method: 'PATCH',
          body: { status: 'PAYMENT_FAILED', updated_at: new Date().toISOString() }
        });
      }
    } else if (eventType === 'refund.processed') {
      const entity = event.payload?.refund?.entity;
      if (entity?.id) {
        const updatedRefunds = await supabaseServiceFetch(`/rest/v1/refunds?provider_refund_id=eq.${encodeURIComponent(entity.id)}`, {
          method: 'PATCH',
          headers: { Prefer: 'return=representation' },
          body: { status: 'PROCESSED', updated_at: new Date().toISOString() }
        });
        const rRow = Array.isArray(updatedRefunds) ? updatedRefunds[0] : null;
        if (rRow?.booking_id) {
          await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(rRow.booking_id)}`, {
            method: 'PATCH',
            body: { status: 'REFUNDED', updated_at: new Date().toISOString() }
          });
          await supabaseServiceFetch(`/rest/v1/tickets?booking_id=eq.${encodeURIComponent(rRow.booking_id)}`, {
            method: 'PATCH',
            body: { status: 'REFUNDED' }
          });
        }
      }
    } else if (eventType === 'refund.failed') {
      const entity = event.payload?.refund?.entity;
      if (entity?.id) {
        await supabaseServiceFetch(`/rest/v1/refunds?provider_refund_id=eq.${encodeURIComponent(entity.id)}`, {
          method: 'PATCH',
          body: { status: 'FAILED', updated_at: new Date().toISOString() }
        });
      }
    }

    await supabaseServiceFetch(`/rest/v1/webhook_events?provider=eq.razorpay&event_id=eq.${encodeURIComponent(eventId)}`, {
      method: 'PATCH',
      body: { status: 'PROCESSED', processed_at: new Date().toISOString() }
    });

    return sendJson(res, 200, { ok: true });
  } catch (err) {
    console.error('razorpay webhook error:', err.message);
    return sendJson(res, 500, { error: 'Webhook processing error.' });
  }
};
