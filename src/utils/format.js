// Silver Arrow — Pure Formatting, Sanitization, Countdown & QR Helpers
(() => {
  'use strict';

  function esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatMoney(amount, currency = 'USD', isMinorUnits = false) {
    const val = isMinorUnits ? Number(amount || 0) / 100 : Number(amount || 0);
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: String(currency || 'USD').toUpperCase(),
        maximumFractionDigits: val % 1 === 0 ? 0 : 2
      }).format(val);
    } catch {
      return `$${val.toLocaleString('en-US')}`;
    }
  }

  function initials(name) {
    const parts = String(name || 'SA').trim().split(/\s+/);
    return ((parts[0]?.[0] || '') + (parts[1]?.[0] || parts[0]?.[1] || '')).toUpperCase();
  }

  function formatDateTime(iso, tz) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      const opts = { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
      if (tz) opts.timeZone = tz;
      return new Intl.DateTimeFormat('en-US', opts).format(d);
    } catch {
      return String(iso).slice(0, 16).replace('T', ' ');
    }
  }

  function computeCountdown(eventStartIso, eventEndIso) {
    if (!eventStartIso) return { state: 'tbd', label: 'Schedule TBD' };
    const now = Date.now();
    const start = new Date(eventStartIso).getTime();
    const end = eventEndIso ? new Date(eventEndIso).getTime() : start + 3 * 24 * 3600 * 1000;
    if (!Number.isFinite(start)) return { state: 'tbd', label: 'Schedule TBD' };
    if (now > end) return { state: 'completed', label: 'Race Completed' };
    if (now >= start && now <= end) return { state: 'live', label: 'Race Weekend Underway' };
    const diff = start - now;
    const days = Math.floor(diff / 86400000);
    const hours = Math.floor((diff % 86400000) / 3600000);
    const mins = Math.floor((diff % 3600000) / 60000);
    return {
      state: 'upcoming',
      days,
      hours,
      mins,
      label: `${days}d ${String(hours).padStart(2, '0')}h ${String(mins).padStart(2, '0')}m`
    };
  }

  function statusBadgeClass(status) {
    const map = {
      CONFIRMED: 'status-available',
      VALID: 'status-available',
      ACTIVE: 'status-available',
      PAID: 'status-available',
      OPEN: 'status-fast',
      PENDING: 'status-fast',
      AWAITING_PAYMENT: 'status-fast',
      PAYMENT_PROCESSING: 'status-fast',
      REFUND_PENDING: 'status-fast',
      PARTIALLY_REFUNDED: 'status-fast',
      CHECKED_IN: 'status-fast',
      LIMITED: 'status-limited',
      FAST_SELLING: 'status-fast',
      'FAST SELLING': 'status-fast',
      AVAILABLE: 'status-available',
      PAYMENT_FAILED: 'status-limited',
      CANCELLED: 'status-limited',
      EXPIRED: 'status-soldout',
      REFUNDED: 'status-soldout',
      'SOLD OUT': 'status-soldout',
      CLOSED: 'status-soldout'
    };
    return map[String(status || '').toUpperCase()] || 'status-soldout';
  }

  function statusLabel(status) {
    const key = String(status || '').toUpperCase();
    const cfg = window.SA_CONFIG?.bookingStatuses?.[key];
    return cfg ? cfg.label : key.replace(/_/g, ' ');
  }

  function scorePassword(pw) {
    if (!pw) return { pct: 0, color: '#333', label: '' };
    let score = 0;
    if (pw.length >= 8) score++;
    if (/[A-Z]/.test(pw) && /[a-z]/.test(pw)) score++;
    if (/\d/.test(pw)) score++;
    if (/[^A-Za-z0-9]/.test(pw)) score++;
    const map = [
      { pct: 20, color: '#ef4444', label: 'Weak' },
      { pct: 40, color: '#f97316', label: 'Fair' },
      { pct: 68, color: '#eab308', label: 'Good' },
      { pct: 86, color: '#22c55e', label: 'Strong' },
      { pct: 100, color: '#00d2be', label: 'Very Strong' }
    ];
    return map[score];
  }

  // Deterministic visual QR renderer for OPAQUE verification tokens ONLY.
  // Never pass customer names, emails, or card metadata into this function.
  // For scannable GS1/ISO QR codes in production, load an audited QR encoder library.
  function generateOpaqueQrSvg(opaqueToken) {
    const text = String(opaqueToken || '');
    const size = 25;
    const matrix = Array.from({ length: size }, () => Array(size).fill(false));

    const drawFinder = (r0, c0) => {
      for (let r = 0; r < 7; r++) {
        for (let c = 0; c < 7; c++) {
          const border = r === 0 || r === 6 || c === 0 || c === 6;
          const center = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          matrix[r0 + r][c0 + c] = border || center;
        }
      }
    };
    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (let i = 8; i < size - 8; i++) {
      matrix[6][i] = i % 2 === 0;
      matrix[i][6] = i % 2 === 0;
    }

    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const nextBit = () => {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      return (h & 1) === 1;
    };
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        const inTL = r < 8 && c < 8;
        const inTR = r < 8 && c >= size - 8;
        const inBL = r >= size - 8 && c < 8;
        if (inTL || inTR || inBL || r === 6 || c === 6) continue;
        matrix[r][c] = nextBit();
      }
    }

    let rects = '';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) rects += `<rect x="${c}" y="${r}" width="1" height="1"/>`;
      }
    }
    return `<svg viewBox="0 0 ${size} ${size}" width="128" height="128" fill="#050809" role="img" aria-label="Ticket verification QR">${rects}</svg>`;
  }

  function downloadCsv(filename, headers, rows) {
    const cell = (v) => {
      const s = String(v ?? '');
      // Prevent CSV formula injection in spreadsheet apps
      const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    const lines = [
      headers.map(cell).join(','),
      ...rows.map((r) => r.map(cell).join(','))
    ];
    const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function newIdempotencyKey() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return `sa_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
  }

  window.SA_UTILS = Object.freeze({
    esc,
    formatMoney,
    initials,
    formatDateTime,
    computeCountdown,
    statusBadgeClass,
    statusLabel,
    scorePassword,
    generateOpaqueQrSvg,
    downloadCsv,
    newIdempotencyKey
  });
})();
