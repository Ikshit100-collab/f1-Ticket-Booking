'use strict';

const { getSupabaseEnv, getRazorpayEnv, sendJson } = require('./_lib/supabase');

// Safe public readiness check — exposes boolean integration flags ONLY (no secrets).
module.exports = async function handler(req, res) {
  if ((req.method || 'GET').toUpperCase() !== 'GET') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  const sb = getSupabaseEnv();
  const rzp = getRazorpayEnv();

  return sendJson(res, 200, {
    status: 'ok',
    service: 'silver-arrow-f1-tickets',
    integrations: {
      supabaseServerConfigured: sb.configured,
      razorpayConfigured: rzp.configured,
      razorpayWebhookConfigured: Boolean(rzp.webhookSecret),
      razorpayMode: rzp.configured ? (rzp.isTest ? 'sandbox' : 'live') : 'unconfigured',
      emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM),
      liveTimingConfigured: Boolean(process.env.LIVE_TIMING_API_URL && process.env.LIVE_TIMING_API_KEY),
      raceDataFeedConfigured: Boolean(process.env.RACE_DATA_API_URL && process.env.RACE_DATA_API_KEY)
    },
    timestamp: new Date().toISOString()
  });
};
