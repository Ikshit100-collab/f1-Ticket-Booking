'use strict';

const {
  sendJson,
  checkRateLimit,
  readJsonBody,
  getAuthenticatedUser,
  supabaseServiceFetch
} = require('../_lib/supabase');

// Staff/Admin-authenticated QR verification & atomic check-in endpoint.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }
  if (!checkRateLimit(req, 'ticket-verify', 60, 60000)) {
    return sendJson(res, 429, { error: 'Too many scan attempts.' });
  }

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
    if (!['support_agent', 'inventory_manager', 'admin', 'super_admin'].includes(user.role)) {
      return sendJson(res, 403, { error: 'Authorised staff access required.' });
    }

    const body = await readJsonBody(req);
    const token = String(body.token || '').trim();
    const expectedRaceId = body.expectedRaceId ? String(body.expectedRaceId).trim() : null;
    const commitCheckIn = Boolean(body.commitCheckIn);

    if (token.length < 16) {
      return sendJson(res, 400, { valid: false, reason: 'INVALID_TOKEN', message: 'Invalid verification token format.' });
    }

    const result = await supabaseServiceFetch('/rest/v1/rpc/verify_and_checkin_ticket', {
      method: 'POST',
      headers: { Authorization: `Bearer ${user.accessToken}` },
      body: {
        p_qr_token: token,
        p_expected_race_id: expectedRaceId,
        p_commit_checkin: commitCheckIn
      }
    });

    return sendJson(res, 200, result);
  } catch (err) {
    console.error('ticket verify error:', err.message);
    return sendJson(res, err.status || 500, { error: 'Verification request failed.' });
  }
};
