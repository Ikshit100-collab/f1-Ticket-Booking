'use strict';

const { sendJson } = require('./_lib/supabase');

// Legacy /tmp in-memory JSON backend has been retired.
// Authoritative backend is Supabase PostgreSQL + Supabase Auth + stateless /api/* endpoints.
module.exports = async function handler(_req, res) {
  return sendJson(res, 410, {
    error: 'Legacy mock API endpoint retired. Use Supabase Auth/PostgreSQL and dedicated /api/payments/*, /api/webhooks/*, /api/tickets/*, and /api/admin/* routes.',
    healthEndpoint: '/api/health'
  });
};
