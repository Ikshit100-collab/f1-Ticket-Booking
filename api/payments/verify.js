'use strict';

const {
  getRazorpayEnv,
  sendJson,
  checkRateLimit,
  readJsonBody,
  getAuthenticatedUser,
  supabaseServiceFetch,
  verifyRazorpaySignature
} = require('../_lib/supabase');
const { sendEmail } = require('../_lib/email');

// Verifies Razorpay checkout signature server-side & confirms payment via service_role RPC.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (!checkRateLimit(req, 'pay-verify', 20, 60000)) {
    return sendJson(res, 429, { error: 'Too many requests.' });
  }

  const rzp = getRazorpayEnv();
  if (!rzp.configured) {
    return sendJson(res, 503, { error: 'Payment gateway is not configured.' });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required.' });

    const body = await readJsonBody(req);
    const bookingId = String(body.bookingId || '').trim();
    const orderId = String(body.razorpay_order_id || '').trim();
    const paymentId = String(body.razorpay_payment_id || '').trim();
    const signature = String(body.razorpay_signature || '').trim();

    if (!/^[0-9a-f-]{36}$/i.test(bookingId) || !orderId || !paymentId || !signature) {
      return sendJson(res, 400, { error: 'Missing or invalid payment verification fields.' });
    }

    const ok = verifyRazorpaySignature(`${orderId}|${paymentId}`, signature, rzp.keySecret);
    if (!ok) {
      return sendJson(res, 400, { error: 'Payment signature verification failed.' });
    }

    const rows = await supabaseServiceFetch(`/rest/v1/bookings?select=*&id=eq.${encodeURIComponent(bookingId)}&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    const booking = Array.isArray(rows) ? rows[0] : null;
    if (!booking) return sendJson(res, 404, { error: 'Booking not found.' });

    // Confirm captured amount/currency/order directly with Razorpay API
    const authHeader = 'Basic ' + Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');
    const payRes = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: authHeader }
    });
    const payData = await payRes.json();
    if (!payRes.ok || payData.order_id !== orderId) {
      return sendJson(res, 400, { error: 'Payment order mismatch with provider.' });
    }

    const expectedMinor = Math.round(Number(booking.total) * 100);
    if (Number(payData.amount) !== expectedMinor || String(payData.currency || '').toUpperCase() !== String(booking.currency || 'USD').toUpperCase()) {
      return sendJson(res, 400, { error: 'Payment amount or currency mismatch.' });
    }

    if (payData.status !== 'captured') {
      await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(booking.id)}`, {
        method: 'PATCH',
        body: { status: 'PAYMENT_PROCESSING', updated_at: new Date().toISOString() }
      }).catch(() => {});
      return sendJson(res, 202, {
        ok: false,
        pending: true,
        status: payData.status,
        message: 'Payment is authorized/processing and awaiting final capture confirmation from the payment provider.'
      });
    }

    const result = await supabaseServiceFetch('/rest/v1/rpc/confirm_paid_booking', {
      method: 'POST',
      body: {
        p_booking_id: booking.id,
        p_provider: 'razorpay',
        p_provider_order_id: orderId,
        p_provider_payment_id: paymentId,
        p_amount_minor: Number(payData.amount),
        p_currency: String(payData.currency || 'USD').toUpperCase(),
        p_is_test: rzp.isTest
      }
    });

    if (result?.conflict) {
      return sendJson(res, 409, {
        ok: false,
        conflict: true,
        reason: result.reason,
        message: 'Seats were sold after your hold expired. Your payment is recorded and a refund request has been queued.'
      });
    }

    if (!result?.alreadyConfirmed && result?.booking?.holder_email) {
      await sendEmail({
        userId: user.id,
        to: result.booking.holder_email,
        subject: `Silver Arrow Booking Confirmed — ${result.booking.reference}`,
        template: 'booking_confirmed',
        html: `<h2>Booking Confirmed${rzp.isTest ? ' (SANDBOX TEST)' : ''}</h2>
               <p>Reference: <strong>${result.booking.reference}</strong></p>
               <p>Event: ${result.booking.race_name} (${result.booking.date_label})</p>
               <p>Tickets issued: ${result.booking.quantity}. Sign in to My Dashboard → Tickets to view your verifiable digital passes.</p>`
      }).catch(() => {});
    }

    return sendJson(res, 200, { ok: true, ...result });
  } catch (err) {
    console.error('verify-payment error:', err.message);
    return sendJson(res, err.status || 500, { error: 'Payment verification failed.' });
  }
};
