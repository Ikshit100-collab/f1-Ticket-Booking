'use strict';

const {
  sendJson,
  checkRateLimit,
  readJsonBody,
  getAuthenticatedUser,
  supabaseServiceFetch
} = require('../_lib/supabase');

// Owner-only endpoint to retrieve a verifiable ticket pass & opaque QR token.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (!checkRateLimit(req, 'ticket-pass', 30, 60000)) {
    return sendJson(res, 429, { error: 'Too many requests.' });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required.' });

    const body = await readJsonBody(req);
    const ticketId = String(body.ticketId || '').trim();
    if (!/^[0-9a-f-]{36}$/i.test(ticketId)) {
      return sendJson(res, 400, { error: 'Invalid ticket ID.' });
    }

    const pass = await supabaseServiceFetch('/rest/v1/rpc/get_my_ticket_pass', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.accessToken}` },
      body: { p_ticket_id: ticketId }
    });

    return sendJson(res, 200, { ok: true, pass });
  } catch (err) {
    console.error('ticket pass error:', err.message);
    return sendJson(res, err.status || 500, { error: 'Unable to retrieve ticket pass.' });
  }
};
