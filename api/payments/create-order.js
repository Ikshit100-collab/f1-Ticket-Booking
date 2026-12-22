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
// Safe to retry: reuses an existing open CREATED order if amount/currency still match.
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

    // Expire stale holds first so expired reservations cannot silently start new orders
    await supabaseServiceFetch('/rest/v1/rpc/release_expired_holds', { method: 'POST', body: {} }).catch(() => {});

    const rows = await supabaseServiceFetch(`/rest/v1/bookings?select=*&id=eq.${encodeURIComponent(bookingId)}&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    const booking = Array.isArray(rows) ? rows[0] : null;
    if (!booking) return sendJson(res, 404, { error: 'Booking not found.' });

    if (booking.status === 'CONFIRMED') {
      return sendJson(res, 409, { error: 'Booking is already paid and confirmed.' });
    }
    if (booking.status === 'EXPIRED') {
      return sendJson(res, 409, { error: 'Seat hold expired before payment started. Please start a new reservation.', code: 'HOLD_EXPIRED' });
    }
    if (!['PENDING', 'AWAITING_PAYMENT', 'PAYMENT_FAILED', 'PAYMENT_PROCESSING'].includes(booking.status)) {
      return sendJson(res, 409, { error: `Cannot start payment for booking in status ${booking.status}.` });
    }

    // Verify associated seat hold is still active if present
    if (booking.hold_id) {
      const holdRows = await supabaseServiceFetch(`/rest/v1/seat_holds?select=status,expires_at&id=eq.${encodeURIComponent(booking.hold_id)}&limit=1`);
      const hold = Array.isArray(holdRows) ? holdRows[0] : null;
      if (hold && (hold.status !== 'ACTIVE' || new Date(hold.expires_at).getTime() <= Date.now())) {
        return sendJson(res, 409, { error: 'Your 10-minute seat hold has expired. Please re-select seats.', code: 'HOLD_EXPIRED' });
      }
    }

    const amountMinor = Math.round(Number(booking.total) * 100);
    const currency = String(booking.currency || 'USD').toUpperCase();

    if (!Number.isFinite(amountMinor) || amountMinor <= 0) {
      return sendJson(res, 400, { error: 'Invalid booking total.' });
    }

    // Reuse an existing open Razorpay order for the same booking & amount to prevent duplicates
    const existingOrders = await supabaseServiceFetch(
      `/rest/v1/payments?select=provider_order_id,amount_minor,currency,status&booking_id=eq.${encodeURIComponent(booking.id)}&provider=eq.razorpay&status=eq.CREATED&order=created_at.desc&limit=1`
    );
    const openOrder = Array.isArray(existingOrders) ? existingOrders[0] : null;
    if (openOrder && openOrder.provider_order_id && Number(openOrder.amount_minor) === amountMinor && String(openOrder.currency).toUpperCase() === currency) {
      return sendJson(res, 200, {
        provider: 'razorpay',
        keyId: rzp.keyId,
        orderId: openOrder.provider_order_id,
        amount: amountMinor,
        currency,
        reference: booking.reference,
        isTest: rzp.isTest,
        reused: true
      });
    }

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

    // Keep booking in AWAITING_PAYMENT until Razorpay notifies processing/captured so user can safely retry
    if (booking.status === 'PENDING' || booking.status === 'PAYMENT_FAILED') {
      await supabaseServiceFetch(`/rest/v1/bookings?id=eq.${encodeURIComponent(booking.id)}`, {
        method: 'PATCH',
        body: { status: 'AWAITING_PAYMENT', updated_at: new Date().toISOString() }
      });
    }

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
