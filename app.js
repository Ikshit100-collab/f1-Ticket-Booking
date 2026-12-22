(() => {
  'use strict';

  const TOTAL_FRAMES = 156;
  const FRAME_DIR = 'frames';
  const CONCURRENCY = 8;
  const INITIAL_READY_THRESHOLD = 16;

  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hasFinePointer = window.matchMedia('(pointer: fine)').matches;

  // DOM References
  const canvas = document.getElementById('frame-canvas');
  const ctx = canvas.getContext('2d', { alpha: false });
  const bgDim = document.getElementById('bg-dim');

  const loader = document.getElementById('loader');
  const loaderBar = document.getElementById('loader-bar');
  const loaderCount = document.getElementById('loader-count');
  const loaderPercent = document.getElementById('loader-percent');
  const loaderProgressbar = document.getElementById('loader-progressbar');

  const bufferPill = document.getElementById('buffer-pill');
  const bufferText = document.getElementById('buffer-text');

  const frameCurrentEl = document.getElementById('frame-current');
  const telemetryPctEl = document.getElementById('telemetry-pct');
  const telemetryFillEl = document.getElementById('telemetry-fill');

  const scrubRail = document.getElementById('scrub-rail');
  const scrubBuffer = document.getElementById('scrub-buffer');
  const scrubFill = document.getElementById('scrub-fill');
  const scrubThumb = document.getElementById('scrub-thumb');

  const navLinks = Array.from(document.querySelectorAll('.chapter-btn[data-section]'));
  const btnPlay = document.getElementById('btn-play');
  const btnPlayLabel = document.getElementById('btn-play-label');
  const btnHud = document.getElementById('btn-hud');
  const hudHiddenToast = document.getElementById('hud-hidden-toast');
  const brandReset = document.getElementById('brand-reset');

  // State
  const images = new Array(TOTAL_FRAMES + 1);
  const loaded = new Array(TOTAL_FRAMES + 1).fill(false);
  let loadedCount = 0;
  let failedCount = 0;
  let loaderDismissed = false;

  let viewportW = 0;
  let viewportH = 0;
  let dpr = 1;

  let targetProgress = 0;
  let displayProgress = 0;
  let lastDrawnFrame = -1;
  let lastUiFrame = -1;

  // Cursor parallax state (-1 .. +1)
  let targetMx = 0;
  let targetMy = 0;
  let displayMx = 0;
  let displayMy = 0;

  let isAutoPlaying = false;
  let isDraggingRail = false;
  let lastRafTime = performance.now();
  let toastTimer = null;

  function padFrame(n) {
    return String(n).padStart(3, '0');
  }

  function frameUrl(index) {
    return `${FRAME_DIR}/ezgif-frame-${padFrame(index)}.jpg`;
  }

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function getMaxScroll() {
    return Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
  }

  function readScrollProgress() {
    return clamp(window.scrollY / getMaxScroll(), 0, 1);
  }

  // DPI-aware Canvas Sizing
  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    viewportW = Math.max(1, window.innerWidth);
    viewportH = Math.max(1, window.innerHeight);
    canvas.width = Math.round(viewportW * dpr);
    canvas.height = Math.round(viewportH * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    drawFrame(getCurrentFrameIndex(), true);
  }

  // Nearest already-decoded frame fallback so scrubbing never flashes blank
  function findBestFrame(index) {
    if (loaded[index]) return images[index];
    for (let offset = 1; offset < TOTAL_FRAMES; offset++) {
      const prev = index - offset;
      const next = index + offset;
      if (prev >= 1 && loaded[prev]) return images[prev];
      if (next <= TOTAL_FRAMES && loaded[next]) return images[next];
    }
    return null;
  }

  function drawFrame(frameIndex, force = false) {
    const clamped = clamp(frameIndex, 1, TOTAL_FRAMES);
    if (!force && clamped === lastDrawnFrame && loaded[clamped]) return;

    const img = findBestFrame(clamped);
    if (!img || !img.naturalWidth || !img.naturalHeight) return;

    const imgRatio = img.naturalWidth / img.naturalHeight;
    const viewRatio = viewportW / viewportH;

    let drawW;
    let drawH;
    let offsetX;
    let offsetY;

    if (viewRatio > imgRatio) {
      drawW = viewportW;
      drawH = viewportW / imgRatio;
      offsetX = 0;
      offsetY = (viewportH - drawH) * 0.5;
    } else {
      drawH = viewportH;
      drawW = viewportH * imgRatio;
      offsetX = (viewportW - drawW) * 0.5;
      offsetY = 0;
    }

    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
    if (loaded[clamped]) {
      lastDrawnFrame = clamped;
    }
  }

  function getCurrentFrameIndex() {
    const base = 1 + displayProgress * (TOTAL_FRAMES - 1);
    const cursorNudge = (prefersReducedMotion || !hasFinePointer) ? 0 : displayMx * 4;
    return clamp(Math.round(base + cursorNudge), 1, TOTAL_FRAMES);
  }

  function updateActiveNav() {
    const probeY = window.scrollY + window.innerHeight * 0.38;
    let activeId = 'calendar';
    for (const link of navLinks) {
      const el = document.getElementById(link.dataset.section);
      if (el && el.offsetTop <= probeY) {
        activeId = link.dataset.section;
      }
    }
    navLinks.forEach((link) => {
      link.classList.toggle('is-active', link.dataset.section === activeId);
    });
  }

  function updateUI(progress, frameIndex) {
    const pct = progress * 100;

    if (frameIndex !== lastUiFrame) {
      frameCurrentEl.textContent = padFrame(frameIndex);
      scrubRail.setAttribute('aria-valuenow', String(frameIndex));
      lastUiFrame = frameIndex;
    }

    const pctStr = `${pct.toFixed(2)}%`;
    scrubFill.style.width = pctStr;
    scrubThumb.style.left = pctStr;
    telemetryFillEl.style.height = pctStr;
    telemetryPctEl.textContent = `${String(Math.round(pct)).padStart(2, '0')}%`;

    // Smoothly darken backdrop scrim as user scrolls from bright Hero into Booking cards
    if (bgDim) {
      const heroEnd = Math.max(1, window.innerHeight * 0.72);
      const t = clamp(window.scrollY / heroEnd, 0, 1);
      bgDim.style.opacity = (0.14 + t * 0.36).toFixed(3);
    }

    updateActiveNav();
  }

  function setAutoPlay(active) {
    isAutoPlaying = active;
    btnPlay.classList.toggle('is-playing', active);
    btnPlay.setAttribute('aria-pressed', String(active));
    btnPlayLabel.textContent = active ? 'Pause' : 'Auto';
  }

  function toggleAutoPlay() {
    if (!isAutoPlaying && readScrollProgress() >= 0.995) {
      window.scrollTo({ top: 0, behavior: 'auto' });
      targetProgress = 0;
      displayProgress = 0;
    }
    setAutoPlay(!isAutoPlaying);
  }

  // Priority Loading Queue (Frame 1 first, sparse stride across sequence, then fill gaps)
  function buildLoadOrder() {
    const order = [1];
    const seen = new Set(order);
    const strides = [16, 8, 4, 2, 1];
    for (const step of strides) {
      for (let i = 1; i <= TOTAL_FRAMES; i += step) {
        if (!seen.has(i)) {
          seen.add(i);
          order.push(i);
        }
      }
    }
    return order;
  }

  function updateLoadProgress() {
    const settled = loadedCount + failedCount;
    const pct = Math.round((settled / TOTAL_FRAMES) * 100);
    loaderBar.style.width = `${pct}%`;
    loaderCount.textContent = failedCount > 0
      ? `${padFrame(loadedCount)} / ${TOTAL_FRAMES} LOADED (${failedCount} MISSING)`
      : `${padFrame(loadedCount)} / ${TOTAL_FRAMES} FRAMES`;
    loaderPercent.textContent = `${pct}%`;
    loaderProgressbar.setAttribute('aria-valuenow', String(pct));
    scrubBuffer.style.width = `${Math.round((loadedCount / TOTAL_FRAMES) * 100)}%`;

    if (!loaderDismissed && ((loaded[1] && settled >= INITIAL_READY_THRESHOLD) || settled >= TOTAL_FRAMES)) {
      loaderDismissed = true;
      document.body.classList.remove('is-loading');
      loader.classList.add('is-done');
      drawFrame(getCurrentFrameIndex(), true);
    }

    if (loaderDismissed && settled < TOTAL_FRAMES) {
      bufferPill.classList.remove('is-hidden');
      bufferText.textContent = `Caching ${loadedCount}/${TOTAL_FRAMES} (${pct}%)`;
    } else if (settled >= TOTAL_FRAMES) {
      bufferPill.classList.add('is-hidden');
    }
  }

  function loadSingleFrame(index) {
    return new Promise((resolve) => {
      const img = new Image();
      img.decoding = 'async';
      img.src = frameUrl(index);

      const finish = (ok) => {
        if (ok) {
          images[index] = img;
          loaded[index] = true;
          loadedCount++;
          if (index === 1) drawFrame(1, true);
        } else {
          failedCount++;
        }
        updateLoadProgress();
        resolve();
      };

      img.onload = () => {
        if (typeof img.decode === 'function') {
          img.decode().then(() => finish(true)).catch(() => finish(true));
        } else {
          finish(true);
        }
      };
      img.onerror = () => finish(false);
    });
  }

  async function preloadAllFrames() {
    const queue = buildLoadOrder();
    let cursor = 0;
    async function worker() {
      while (cursor < queue.length) {
        const index = queue[cursor++];
        await loadSingleFrame(index);
      }
    }
    const workers = [];
    for (let i = 0; i < CONCURRENCY; i++) workers.push(worker());
    await Promise.all(workers);

    if (!loaderDismissed) {
      loaderDismissed = true;
      document.body.classList.remove('is-loading');
      loader.classList.add('is-done');
    }
  }

  // Main Animation Loop (scroll-linked + cursor-reactive parallax & frame nudge)
  function tick(now) {
    const dt = Math.min(0.05, (now - lastRafTime) / 1000);
    lastRafTime = now;

    if (isAutoPlaying) {
      const durationSeconds = 18;
      const next = clamp(readScrollProgress() + dt / durationSeconds, 0, 1);
      window.scrollTo({ top: next * getMaxScroll(), behavior: 'auto' });
      targetProgress = next;
      if (next >= 1) setAutoPlay(false);
    } else if (!isDraggingRail) {
      targetProgress = readScrollProgress();
    }

    if (prefersReducedMotion || isDraggingRail) {
      displayProgress = targetProgress;
      displayMx = 0;
      displayMy = 0;
    } else {
      const scrollLerp = 1 - Math.exp(-10 * dt);
      displayProgress += (targetProgress - displayProgress) * scrollLerp;
      if (Math.abs(targetProgress - displayProgress) < 0.00015) displayProgress = targetProgress;

      const mouseLerp = 1 - Math.exp(-6.5 * dt);
      displayMx += (targetMx - displayMx) * mouseLerp;
      displayMy += (targetMy - displayMy) * mouseLerp;
    }

    // Apply subtle overscanned GPU parallax so moving the cursor shifts the car in background
    if (!prefersReducedMotion && hasFinePointer) {
      const tx = (-displayMx * 22).toFixed(2);
      const ty = (-displayMy * 14).toFixed(2);
      canvas.style.transform = `translate3d(${tx}px, ${ty}px, 0) scale(1.08)`;
    } else {
      canvas.style.transform = 'none';
    }

    const frameIndex = getCurrentFrameIndex();
    drawFrame(frameIndex, false);
    updateUI(displayProgress, frameIndex);

    requestAnimationFrame(tick);
  }

  // Track cursor across viewport (even while hovering bookings & cards)
  window.addEventListener('pointermove', (e) => {
    if (!hasFinePointer || prefersReducedMotion) return;
    if (e.pointerType && e.pointerType !== 'mouse') return;
    targetMx = clamp((e.clientX / Math.max(1, window.innerWidth)) * 2 - 1, -1, 1);
    targetMy = clamp((e.clientY / Math.max(1, window.innerHeight)) * 2 - 1, -1, 1);
  }, { passive: true });

  document.addEventListener('pointerleave', () => {
    targetMx = 0;
    targetMy = 0;
  });

  // Bottom Scrub Rail Interaction
  function progressFromPointer(clientX) {
    const rect = scrubRail.getBoundingClientRect();
    return clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
  }

  function applyRailScrub(clientX) {
    const p = progressFromPointer(clientX);
    targetProgress = p;
    displayProgress = p;
    window.scrollTo({ top: p * getMaxScroll(), behavior: 'auto' });
    const frameIndex = getCurrentFrameIndex();
    drawFrame(frameIndex, false);
    updateUI(p, frameIndex);
  }

  scrubRail.addEventListener('pointerdown', (e) => {
    setAutoPlay(false);
    isDraggingRail = true;
    scrubRail.classList.add('is-dragging');
    scrubRail.setPointerCapture(e.pointerId);
    applyRailScrub(e.clientX);
  });

  scrubRail.addEventListener('pointermove', (e) => {
    if (!isDraggingRail) return;
    applyRailScrub(e.clientX);
  });

  const endRailDrag = () => {
    if (!isDraggingRail) return;
    isDraggingRail = false;
    scrubRail.classList.remove('is-dragging');
  };
  scrubRail.addEventListener('pointerup', endRailDrag);
  scrubRail.addEventListener('pointercancel', endRailDrag);

  window.addEventListener('wheel', () => {
    if (isAutoPlaying) setAutoPlay(false);
  }, { passive: true });
  window.addEventListener('touchstart', () => {
    if (isAutoPlaying) setAutoPlay(false);
  }, { passive: true });

  btnPlay.addEventListener('click', toggleAutoPlay);

  function toggleHud() {
    const hidden = document.body.classList.toggle('hud-hidden');
    btnHud.setAttribute('aria-pressed', String(hidden));
    if (hidden) {
      hudHiddenToast.classList.add('show-toast');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => hudHiddenToast.classList.remove('show-toast'), 2200);
    } else {
      hudHiddenToast.classList.remove('show-toast');
    }
  }
  btnHud.addEventListener('click', toggleHud);

  brandReset.addEventListener('click', (e) => {
    e.preventDefault();
    setAutoPlay(false);
    window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
  });

  window.addEventListener('keydown', (e) => {
    if (document.body.classList.contains('modal-open')) return;
    const tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') return;

    if (e.code === 'Space') {
      e.preventDefault();
      toggleAutoPlay();
    } else if (e.key === 'h' || e.key === 'H') {
      toggleHud();
    } else if (e.key === 'r' || e.key === 'R') {
      setAutoPlay(false);
      window.scrollTo({ top: 0, behavior: prefersReducedMotion ? 'auto' : 'smooth' });
    }
  });

  window.addEventListener('resize', resizeCanvas);

  // Initialize
  resizeCanvas();
  targetProgress = readScrollProgress();
  displayProgress = targetProgress;
  updateUI(displayProgress, getCurrentFrameIndex());
  preloadAllFrames();
  requestAnimationFrame(tick);
})();
