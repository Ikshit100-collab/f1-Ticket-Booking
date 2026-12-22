'use strict';

const crypto = require('crypto');

const rateBuckets = new Map();

function getSupabaseEnv() {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/+$/, '');
  const serviceKey = String(process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  return { url, serviceKey, configured: Boolean(url && serviceKey) };
}

function getRazorpayEnv() {
  const keyId = String(process.env.RAZORPAY_KEY_ID || '').trim();
  const keySecret = String(process.env.RAZORPAY_KEY_SECRET || '').trim();
  const webhookSecret = String(process.env.RAZORPAY_WEBHOOK_SECRET || '').trim();
  return {
    keyId,
    keySecret,
    webhookSecret,
    configured: Boolean(keyId && keySecret),
    isTest: keyId.startsWith('rzp_test_')
  };
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(JSON.stringify(payload));
}

function checkRateLimit(req, key, maxRequests = 30, windowMs = 60000) {
  // Per-instance sliding window limiter. Pair with Vercel WAF / Upstash Ratelimit for multi-region enforcement.
  const ip = String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown').split(',')[0].trim();
  const bucketKey = `${key}:${ip}`;
  const now = Date.now();
  const arr = (rateBuckets.get(bucketKey) || []).filter((ts) => now - ts < windowMs);
  if (arr.length >= maxRequests) return false;
  arr.push(now);
  rateBuckets.set(bucketKey, arr);
  return true;
}

async function readRawBody(req, maxBytes = 131072) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return Buffer.from(req.body, 'utf8');
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('Request payload too large.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJsonBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = await readRawBody(req);
  if (!raw.length) return {};
  return JSON.parse(raw.toString('utf8'));
}

async function supabaseServiceFetch(endpoint, { method = 'GET', body, headers = {} } = {}) {
  const { url, serviceKey, configured } = getSupabaseEnv();
  if (!configured) {
    const err = new Error('Server Supabase credentials (SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY) are not configured.');
    err.status = 503;
    throw err;
  }
  const opts = {
    method,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      ...headers
    }
  };
  if (body !== undefined) opts.body = JSON.stringify(body);
  const res = await fetch(`${url}${endpoint}`, opts);
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
  if (!res.ok) {
    const err = new Error((data && (data.message || data.error_description || data.error)) || `Supabase error (${res.status})`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

async function getAuthenticatedUser(req) {
  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;
  const token = match[1].trim();
  const { url, serviceKey, configured } = getSupabaseEnv();
  if (!configured) return null;

  const res = await fetch(`${url}/auth/v1/user`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${token}`
    }
  });
  if (!res.ok) return null;
  const user = await res.json();
  if (!user || !user.id) return null;

  // Lookup authoritative role from user_roles table
  let role = 'customer';
  try {
    const rows = await supabaseServiceFetch(`/rest/v1/user_roles?select=role&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
    if (Array.isArray(rows) && rows[0]?.role) role = rows[0].role;
  } catch {}

  return { id: user.id, email: user.email, role, accessToken: token };
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a.toLowerCase(), 'utf8');
  const bufB = Buffer.from(b.toLowerCase(), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyRazorpaySignature(payload, signature, secret) {
  if (!payload || !signature || !secret) return false;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('hex');
  return timingSafeHexEqual(expected, signature);
}

module.exports = {
  getSupabaseEnv,
  getRazorpayEnv,
  sendJson,
  checkRateLimit,
  readRawBody,
  readJsonBody,
  supabaseServiceFetch,
  getAuthenticatedUser,
  timingSafeHexEqual,
  verifyRazorpaySignature
};
