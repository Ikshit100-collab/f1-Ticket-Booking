'use strict';

const {
  getSupabaseEnv,
  getRazorpayEnv,
  sendJson,
  checkRateLimit,
  readJsonBody,
  getAuthenticatedUser,
  supabaseServiceFetch
} = require('../_lib/supabase');

// Server-side payment order creation (Razorpay).
// Reads authoritative booking total directly from Supabase — never trusts browser amounts.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (!checkRateLimit(req, 'pay-order', 20, 60000)) {
    return sendJson(res, 429, { error: 'Too many requests. Please wait a moment.' });
  }

  const rzp = getRazorpayEnv();
  if (!rzp.configured) {
    return sendJson(res, 503, {
      error: 'Payment gateway is not configured on this deployment. Your reservation remains AWAITING PAYMENT with no charge taken.',
      code: 'PAYMENT_PROVIDER_UNCONFIGURED'
    });
  }

  if (!getSupabaseEnv().configured) {
    return sendJson(res, 503, { error: 'Server database credentials are not configured.' });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required.' });

    const body = await readJsonBody(req);
    const bookingId = String(body.bookingId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(bookingId)) {
      return sendJson(res, 400, { error: 'Invalid booking ID.' });
    }

    const rows = await supabaseServiceFetch(`/rest/v1/bookings?select=*&id=eq.${encodeURIComponent(bookingId)}&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    const booking = Array.isArray(rows) ? rows[0] : null;
    if (!booking) return sendJson(res, 404, { error: 'Booking not found.' });

    if (booking.status === 'CONFIRMED') {
      return sendJson(res, 409, { error: 'Booking is already paid and confirmed.' });
    }
    if (!['PENDING', 'AWAITING_PAYMENT', 'PAYMENT_FAILED'].includes(booking.status)) {
      return sendJson(res, 409, { error: `Cannot start payment for booking in status ${booking.status}.` });
    }

    const amountMinor = Math.round(Number(booking.total) * 100);
    const currency = String(booking.currency || 'USD').toUpperCase();
    const authHeader = 'Basic ' + Buffer.from(`${rzp.keyId}:${rzp.keySecret}`).toString('base64');

    const orderRes = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        amount: amountMinor,
        currency,
        receipt: booking.reference,
        notes: {
          booking_id: booking.id,
          user_id: user.id,
          race_id: booking.race_id
        }
      })
    });

    const orderData = await orderRes.json();
    if (!orderRes.ok || !orderData?.id) {
      return sendJson(res, 502, { error: orderData?.error?.description || 'Failed to create payment order with provider.' });
    }

    await supabaseServiceFetch('/rest/v1/payments', {
      method: 'POST',
      body: {
        booking_id: booking.id,
        user_id: user.id,
        provider: 'razorpay',
        provider_order_id: orderData.id,
        amount_minor: amountMinor,
        currency,
        status: 'CREATED',
        is_test: rzp.isTest
      }
    });

    await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(booking.id)}`, {
      method: 'PATCH',
      body: { status: 'PAYMENT_PROCESSING', updated_at: new Date().toISOString() }
    });

    return sendJson(res, 200, {
      provider: 'razorpay',
      keyId: rzp.keyId,
      orderId: orderData.id,
      amount: amountMinor,
      currency,
      reference: booking.reference,
      isTest: rzp.isTest
    });
  } catch (err) {
    console.error('create-order error:', err.message);
    return sendJson(res, err.status || 500, { error: 'Unable to initiate payment order.' });
  }
};
