// Slide presentation overlay for the web app.
// Draws the show over the app, owns the auto-advance timer, and syncs a
// separate presenter window through LabuPresentCore.createBus.
(function () {
  'use strict';

  const Core = window.LabuPresentCore;
  if (!Core) return;

  const IC = {
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="4" width="4" height="16" rx="1"/><rect x="14" y="4" width="4" height="16" rx="1"/></svg>',
    presenter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
    blank: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><path d="M4 4l16 14"/></svg>',
    fullscreen: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/></svg>',
    settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    end: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  };

  const isNative = !!(window.Capacitor);
  const HOST_ID = 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  let overlay = null, stage = null, host = null, blackoutEl = null, progressEl = null, progressFill = null;
  let controlsEl = null, ctlTitle = null, ctlSub = null, ctlCount = null, playBtn = null, prevBtn = null, nextBtn = null;
  let panelEl = null, settingsHost = null, toastEl = null, blackoutBtn = null;
  let panelOpen = false, hideTimer = null, toastTimer = null;
  let tickTimer = null, lastReal = 0, lastTickAt = 0;
  let resizeTimer = null;
  let presenterWin = null;
  let projectionWin = null;
  let screenDetails = null;
  let screenListenerBound = false;
  let fsExitPending = false;
  let companionScreen = null;
  let pendingExternalFs = false;
  let projectionToken = 0;
  let sessionSaveTimer = null;
  let pendingSession = null;
  function scheduleSessionSave(snap) {
    pendingSession = snap;
    if (sessionSaveTimer) return;
    sessionSaveTimer = setTimeout(function () {
      sessionSaveTimer = null;
      const s = pendingSession;
      pendingSession = null;
      if (s) Core.saveSession(s);
    }, 150);
  }
  function cancelSessionSave() {
    if (sessionSaveTimer) { clearTimeout(sessionSaveTimer); sessionSaveTimer = null; }
    pendingSession = null;
  }
  let lastFocus = null;
  let bus = null;

  const state = {
    active: false,
    host: 'reader',
    song: null,
    bookLabel: '',
    subtitle: '',
    slides: [],
    index: 0,
    settings: Core.loadSettings(),
    playing: false,
    blackout: false,
    external: false,
    fsExternal: false,
    slideElapsed: 0,
    timerMs: 0,
    timerRunning: false,
  };

  function ensureOverlay() {
    if (overlay) return;
    overlay = document.createElement('div');
    overlay.id = 'presentation';
    overlay.className = 'presentation';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Slide presentation');
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('tabindex', '-1');
    overlay.innerHTML = ''
      + '<div class="pres-stage" id="presStage"><div class="pres-slide-host" id="presSlideHost"></div></div>'
      + '<div class="pres-blackout" id="presBlackout"></div>'
      + '<div class="pres-progress" id="presProgress" aria-hidden="true"><span class="pres-progress-fill" id="presProgressFill"></span></div>'
      + '<div class="pres-controls" id="presControls" role="toolbar" aria-label="Presentation controls">'
      +   '<div class="pres-ctl-group">'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="prev" aria-label="Previous slide" title="Previous slide (←)">' + IC.prev + '</button>'
      +     '<button type="button" class="pres-ctl-btn" id="presPlayBtn" data-pres-act="togglePlay" aria-label="Pause automatic advance" title="Auto-advance (A)">' + IC.pause + '</button>'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="next" aria-label="Next slide" title="Next slide (→ or Space)">' + IC.next + '</button>'
      +   '</div>'
      +   '<div class="pres-ctl-info"><span class="pres-ctl-title" id="presCtlTitle"></span><span class="pres-ctl-sub" id="presCtlSub"></span></div>'
      +   '<span class="pres-ctl-count" id="presCtlCount">1 / 1</span>'
      +   '<div class="pres-ctl-group pres-ctl-modes">'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="presenter" aria-label="Open presenter view" title="Presenter view (P)">' + IC.presenter + '<span class="pres-ctl-lbl">Presenter</span></button>'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="blackout" aria-label="Blank screen" aria-pressed="false" title="Blank screen (B)">' + IC.blank + '<span class="pres-ctl-lbl">Blank</span></button>'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="fullscreen" aria-label="Toggle fullscreen" title="Fullscreen (F)">' + IC.fullscreen + '<span class="pres-ctl-lbl">Full screen</span></button>'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="settings" aria-label="Slide settings" aria-expanded="false" title="Slide settings (S)">' + IC.settings + '<span class="pres-ctl-lbl">Settings</span></button>'
      +     '<button type="button" class="pres-ctl-btn" data-pres-act="end" aria-label="End presentation" title="End presentation (Esc)">' + IC.end + '<span class="pres-ctl-lbl">End</span></button>'
      +   '</div>'
      + '</div>'
      + '<aside class="pres-panel" id="presPanel" aria-label="Slide settings">'
      +   '<div class="pres-panel-head"><h2>Slide settings</h2><button type="button" class="pres-panel-close" data-pres-act="closeSettings" aria-label="Close settings">&times;</button></div>'
      +   '<div class="pres-panel-body" id="presSettingsHost"></div>'
      + '</aside>'
      + '<div class="pres-toast" id="presToast" role="status" aria-live="polite"></div>';
    document.body.appendChild(overlay);

    stage = document.getElementById('presStage');
    host = document.getElementById('presSlideHost');
    blackoutEl = document.getElementById('presBlackout');
    progressEl = document.getElementById('presProgress');
    progressFill = document.getElementById('presProgressFill');
    controlsEl = document.getElementById('presControls');
    ctlTitle = document.getElementById('presCtlTitle');
    ctlSub = document.getElementById('presCtlSub');
    ctlCount = document.getElementById('presCtlCount');
    playBtn = document.getElementById('presPlayBtn');
    prevBtn = overlay.querySelector('[data-pres-act="prev"]');
    nextBtn = overlay.querySelector('[data-pres-act="next"]');
    blackoutBtn = overlay.querySelector('[data-pres-act="blackout"]');
    panelEl = document.getElementById('presPanel');
    settingsHost = document.getElementById('presSettingsHost');
    toastEl = document.getElementById('presToast');

    settingsHost.innerHTML = Core.settingsHTML(state.settings);
    Core.bindSettings(settingsHost, {
      onPatch: function (patch) { applySettingsPatch(patch); },
      onTheme: function (id) { applyTheme(id); },
      onReset: function () { resetSettings(); },
    });

    overlay.addEventListener('click', function (e) {
      const actEl = e.target.closest ? e.target.closest('[data-pres-act]') : null;
      if (actEl && overlay.contains(actEl)) {
        handleAction(actEl.dataset.presAct);
        showControls();
        return;
      }
      if (e.target.closest && (e.target.closest('.pres-panel') || e.target.closest('.pres-controls'))) {
        showControls();
        return;
      }
      if (panelOpen) { closeSettingsPanel(); return; }
      showControls();
    });

    overlay.addEventListener('mousemove', function () { showControls(); }, { passive: true });
    overlay.addEventListener('touchstart', function () { showControls(); }, { passive: true });
    controlsEl.addEventListener('mouseenter', function () { clearTimeout(hideTimer); });
    controlsEl.addEventListener('mouseleave', function () { bumpHide(); });

    // Swipe left/right on the slide (or blackout screen) to change slides.
    let sw = null;
    overlay.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { sw = null; return; }
      if (e.target.closest && (e.target.closest('.pres-controls') || e.target.closest('.pres-panel'))) { sw = null; return; }
      const t = e.touches[0];
      sw = { x: t.clientX, y: t.clientY, t: Date.now() };
    }, { passive: true });
    overlay.addEventListener('touchend', function (e) {
      if (!sw || !state.active) return;
      const t = e.changedTouches[0];
      const dx = t.clientX - sw.x, dy = t.clientY - sw.y;
      const dt = Date.now() - sw.t;
      sw = null;
      if (dt < 800 && Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
        if (dx < 0) next(); else prev();
        showControls();
      }
    }, { passive: true });
  }

  function handleAction(act) {
    switch (act) {
      case 'prev': prev(); break;
      case 'next': next(); break;
      case 'togglePlay': togglePlay(); break;
      case 'presenter': openPresenterWindow(); break;
      case 'blackout': toggleBlackout(); break;
      case 'fullscreen': toggleFullscreen(); break;
      case 'settings': toggleSettingsPanel(); break;
      case 'closeSettings': closeSettingsPanel(); break;
      case 'end': endPresentation(); break;
    }
  }

  function showToast(msg) {
    if (bus) bus.post({ type: 'toast', text: msg, hostId: HOST_ID });
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 3400);
  }

  function showControls() {
    if (!overlay) return;
    overlay.classList.remove('controls-hidden');
    bumpHide();
  }
  function bumpHide() {
    if (!overlay) return;
    clearTimeout(hideTimer);
    if (panelOpen || !state.active) return;
    hideTimer = setTimeout(function () {
      if (state.active && !panelOpen && !(controlsEl && controlsEl.matches(':hover'))) {
        overlay.classList.add('controls-hidden');
      }
    }, 3200);
  }
  function openSettingsPanel() {
    if (!overlay) return;
    panelOpen = true;
    Core.applySettingsForm(settingsHost, state.settings);
    panelEl.classList.add('open');
    const btn = overlay.querySelector('[data-pres-act="settings"]');
    if (btn) btn.setAttribute('aria-expanded', 'true');
    showControls();
  }
  function closeSettingsPanel() {
    if (!overlay) return;
    panelOpen = false;
    panelEl.classList.remove('open');
    const btn = overlay.querySelector('[data-pres-act="settings"]');
    if (btn) btn.setAttribute('aria-expanded', 'false');
    bumpHide();
  }
  function toggleSettingsPanel() {
    if (panelOpen) closeSettingsPanel(); else openSettingsPanel();
  }

  function overlayIsOutput() {
    return state.host !== 'studio' || state.fsExternal || pendingExternalFs;
  }

  function renderCurrentSlide(animated, dir) {
    if (!overlay) return;
    // Studio is the presenter view; the hidden overlay gives Studio no slide to draw.
    if (!overlayIsOutput()) return;
    const slide = state.slides[state.index];
    Core.applySlideVars(overlay, state.settings);
    if (!slide) { host.innerHTML = ''; renderControls(); return; }
    host.innerHTML = Core.slideHTML(slide);
    const el = host.querySelector('.pres-slide');
    if (el) {
      const vw = window.innerWidth || (stage && stage.clientWidth) || 1280;
      const vh = window.innerHeight || (stage && stage.clientHeight) || 720;
      const fit = Core.fitFactor(slide, state.settings, { w: vw, h: vh });
      el.style.setProperty('--pres-fit', String(fit));
      if (animated) {
        el.classList.add(dir === 'prev' ? 'pres-enter-prev' : 'pres-enter-next');
        el.addEventListener('animationend', function () {
          el.classList.remove('pres-enter-prev', 'pres-enter-next');
        }, { once: true });
      }
    }
    renderControls();
  }

  function renderControls() {
    if (!overlay) return;
    const total = state.slides.length;
    const cur = state.slides[state.index];
    if (ctlTitle) ctlTitle.textContent = cur && cur.songTitle ? cur.songTitle : (state.song ? (state.song.title || 'Untitled') : '');
    if (ctlSub) ctlSub.textContent = state.subtitle || (state.slides[0] ? (state.slides[0].subtitle || '') : '');
    if (ctlCount) ctlCount.textContent = (state.index + 1) + ' / ' + total;
    if (playBtn) {
      const on = !!state.settings.autoAdvance && state.playing;
      playBtn.innerHTML = on ? IC.pause : IC.play;
      playBtn.setAttribute('aria-label', on ? 'Pause automatic advance' : 'Start automatic advance');
      playBtn.title = on ? 'Pause auto-advance (A)' : 'Start auto-advance (A)';
      playBtn.classList.toggle('active', on);
    }
    if (prevBtn) prevBtn.disabled = state.index <= 0;
    if (nextBtn) nextBtn.disabled = state.index >= total - 1 && !state.settings.loop;
    if (blackoutBtn) {
      blackoutBtn.classList.toggle('active', !!state.blackout);
      blackoutBtn.setAttribute('aria-pressed', state.blackout ? 'true' : 'false');
    }
    overlay.classList.toggle('auto-off', !state.settings.autoAdvance);
    updateProgress();
  }

  function updateProgress() {
    if (progressFill) progressFill.style.transform = 'scaleX(' + progressFraction() + ')';
  }
  function progressFraction() {
    if (!state.settings.autoAdvance || state.slides.length <= 1) return 0;
    const total = state.settings.interval * 1000;
    return Math.max(0, Math.min(1, state.slideElapsed / total));
  }
  function remainingMs() {
    return Math.max(0, state.settings.interval * 1000 - state.slideElapsed);
  }
  function updateBlackout() {
    if (!overlayIsOutput()) return;
    if (blackoutEl) blackoutEl.classList.toggle('on', !!state.blackout);
    if (overlay) overlay.classList.toggle('blackout-on', !!state.blackout);
    renderControls();
  }

  // ─── Actions ───
  function next() {
    if (!state.active) return;
    const last = state.slides.length - 1;
    if (state.index >= last) {
      if (state.settings.loop) {
        state.index = 0;
        state.slideElapsed = 0;
        renderCurrentSlide(true, 'next');
        broadcastState();
      }
      return;
    }
    state.index++;
    state.slideElapsed = 0;
    renderCurrentSlide(true, 'next');
    broadcastState();
  }
  function prev() {
    if (!state.active || state.index <= 0) return;
    state.index--;
    state.slideElapsed = 0;
    renderCurrentSlide(true, 'prev');
    broadcastState();
  }
  function gotoSlide(i) {
    if (!state.active) return;
    i = Math.round(Number(i));
    if (!isFinite(i)) return;
    i = Math.max(0, Math.min(state.slides.length - 1, i));
    if (i === state.index) return;
    const dir = i > state.index ? 'next' : 'prev';
    state.index = i;
    state.slideElapsed = 0;
    renderCurrentSlide(true, dir);
    broadcastState();
  }
  function togglePlay() {
    if (!state.active) return;
    if (!state.settings.autoAdvance) {
      applySettingsPatch({ autoAdvance: true });
      return;
    }
    if (!state.playing && state.index >= state.slides.length - 1 && !state.settings.loop) {
      state.index = 0;
      state.slideElapsed = 0;
      renderCurrentSlide(false);
    }
    state.playing = !state.playing;
    if (state.playing && state.slides.length <= 1) state.playing = false;
    renderControls();
    broadcastState();
  }
  function toggleBlackout() {
    if (!state.active) return;
    state.blackout = !state.blackout;
    updateBlackout();
    broadcastState();
  }
  function toggleTimer() {
    if (!state.active) return;
    state.timerRunning = !state.timerRunning;
    broadcastState();
  }
  function resetTimer() {
    if (!state.active) return;
    state.timerMs = 0;
    state.timerRunning = false;
    broadcastState();
  }
  function applyTheme(id) {
    if (!state.active) return;
    state.settings = Core.withTheme(state.settings, id);
    Core.saveSettings(state.settings);
    Core.applySettingsForm(settingsHost, state.settings);
    renderCurrentSlide(false);
    broadcastState();
  }
  function resetSettings() {
    if (!state.active) return;
    state.settings = Core.defaultSettings();
    Core.saveSettings(state.settings);
    state.playing = !!state.settings.autoAdvance && state.slides.length > 1;
    state.slideElapsed = 0;
    Core.applySettingsForm(settingsHost, state.settings);
    renderCurrentSlide(false);
    broadcastState();
  }
  function applySettingsPatch(patch) {
    if (!state.active) return;
    const wasAuto = state.settings.autoAdvance;
    state.settings = Core.withPatch(state.settings, patch);
    Core.saveSettings(state.settings);
    if (!state.settings.autoAdvance) {
      state.playing = false;
    } else if (patch && patch.autoAdvance === true && !wasAuto) {
      if (state.index >= state.slides.length - 1 && !state.settings.loop) {
        state.index = 0;
        state.slideElapsed = 0;
      }
      state.playing = state.slides.length > 1;
    }
    if (state.slideElapsed > state.settings.interval * 1000) state.slideElapsed = 0;
    Core.applySettingsForm(settingsHost, state.settings);
    renderCurrentSlide(false);
    broadcastState();
  }

  // ─── Timer loop ───
  function startTicker() {
    stopTicker();
    lastReal = performance.now();
    lastTickAt = 0;
    tickTimer = setInterval(tick, 100);
  }
  function stopTicker() {
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }
  function tick() {
    if (!state.active) return;
    const now = performance.now();
    let dt = now - (lastReal || now);
    lastReal = now;
    if (dt < 0) dt = 0;
    if (dt > 1500) dt = 1500;

    if (state.playing && state.settings.autoAdvance && !state.blackout) {
      state.slideElapsed += dt;
      const intervalMs = state.settings.interval * 1000;
      if (state.slideElapsed >= intervalMs) {
        if (state.index < state.slides.length - 1) {
          state.index++;
          state.slideElapsed = 0;
          renderCurrentSlide(true, 'next');
          broadcastState();
        } else if (state.settings.loop) {
          state.index = 0;
          state.slideElapsed = 0;
          renderCurrentSlide(true, 'next');
          broadcastState();
        } else {
          state.playing = false;
          state.slideElapsed = 0;
          renderControls();
          broadcastState();
        }
      }
    }
    if (state.external && !state.fsExternal && (!projectionWin || projectionWin.closed)) {
      fallbackToLocal('Projector window closed. Showing on this screen.');
    }
    if (state.timerRunning) state.timerMs += dt;
    updateProgress();
    if (now - lastTickAt >= 200) {
      lastTickAt = now;
      postTick();
    }
  }
  function postTick() {
    if (!bus || !state.active) return;
    bus.post({
      type: 'tick',
      hostId: HOST_ID,
      index: state.index,
      progress: progressFraction(),
      remainingMs: remainingMs(),
      timerMs: state.timerMs,
      timerRunning: state.timerRunning,
      playing: state.playing,
      blackout: state.blackout,
    });
  }

  // ─── Sync with presenter window ───
  function snapshot() {
    return {
      active: true,
      hostId: HOST_ID,
      host: state.host,
      external: !!state.external,
      songId: state.song ? state.song.id : '',
      songTitle: state.song ? (state.song.title || 'Untitled') : '',
      bookLabel: state.bookLabel || '',
      subtitle: state.subtitle || (state.slides[0] ? (state.slides[0].subtitle || '') : ''),
      slides: state.slides,
      index: state.index,
      total: state.slides.length,
      playing: state.playing,
      blackout: state.blackout,
      settings: state.settings,
      timerMs: state.timerMs,
      timerRunning: state.timerRunning,
    };
  }
  function broadcastState() {
    if (!state.active) return;
    const snap = snapshot();
    scheduleSessionSave(snap);
    if (bus) bus.post({ type: 'state', state: snap });
  }
  function postState() {
    if (!bus) return;
    if (state.active) bus.post({ type: 'state', state: snapshot() });
    else bus.post({ type: 'inactive', hostId: HOST_ID });
  }
  function onBusMessage(msg) {
    if (!msg) return;
    if (msg.type === 'hello') {
      postState();
      if (state.active) postTick();
      return;
    }
    if (msg.type !== 'cmd' || !state.active) return;
    switch (msg.cmd) {
      case 'next': next(); break;
      case 'prev': prev(); break;
      case 'goto': gotoSlide(msg.index); break;
      case 'togglePlay': togglePlay(); break;
      case 'setSettings': applySettingsPatch(msg.patch || {}); break;
      case 'setTheme': applyTheme(msg.theme); break;
      case 'resetSettings': resetSettings(); break;
      case 'toggleBlackout': toggleBlackout(); break;
      case 'timerToggle': toggleTimer(); break;
      case 'timerReset': resetTimer(); break;
      case 'end': endPresentation(); break;
    }
  }

  function currentScreenInfo() {
    if (screenDetails && screenDetails.currentScreen) return screenDetails.currentScreen;
    if (window.screen) {
      return {
        availLeft: typeof screen.availLeft === 'number' ? screen.availLeft : 0,
        availTop: typeof screen.availTop === 'number' ? screen.availTop : 0,
        availWidth: screen.availWidth || 1280,
        availHeight: screen.availHeight || 800,
      };
    }
    return null;
  }

  function openPresenterWindow(screenInfo) {
    if (!state.active) return;
    const scr = screenInfo || currentScreenInfo();
    let w = 1180, h = 820, left = 60, top = 40;
    if (scr && scr.availWidth) {
      w = Math.min(1180, Math.max(600, Math.round(scr.availWidth - 80)));
      h = Math.min(820, Math.max(480, Math.round(scr.availHeight - 80)));
      left = (scr.availLeft || 0) + Math.max(0, Math.round((scr.availWidth - w) / 2));
      top = (scr.availTop || 0) + Math.max(0, Math.round((scr.availHeight - h) / 2));
    }
    if (presenterWin && !presenterWin.closed) {
      try { presenterWin.moveTo(left, top); presenterWin.resizeTo(w, h); presenterWin.focus(); } catch (e) {}
      return;
    }
    let win = null;
    try {
      win = window.open('presenter.html', 'labu_presenter', 'popup=yes,width=' + w + ',height=' + h + ',left=' + left + ',top=' + top);
    } catch (e) { win = null; }
    if (!win) {
      showToast('Popup blocked. Allow popups for this site, or press P to try again.');
      return;
    }
    presenterWin = win;
    try { win.focus(); } catch (e) {}
  }

  // ─── Second screen / projector ───
  let screenDetailsPromise = null;
  function ensureScreenDetails() {
    if (screenDetails) return Promise.resolve(screenDetails);
    if (isNative || !('getScreenDetails' in window)) return Promise.resolve(null);
    if (!screenDetailsPromise) {
      // Call this before window.open: opening a window uses up the click that
      // Chrome needs to show the window-management permission prompt.
      try {
        screenDetailsPromise = Promise.resolve(window.getScreenDetails()).then(function (details) {
          screenDetails = details;
          if (!screenListenerBound) {
            screenListenerBound = true;
            screenDetails.addEventListener('screenschange', onScreensChange);
          }
          return details;
        }).catch(function () {
          screenDetailsPromise = null;
          return null;
        });
      } catch (e) {
        screenDetailsPromise = null;
        return Promise.resolve(null);
      }
    }
    return screenDetailsPromise;
  }
  function externalScreen() {
    if (!screenDetails || !screenDetails.screens) return null;
    const cur = screenDetails.currentScreen;
    return screenDetails.screens.find(function (s) { return s !== cur; }) || null;
  }
  let projectionPlaceTimers = [];
  function clearProjectionPlaceTimers() {
    while (projectionPlaceTimers.length) clearTimeout(projectionPlaceTimers.pop());
  }
  function projectionRect(scr) {
    const left = typeof scr.availLeft === 'number' ? scr.availLeft : (typeof scr.left === 'number' ? scr.left : 0);
    const top = typeof scr.availTop === 'number' ? scr.availTop : (typeof scr.top === 'number' ? scr.top : 0);
    const width = Math.max(640, Math.round(scr.availWidth || scr.width || 1280));
    const height = Math.max(360, Math.round(scr.availHeight || scr.height || 720));
    return { left: left, top: top, width: width, height: height };
  }
  function placeProjectionWindow(win, scr) {
    if (!win || win.closed) return;
    // Do not fight the browser while the projector is full screen.
    try { if (win.document && win.document.fullscreenElement) return; } catch (e) {}
    const r = projectionRect(scr);
    try { win.moveTo(r.left, r.top); win.resizeTo(r.width, r.height); } catch (e) {}
  }
  function scheduleProjectionPlace(win, scr) {
    // Windows can rescale a window when it crosses screens with different
    // display scaling. Place it again after the move has settled.
    clearProjectionPlaceTimers();
    [0, 150, 500, 1200, 2000].forEach(function (delay) {
      projectionPlaceTimers.push(setTimeout(function () {
        if (!state.active || !win || win.closed) return;
        placeProjectionWindow(win, scr);
      }, delay));
    });
  }
  function openProjectionWindow(scr, existing) {
    const r = projectionRect(scr);
    let win = existing && !existing.closed ? existing : null;
    if (!win) {
      try {
        win = window.open('projection.html', 'labu_projector', 'popup=yes,width=' + r.width + ',height=' + r.height + ',left=' + r.left + ',top=' + r.top);
      } catch (e) { win = null; }
      if (win) {
        try {
          win.addEventListener('load', function () { placeProjectionWindow(win, scr); });
        } catch (e) {}
      }
    }
    if (win) scheduleProjectionPlace(win, scr);
    return win;
  }
  function closeProjectionWindow() {
    clearProjectionPlaceTimers();
    if (projectionWin && !projectionWin.closed) {
      try { projectionWin.close(); } catch (e) {}
    }
    projectionWin = null;
  }
  function setExternal(on) {
    state.external = !!on;
    state.fsExternal = false;
    companionScreen = null;
    if (!overlay) return;
    overlay.classList.remove('external-fs');
    overlay.classList.toggle('external', state.external);
    if (state.host === 'studio') {
      // Studio stays the presenter view with or without a projector window.
      overlay.classList.remove('is-open');
      overlay.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('pres-active');
      broadcastState();
      return;
    }
    if (state.external) {
      // The overlay is not shown on this screen while the projector is live.
      overlay.classList.remove('is-open');
      overlay.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('pres-active');
      if (document.fullscreenElement) {
        fsExitPending = true;
        try {
          const p = document.exitFullscreen();
          if (p && typeof p.catch === 'function') p.catch(function () { fsExitPending = false; });
        } catch (e) { fsExitPending = false; }
      }
    } else {
      overlay.classList.add('is-open');
      overlay.setAttribute('aria-hidden', 'false');
      document.body.classList.add('pres-active');
      renderCurrentSlide(false);
    }
    broadcastState();
  }
  function fallbackToLocal(msg) {
    closeProjectionWindow();
    if (!state.active) return;
    const was = state.external;
    const wasFsExternal = state.fsExternal;
    state.external = false;
    state.fsExternal = false;
    companionScreen = null;
    if (overlay) overlay.classList.remove('external-fs', 'fs-pending');
    if (document.fullscreenElement) {
      fsExitPending = true;
      try {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () { fsExitPending = false; });
      } catch (e) { fsExitPending = false; }
    }
    if (wasFsExternal && state.host === 'studio') {
      try { if (presenterWin && !presenterWin.closed) presenterWin.close(); } catch (e) {}
      presenterWin = null;
    }
    if (state.host === 'studio') {
      // The show keeps running inside Slide Studio; no overlay on this screen.
      if (overlay) {
        overlay.classList.remove('external', 'is-open');
        overlay.setAttribute('aria-hidden', 'true');
      }
      document.body.classList.remove('pres-active');
      if (was && msg) showToast(msg);
      broadcastState();
      return;
    }
    if (overlay) {
      overlay.classList.remove('external');
      if (!overlay.classList.contains('is-open')) overlay.classList.add('is-open');
      overlay.setAttribute('aria-hidden', 'false');
    }
    document.body.classList.add('pres-active');
    showControls();
    renderCurrentSlide(false);
    updateBlackout();
    if (was) showToast(msg || 'Showing on this screen.');
    broadcastState();
  }
  // Opens the slide overlay full screen on the other screen and then opens
  // the presenter popup on this screen. Chrome allows both from one click
  // when the site has screen permission (Fullscreen Companion Window).
  function requestExternalFullscreen(scr) {
    return new Promise(function (resolve) {
      if (!overlay || typeof overlay.requestFullscreen !== 'function') { resolve(false); return; }
      pendingExternalFs = true;
      overlay.classList.add('is-open', 'fs-pending');
      overlay.classList.remove('controls-hidden', 'external');
      overlay.setAttribute('aria-hidden', 'false');
      renderCurrentSlide(false);
      let p;
      try {
        p = overlay.requestFullscreen({ navigationUI: 'hide', screen: scr });
      } catch (e) {
        pendingExternalFs = false;
        overlay.classList.remove('fs-pending');
        resolve(false);
        return;
      }
      let done = false;
      function finish(ok) {
        if (done) return;
        done = true;
        pendingExternalFs = false;
        if (ok) overlay.classList.remove('fs-pending');
        resolve(!!ok && !!document.fullscreenElement);
      }
      if (!p || typeof p.then !== 'function') { finish(!!document.fullscreenElement); return; }
      p.then(function () { finish(true); }, function () { finish(false); });
      setTimeout(function () { finish(!!document.fullscreenElement); }, 2500);
    });
  }
  function activateExternalFullscreen(scr, presenterScreen) {
    companionScreen = scr;
    state.external = true;
    state.fsExternal = true;
    if (overlay) {
      overlay.classList.remove('fs-pending', 'external');
      overlay.classList.add('is-open', 'external-fs');
      overlay.setAttribute('aria-hidden', 'false');
    }
    document.body.classList.add('pres-active');
    renderCurrentSlide(false);
    updateBlackout();
    openPresenterWindow(presenterScreen || currentScreenInfo());
    broadcastState();
  }
  function requestOutputFullscreen(scr, presenterScreen) {
    return requestExternalFullscreen(scr).then(function (ok) {
      if (!ok) return false;
      activateExternalFullscreen(scr, presenterScreen);
      return true;
    });
  }
  async function startProjection(token) {
    const extended = !!(window.screen && window.screen.isExtended);
    if (extended) {
      let granted = !!screenDetails;
      if (!granted) {
        try {
          if (navigator.permissions && typeof navigator.permissions.query === 'function') {
            const status = await navigator.permissions.query({ name: 'window-management' });
            granted = !!(status && status.state === 'granted');
          }
        } catch (e) { granted = false; }
      }
      if (token !== projectionToken || !state.active) return;
      if (granted) {
        let details = null;
        try { details = await ensureScreenDetails(); } catch (e) { details = null; }
        if (token !== projectionToken || !state.active) return;
        if (details && details.screens) {
          const origin = details.currentScreen || currentScreenInfo();
          const scr = details.screens.find(function (s) { return s !== origin; }) || null;
          if (scr) {
            const ok = await requestOutputFullscreen(scr, origin);
            if (token !== projectionToken || !state.active) {
              if (ok && document.fullscreenElement) {
                try { const p = document.exitFullscreen(); if (p && p.catch) p.catch(function () {}); } catch (e) {}
              }
              return;
            }
            if (ok) return;
            // Full screen on the other screen did not work. Put the overlay
            // back and use the projector popup as before.
            if (overlay) {
              overlay.classList.remove('fs-pending');
              if (state.host === 'studio') {
                overlay.classList.remove('is-open');
                overlay.setAttribute('aria-hidden', 'true');
              }
            }
          }
        }
      }
    }
    if (token !== projectionToken || !state.active) return;
    if (extended) ensureScreenDetails();
    if (state.host !== 'studio') openPresenterWindow();
    if (extended) {
      try {
        projectionWin = window.open('projection.html', 'labu_projector', 'popup=yes,width=960,height=540,left=60,top=40');
      } catch (e) { projectionWin = null; }
    }
    maybeProjectExternal();
    if (state.host !== 'studio') requestFs();
  }
  async function maybeProjectExternal() {
    if (!state.active || isNative || state.fsExternal) return;
    if (state.external && projectionWin && !projectionWin.closed) return;
    const details = await ensureScreenDetails();
    if (!state.active) return;
    const scr = externalScreen();
    if (!scr) {
      // The permission prompt was denied or the extra screen went away. Close
      // the empty projector window opened during the click, then fall back.
      if (state.external) { fallbackToLocal('Second screen is gone. Showing on this screen.'); return; }
      closeProjectionWindow();
      if (window.screen && window.screen.isExtended) {
        showToast('Allow this site to use your screens (Window management), then start the show again.');
      }
      return;
    }
    const win = openProjectionWindow(scr, projectionWin);
    if (!win) {
      showToast('Allow popups to project on the second screen.');
      return;
    }
    projectionWin = win;
    setExternal(true);
    // Reader flow keeps its presenter; Studio itself is the presenter view.
    if (state.host !== 'studio') openPresenterWindow(details.currentScreen);
  }
  function onScreensChange() {
    if (!state.active) return;
    if (state.fsExternal) {
      const still = !!(screenDetails && screenDetails.screens && companionScreen && screenDetails.screens.indexOf(companionScreen) >= 0);
      if (!still) fallbackToLocal('Second screen is gone. Showing on this screen.');
      return;
    }
    if (state.external) {
      if (!projectionWin || projectionWin.closed) { fallbackToLocal('Projector window closed. Showing on this screen.'); return; }
      const scr = externalScreen();
      if (!scr) { fallbackToLocal('Second screen is gone. Showing on this screen.'); return; }
      scheduleProjectionPlace(projectionWin, scr);
      return;
    }
    maybeProjectExternal();
  }

  // ─── Fullscreen ───
  function requestFs() {
    if (!overlay || document.fullscreenElement) return;
    if (typeof overlay.requestFullscreen !== 'function') return;
    try {
      const p = overlay.requestFullscreen({ navigationUI: 'hide' });
      if (p && typeof p.catch === 'function') p.catch(function () {});
    } catch (e) {}
  }
  function toggleFullscreen() {
    if (!overlay) return;
    if (document.fullscreenElement) {
      fsExitPending = true;
      try {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () { fsExitPending = false; });
      } catch (e) { fsExitPending = false; }
      return;
    }
    if (typeof overlay.requestFullscreen !== 'function') {
      showToast('Fullscreen is not available in this browser.');
      return;
    }
    try {
      const p = overlay.requestFullscreen({ navigationUI: 'hide' });
      if (p && typeof p.catch === 'function') {
        p.catch(function () { showToast('Fullscreen is not available in this browser.'); });
      }
    } catch (e) {
      showToast('Fullscreen is not available in this browser.');
    }
  }
  document.addEventListener('fullscreenchange', function () {
    if (!state.active || !overlay) return;
    // Escape on the fullscreen output of the second screen ends the show.
    // The browser may consume Escape before the page gets the key event, so
    // treat leaving fullscreen on that output as the end of the presentation.
    if (!document.fullscreenElement && state.fsExternal) {
      fsExitPending = false;
      endPresentation();
      return;
    }
    if (state.external) return;
    if (document.fullscreenElement) { fsExitPending = false; return; }
    if (fsExitPending) { fsExitPending = false; return; }
    // Losing fullscreen (for example when the presenter window takes focus)
    // must not end the show. The overlay stays open in windowed mode.
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (state.active) renderCurrentSlide(false); }, 80);
    showControls();
    showToast('Full screen is off. Press F to go full screen again.');
  });
  window.addEventListener('resize', function () {
    if (!state.active) return;
    if (state.external && !state.fsExternal) return;
    if (state.host === 'studio' && !state.fsExternal && !pendingExternalFs) return;
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (state.active && overlayIsOutput()) renderCurrentSlide(false); }, 80);
  });

  // ─── Start / end ───
  function start(song, bookLabel) {
    if (!song || !Core) return;
    const slides = Core.buildSlides(song, bookLabel || '');
    startDeck(slides, {
      title: song.title || 'Untitled',
      subtitle: slides[0] ? (slides[0].subtitle || '') : '',
      songId: song.id || '',
      bookLabel: bookLabel || '',
      host: 'reader',
    });
  }

  function startDeck(slides, opts) {
    if (!Core || !Array.isArray(slides) || !slides.length) return;
    if (state.active) endPresentation();
    opts = opts || {};
    // Every show starts in manual mode. The operator can turn on auto-advance
    // from the controls or the settings drawer when it is needed.
    state.settings = Core.withPatch(Core.loadSettings(), { autoAdvance: false });
    ensureOverlay();

    state.slides = slides.map(function (s) { return Object.assign({}, s); });
    state.index = Math.max(0, Math.min(state.slides.length - 1, Math.round(Number(opts.index) || 0)));
    state.song = { id: opts.songId || '', title: opts.title || 'Untitled' };
    state.bookLabel = opts.bookLabel || '';
    state.subtitle = opts.subtitle != null ? String(opts.subtitle) : (state.slides[0] ? (state.slides[0].subtitle || '') : '');
    state.host = opts.host === 'studio' ? 'studio' : 'reader';
    state.playing = false;
    state.blackout = false;
    state.external = false;
    state.fsExternal = false;
    companionScreen = null;
    pendingExternalFs = false;
    state.slideElapsed = 0;
    state.timerMs = 0;
    state.timerRunning = false;
    state.active = true;

    const studioHost = state.host === 'studio';
    panelOpen = false;
    panelEl.classList.remove('open');
    overlay.classList.remove('controls-hidden', 'blackout-on', 'external', 'external-fs', 'fs-pending');
    if (studioHost) {
      // Slide Studio is the presenter view, so the overlay stays hidden.
      // Slides go to a second screen when one is found; otherwise the
      // Studio live preview is the only output.
      overlay.classList.remove('is-open');
      overlay.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('pres-active');
    } else {
      overlay.classList.add('is-open');
      overlay.setAttribute('aria-hidden', 'false');
      document.body.classList.add('pres-active');
      lastFocus = document.activeElement && typeof document.activeElement.focus === 'function' ? document.activeElement : null;
      Core.applySlideVars(overlay, state.settings);
      Core.applySettingsForm(settingsHost, state.settings);
      renderCurrentSlide(false);
      updateBlackout();
      showControls();
      try { overlay.focus({ preventScroll: true }); } catch (e) {}
    }

    startTicker();
    broadcastState();
    if (isNative) {
      if (!studioHost) requestFs();
    } else {
      const token = ++projectionToken;
      startProjection(token);
    }
  }

  function setDeck(slides) {
    if (!state.active || !Array.isArray(slides) || !slides.length) return;
    const cur = state.slides[state.index];
    let nextIdx = state.index;
    if (cur) {
      // Follow the live slide by its own id first, so reordering songs or
      // slides keeps the same slide on screen.
      let found = -1;
      if (cur.uid) found = slides.findIndex(function (s) { return s.uid === cur.uid; });
      if (found < 0 && cur.songUid) {
        found = slides.findIndex(function (s) { return s.songUid === cur.songUid && s.songSlideIndex === cur.songSlideIndex; });
      }
      if (found >= 0) nextIdx = found;
    }
    state.slides = slides.map(function (s) { return Object.assign({}, s); });
    state.index = Math.max(0, Math.min(state.slides.length - 1, nextIdx));
    if (state.slideElapsed > state.settings.interval * 1000) state.slideElapsed = 0;
    if (!state.external) renderCurrentSlide(false);
    broadcastState();
  }

  function endPresentation() {
    if (!state.active) return;
    state.active = false;
    state.playing = false;
    state.external = false;
    state.fsExternal = false;
    companionScreen = null;
    pendingExternalFs = false;
    projectionToken++;
    stopTicker();
    clearTimeout(hideTimer);
    clearTimeout(toastTimer);
    clearTimeout(resizeTimer);
    if (bus) bus.post({ type: 'ended', hostId: HOST_ID });
    cancelSessionSave();
    Core.clearSession();
    clearProjectionPlaceTimers();
    try { if (presenterWin && !presenterWin.closed) presenterWin.close(); } catch (e) {}
    try { if (projectionWin && !projectionWin.closed) projectionWin.close(); } catch (e) {}
    presenterWin = null;
    projectionWin = null;
    panelOpen = false;
    if (document.fullscreenElement) {
      fsExitPending = true;
      try {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () { fsExitPending = false; });
      } catch (e) { fsExitPending = false; }
    }
    if (overlay) {
      overlay.classList.remove('is-open', 'controls-hidden', 'blackout-on', 'auto-off', 'external', 'external-fs', 'fs-pending');
      overlay.setAttribute('aria-hidden', 'true');
      if (panelEl) panelEl.classList.remove('open');
      if (host) host.innerHTML = '';
      if (document.activeElement && overlay.contains(document.activeElement)) {
        try { document.activeElement.blur(); } catch (e) {}
      }
    }
    document.body.classList.remove('pres-active');
    if (lastFocus && document.contains(lastFocus) && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus({ preventScroll: true }); } catch (e) {}
    }
    lastFocus = null;
  }

  // ─── Global keyboard ───
  document.addEventListener('keydown', function (e) {
    if (!state.active) return;
    // Escape on the second-screen output ends the show even when Slide
    // Studio is the host of the show.
    if (e.key === 'Escape' && state.fsExternal) {
      e.preventDefault();
      endPresentation();
      return;
    }
    // Slide Studio handles its own keys when it is the presenter view.
    if (state.host === 'studio') return;
    const t = e.target;
    const tag = t && t.tagName;
    const inputLike = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable);
    if (inputLike) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSettingsPanel();
      }
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      if (panelOpen) closeSettingsPanel(); else endPresentation();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ':
        if (e.key === ' ' && tag === 'BUTTON') return;
        e.preventDefault(); next(); showControls(); break;
      case 'Enter':
        if (tag === 'BUTTON') return;
        e.preventDefault(); next(); showControls(); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace':
        e.preventDefault(); prev(); showControls(); break;
      case 'Home':
        e.preventDefault(); gotoSlide(0); showControls(); break;
      case 'End':
        e.preventDefault(); gotoSlide(state.slides.length - 1); showControls(); break;
      case 'f': case 'F':
        e.preventDefault(); toggleFullscreen(); showControls(); break;
      case 'p': case 'P':
        e.preventDefault(); openPresenterWindow(); showControls(); break;
      case 'b': case 'B':
        e.preventDefault(); toggleBlackout(); showControls(); break;
      case 'a': case 'A':
        e.preventDefault(); togglePlay(); showControls(); break;
      case 's': case 'S':
        e.preventDefault(); toggleSettingsPanel(); showControls(); break;
    }
  });

  window.addEventListener('beforeunload', function () {
    if (state.active) {
      try { if (presenterWin && !presenterWin.closed) presenterWin.close(); } catch (e) {}
      cancelSessionSave();
      Core.clearSession();
      if (bus) bus.post({ type: 'ended', hostId: HOST_ID });
    }
  });

  bus = Core.createBus(onBusMessage);

      if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      if (state.active && state.host !== 'studio') renderCurrentSlide(false);
    });
  }

  window.LabuPresent = {
    start: start,
    startDeck: startDeck,
    setDeck: setDeck,
    end: endPresentation,
    openPresenter: openPresenterWindow,
    isActive: function () { return state.active; },
    hostId: function () { return HOST_ID; },
    isStudioHost: function () { return state.active && state.host === 'studio'; },
    isExternal: function () { return !!state.external; },
    screenCount: function () { return screenDetails && screenDetails.screens ? screenDetails.screens.length : 1; },
  };
})();
