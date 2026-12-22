'use strict';

const { supabaseServiceFetch } = require('./supabase');

// Honest transactional email adapter (Resend).
// Logs delivery status into public.email_logs and never claims delivery unless
// the provider API confirms acceptance.
async function sendEmail({ userId = null, to, subject, html, template = 'generic' }) {
  const apiKey = String(process.env.RESEND_API_KEY || '').trim();
  const from = String(process.env.EMAIL_FROM || '').trim();

  if (!apiKey || !from) {
    try {
      await supabaseServiceFetch('/rest/v1/email_logs', {
        method: 'POST',
        body: {
          user_id: userId,
          recipient: String(to || ''),
          template,
          provider: 'unconfigured',
          status: 'SKIPPED_UNCONFIGURED',
          error_message: 'RESEND_API_KEY or EMAIL_FROM not configured'
        }
      });
    } catch {}
    return { sent: false, status: 'SKIPPED_UNCONFIGURED' };
  }

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ from, to: [to], subject, html })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      await supabaseServiceFetch('/rest/v1/email_logs', {
        method: 'POST',
        body: {
          user_id: userId,
          recipient: String(to || ''),
          template,
          provider: 'resend',
          status: 'FAILED',
          error_message: String(data?.message || `HTTP ${res.status}`).slice(0, 400)
        }
      }).catch(() => {});
      return { sent: false, status: 'FAILED', error: data?.message || `HTTP ${res.status}` };
    }

    await supabaseServiceFetch('/rest/v1/email_logs', {
      method: 'POST',
      body: {
        user_id: userId,
        recipient: String(to || ''),
        template,
        provider: 'resend',
        provider_message_id: data?.id || null,
        status: 'SENT'
      }
    }).catch(() => {});

    return { sent: true, status: 'SENT', messageId: data?.id || null };
  } catch (err) {
    await supabaseServiceFetch('/rest/v1/email_logs', {
      method: 'POST',
      body: {
        user_id: userId,
        recipient: String(to || ''),
        template,
        provider: 'resend',
        status: 'FAILED',
        error_message: String(err.message || 'Network error').slice(0, 400)
      }
    }).catch(() => {});
    return { sent: false, status: 'FAILED', error: err.message };
  }
}

module.exports = { sendEmail };
