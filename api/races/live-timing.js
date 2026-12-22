'use strict';

const { sendJson, checkRateLimit } = require('../_lib/supabase');

// Honest live-timing adapter. Never fabricates live telemetry or scrapes restricted feeds.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'GET') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (!checkRateLimit(req, 'live-timing', 30, 60000)) {
    return sendJson(res, 429, { error: 'Too many requests.' });
  }

  const url = String(process.env.LIVE_TIMING_API_URL || '').trim();
  const key = String(process.env.LIVE_TIMING_API_KEY || '').trim();
  if (!url || !key) {
    return sendJson(res, 200, {
      configured: false,
      status: 'UNAVAILABLE',
      provider: null,
      message: 'No licensed live timing API provider is configured on this deployment.',
      updatedAt: new Date().toISOString()
    });
  }

  try {
    const upstream = await fetch(url, {
      headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' }
    });
    if (!upstream.ok) {
      return sendJson(res, 502, {
        configured: true,
        status: 'UPSTREAM_ERROR',
        message: 'Configured live timing provider returned an error.',
        updatedAt: new Date().toISOString()
      });
    }
    const data = await upstream.json();
    return sendJson(res, 200, {
      configured: true,
      status: 'CONNECTED',
      data,
      updatedAt: new Date().toISOString()
    });
  } catch {
    return sendJson(res, 502, {
      configured: true,
      status: 'UPSTREAM_UNREACHABLE',
      message: 'Unable to reach live timing provider.',
      updatedAt: new Date().toISOString()
    });
  }
};
