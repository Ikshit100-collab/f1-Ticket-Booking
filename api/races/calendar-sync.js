'use strict';

const { sendJson, getAuthenticatedUser } = require('../_lib/supabase');

// Admin-only race calendar data adapter.
// Requires RACE_DATA_API_URL and RACE_DATA_API_KEY pointing to a licensed/official feed.
module.exports = async function handler(req, res) {
  if ((req.method || '').toUpperCase() !== 'POST') {
    return sendJson(res, 405, { error: 'Method not allowed.' });
  }

  const user = await getAuthenticatedUser(req);
  if (!user) return sendJson(res, 401, { error: 'Authentication required.' });
  if (!['admin', 'super_admin'].includes(user.role)) {
    return sendJson(res, 403, { error: 'Administrator privileges required.' });
  }

  const url = String(process.env.RACE_DATA_API_URL || '').trim();
  const key = String(process.env.RACE_DATA_API_KEY || '').trim();
  if (!url || !key) {
    return sendJson(res, 503, {
      configured: false,
      error: 'No external race calendar feed is configured (set RACE_DATA_API_URL and RACE_DATA_API_KEY in Vercel). Use the Admin Portal Races tab to manage events manually.'
    });
  }

  return sendJson(res, 501, {
    configured: true,
    error: 'External calendar adapter is configured with credentials, but provider-specific field mapping must be verified against your licensed API response schema.'
  });
};
