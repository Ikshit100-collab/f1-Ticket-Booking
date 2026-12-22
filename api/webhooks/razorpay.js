'use strict';

const {
  getRazorpayEnv,
  sendJson,
  readRawBody,
  supabaseServiceFetch,
  verifyRazorpaySignature
} = require('../_lib/supabase');
const { sendEmail } = require('../_lib/email');

// Idempotent Razorpay webhook handler (raw body HMAC-SHA256 verification).
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const rzp = getRazorpayEnv();
  if (!rzp.webhookSecret) {
    return sendJson(res, 503, { error: 'Webhook secret not configured.' });
  }

  let eventId = null;
  try {
    const raw = await readRawBody(req);
    const sig = String(req.headers['x-razorpay-signature'] || '');
    if (!verifyRazorpaySignature(raw, sig, rzp.webhookSecret)) {
      return sendJson(res, 401, { error: 'Invalid webhook signature.' });
    }

    const event = JSON.parse(raw.toString('utf8'));
    eventId = String(req.headers['x-razorpay-event-id'] || event.id || `${event.event}:${event.created_at || Date.now()}`);
    const eventType = String(event.event || 'unknown');

    // Atomic idempotency insert — duplicate concurrent delivery hits unique constraint (409)
    try {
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
    } catch (dupErr) {
      if (dupErr.status === 409) {
        return sendJson(res, 200, { ok: true, duplicate: true });
      }
      throw dupErr;
    }

    if (eventType === 'payment.captured') {
      const entity = event.payload?.payment?.entity;
      const bookingId = entity?.notes?.booking_id;
      if (bookingId && entity?.id && entity?.order_id) {
        const result = await supabaseServiceFetch('/rest/v1/rpc/confirm_paid_booking', {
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
        if (!result?.alreadyConfirmed && !result?.conflict && result?.booking?.holder_email) {
          await sendEmail({
            userId: result.booking.user_id,
            to: result.booking.holder_email,
            subject: `Silver Arrow Booking Confirmed — ${result.booking.reference}`,
            template: 'booking_confirmed_webhook',
            html: `<h2>Booking Confirmed${rzp.isTest ? ' (SANDBOX TEST)' : ''}</h2>
                   <p>Reference: <strong>${result.booking.reference}</strong></p>
                   <p>Event: ${result.booking.race_name}</p>`
          }).catch(() => {});
        }
      }
    } else if (eventType === 'payment.authorized') {
      const entity = event.payload?.payment?.entity;
      const bookingId = entity?.notes?.booking_id;
      if (bookingId) {
        await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(bookingId)}&status=in.(PENDING,AWAITING_PAYMENT)`, {
          method: 'PATCH',
          body: { status: 'PAYMENT_PROCESSING', updated_at: new Date().toISOString() }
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
        if (entity?.order_id) {
          await supabaseServiceFetch(`/rest/v1/payments?provider_order_id=eq.${encodeURIComponent(entity.order_id)}`, {
            method: 'PATCH',
            body: {
              status: 'FAILED',
              failure_reason: String(entity.error_description || 'Payment failed').slice(0, 300),
              updated_at: new Date().toISOString()
            }
          }).catch(() => {});
        }
      }
    } else if (eventType === 'refund.processed') {
      const entity = event.payload?.refund?.entity;
      if (entity?.id) {
        await supabaseServiceFetch('/rest/v1/rpc/complete_refund', {
          method: 'POST',
          body: {
            p_provider_refund_id: entity.id,
            p_amount_minor: Number.isFinite(Number(entity.amount)) ? Number(entity.amount) : null
          }
        });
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
    if (eventId) {
      await supabaseServiceFetch(`/rest/v1/webhook_events?provider=eq.razorpay&event_id=eq.${encodeURIComponent(eventId)}`, {
        method: 'PATCH',
        body: { status: 'FAILED', payload_summary: { error: String(err.message).slice(0, 200) } }
      }).catch(() => {});
    }
    return sendJson(res, 500, { error: 'Webhook processing error.' });
  }
};
