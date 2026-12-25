// Presenter view window. Syncs with the projection overlay through the shared bus:
// shows current + next previews, all slides, clock/timer, controls and settings.
(function () {
  'use strict';

  const Core = window.LabuPresentCore;
  if (!Core) return;
  const root = document.getElementById('presenterRoot');

  let bus = null;
  let st = null;
  let lastTick = null;
  let lastSlidesKey = '';
  let lastActiveIdx = -1;
  let settingsOpen = false;
  let clockTimer = null;
  let lastStateJson = '';
  let lastSettingsJson = '';
  const el = {};

  function fmtTimer(ms) {
    ms = Math.max(0, Number(ms) || 0);
    const total = Math.floor(ms / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const p = function (n) { return String(n).padStart(2, '0'); };
    return h > 0 ? h + ':' + p(m) + ':' + p(s) : p(m) + ':' + p(s);
  }

  function build() {
    root.innerHTML = ''
      + '<div class="presenter-app">'
      +   '<header class="prv-top">'
      +     '<div class="prv-song">'
      +       '<div class="prv-kicker">Presenter view</div>'
      +       '<div class="prv-title" id="prvTitle">—</div>'
      +       '<div class="prv-sub" id="prvSub"></div>'
      +     '</div>'
      +     '<div class="prv-status">'
      +       '<div class="prv-stat"><span class="prv-stat-label">Clock</span><span class="prv-stat-value" id="prvClock">--:--</span></div>'
      +       '<div class="prv-stat prv-stat-timer"><span class="prv-stat-label">Timer</span><span class="prv-stat-value" id="prvTimer">00:00</span>'
      +         '<button type="button" class="prv-mini" id="prvTimerToggle" data-prv-act="timerToggle">Start</button>'
      +         '<button type="button" class="prv-mini" data-prv-act="timerReset">Reset</button></div>'
      +       '<div class="prv-stat"><span class="prv-stat-label">Slide</span><span class="prv-stat-value prv-counter" id="prvCounter">— / —</span></div>'
      +     '</div>'
      +   '</header>'
      +   '<main class="prv-main">'
      +     '<section class="prv-preview prv-current">'
      +       '<div class="prv-panel-head"><span>Current slide</span><span class="prv-panel-tag" id="prvCurTag"></span></div>'
      +       '<div class="prv-frame" id="prvCurrentFrame"></div>'
      +       '<div class="prv-progress" aria-hidden="true"><span class="prv-progress-fill" id="prvProgressFill"></span></div>'
      +     '</section>'
      +     '<section class="prv-preview prv-next">'
      +       '<div class="prv-panel-head"><span>Up next</span><span class="prv-panel-tag" id="prvNextTag"></span></div>'
      +       '<div class="prv-frame" id="prvNextFrame"></div>'
      +     '</section>'
      +     '<section class="prv-slides-panel">'
      +       '<div class="prv-panel-head"><span>All slides</span><span class="prv-panel-tag" id="prvSlidesHint">Click a slide to jump</span></div>'
      +       '<div class="prv-slides" id="prvSlides"></div>'
      +     '</section>'
      +   '</main>'
      +   '<footer class="prv-controls">'
      +     '<div class="prv-ctl-group">'
      +       '<button type="button" class="prv-btn" id="prvPrev" data-prv-act="prev" title="Previous slide (←)">← Prev</button>'
      +       '<button type="button" class="prv-btn" id="prvNext" data-prv-act="next" title="Next slide (→ or Space)">Next →</button>'
      +     '</div>'
      +     '<div class="prv-ctl-group prv-auto">'
      +       '<button type="button" class="prv-btn primary" id="prvPlay" data-prv-act="togglePlay" title="Auto-advance (A)">Pause auto</button>'
      +       '<label class="prv-inline-range">Interval <input type="range" id="prvInterval" min="2" max="60" step="1" value="8" aria-label="Seconds per slide"><span id="prvIntervalVal">8s</span></label>'
      +       '<label class="prv-inline-check"><input type="checkbox" id="prvLoop"><span>Loop</span></label>'
      +       '<span class="prv-auto-status" id="prvAutoStatus"></span>'
      +     '</div>'
      +     '<div class="prv-ctl-group">'
      +       '<button type="button" class="prv-btn" id="prvBlank" data-prv-act="toggleBlackout" title="Blank screen (B)">Blank screen</button>'
      +       '<button type="button" class="prv-btn" id="prvSettingsBtn" data-prv-act="openSettings">Settings</button>'
      +       '<button type="button" class="prv-btn danger" data-prv-act="end">End show</button>'
      +     '</div>'
      +   '</footer>'
      +   '<div class="prv-drawer-backdrop" id="prvDrawerBackdrop" data-prv-act="closeSettings"></div>'
      +   '<aside class="prv-settings-drawer" id="prvSettingsDrawer" aria-label="Slide settings">'
      +     '<div class="prv-drawer-head"><h2>Slide settings</h2><button type="button" class="prv-drawer-close" data-prv-act="closeSettings" aria-label="Close settings">&times;</button></div>'
      +     '<div class="prv-drawer-body" id="prvSettingsHost"></div>'
      +   '</aside>'
      +   '<div class="prv-empty" id="prvEmpty">'
      +     '<div class="prv-empty-card">'
      +       '<div class="prv-empty-mark" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/><polygon points="10 8 15 10 10 12"/></svg></div>'
      +       '<h2 id="prvEmptyTitle">No presentation is running</h2>'
      +       '<p id="prvEmptyText">Open a song and choose “Present slides”, or start a show from Slide Studio on the home page.</p>'
      +       '<button type="button" class="prv-btn primary" id="prvEmptyClose">Close window</button>'
      +     '</div>'
      +   '</div>'
      + '</div>';

    el.title = document.getElementById('prvTitle');
    el.sub = document.getElementById('prvSub');
    el.clock = document.getElementById('prvClock');
    el.timer = document.getElementById('prvTimer');
    el.timerToggle = document.getElementById('prvTimerToggle');
    el.counter = document.getElementById('prvCounter');
    el.currentFrame = document.getElementById('prvCurrentFrame');
    el.nextFrame = document.getElementById('prvNextFrame');
    el.curTag = document.getElementById('prvCurTag');
    el.nextTag = document.getElementById('prvNextTag');
    el.progressFill = document.getElementById('prvProgressFill');
    el.slides = document.getElementById('prvSlides');
    el.prev = document.getElementById('prvPrev');
    el.next = document.getElementById('prvNext');
    el.play = document.getElementById('prvPlay');
    el.interval = document.getElementById('prvInterval');
    el.intervalVal = document.getElementById('prvIntervalVal');
    el.loop = document.getElementById('prvLoop');
    el.autoStatus = document.getElementById('prvAutoStatus');
    el.blank = document.getElementById('prvBlank');
    el.settingsBtn = document.getElementById('prvSettingsBtn');
    el.drawer = document.getElementById('prvSettingsDrawer');
    el.drawerBackdrop = document.getElementById('prvDrawerBackdrop');
    el.settingsHost = document.getElementById('prvSettingsHost');
    el.empty = document.getElementById('prvEmpty');
    el.emptyTitle = document.getElementById('prvEmptyTitle');
    el.emptyText = document.getElementById('prvEmptyText');
    el.emptyClose = document.getElementById('prvEmptyClose');

    el.settingsHost.innerHTML = Core.settingsHTML(Core.loadSettings());
    Core.bindSettings(el.settingsHost, {
      onPatch: function (patch) { send({ cmd: 'setSettings', patch: patch }); },
      onTheme: function (id) { send({ cmd: 'setTheme', theme: id }); },
      onReset: function () { send({ cmd: 'resetSettings' }); },
    });

    document.addEventListener('click', function (e) {
      const goto = e.target.closest ? e.target.closest('[data-prv-goto]') : null;
      if (goto) {
        send({ cmd: 'goto', index: Number(goto.dataset.prvGoto) });
        return;
      }
      const actEl = e.target.closest ? e.target.closest('[data-prv-act]') : null;
      if (!actEl) return;
      handleAct(actEl.dataset.prvAct);
    });

    document.getElementById('prvEmptyClose').addEventListener('click', function () {
      try { window.close(); } catch (e) {}
    });

    el.interval.addEventListener('input', function () {
      el.intervalVal.textContent = el.interval.value + 's';
      send({ cmd: 'setSettings', patch: { interval: Number(el.interval.value) } });
    });
    el.loop.addEventListener('change', function () {
      send({ cmd: 'setSettings', patch: { loop: !!el.loop.checked } });
    });

    document.addEventListener('keydown', onKey);
    startClock();
  }

  function send(cmd) {
    if (bus) bus.post(Object.assign({ type: 'cmd' }, cmd));
  }

  function handleAct(act) {
    if (act === 'closeSettings') { closeSettings(); return; }
    if (!st) return;
    switch (act) {
      case 'prev': send({ cmd: 'prev' }); break;
      case 'next': send({ cmd: 'next' }); break;
      case 'togglePlay': send({ cmd: 'togglePlay' }); break;
      case 'timerToggle': send({ cmd: 'timerToggle' }); break;
      case 'timerReset': send({ cmd: 'timerReset' }); break;
      case 'toggleBlackout': send({ cmd: 'toggleBlackout' }); break;
      case 'openSettings': toggleSettings(); break;
      case 'end': send({ cmd: 'end' }); break;
    }
  }

  function openSettings() {
    settingsOpen = true;
    Core.applySettingsForm(el.settingsHost, st ? st.settings : Core.loadSettings());
    el.drawer.classList.add('open');
    el.drawerBackdrop.classList.add('show');
    el.settingsBtn.setAttribute('aria-expanded', 'true');
  }
  function closeSettings() {
    settingsOpen = false;
    el.drawer.classList.remove('open');
    el.drawerBackdrop.classList.remove('show');
    el.settingsBtn.setAttribute('aria-expanded', 'false');
  }
  function toggleSettings() {
    if (settingsOpen) closeSettings(); else openSettings();
  }

  function onKey(e) {
    if (e.key === 'Escape') {
      if (settingsOpen) { e.preventDefault(); closeSettings(); }
      return;
    }
    if (!st) return;
    const t = e.target;
    const tag = t && t.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || (t && t.isContentEditable)) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ':
        if (e.key === ' ' && tag === 'BUTTON') return;
        e.preventDefault(); send({ cmd: 'next' }); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace':
        e.preventDefault(); send({ cmd: 'prev' }); break;
      case 'Home':
        e.preventDefault(); send({ cmd: 'goto', index: 0 }); break;
      case 'End':
        e.preventDefault(); send({ cmd: 'goto', index: st.total - 1 }); break;
      case 'a': case 'A':
        e.preventDefault(); send({ cmd: 'togglePlay' }); break;
      case 'b': case 'B':
        e.preventDefault(); send({ cmd: 'toggleBlackout' }); break;
      case 't': case 'T':
        e.preventDefault(); send({ cmd: 'timerToggle' }); break;
      case 'r': case 'R':
        e.preventDefault(); send({ cmd: 'timerReset' }); break;
    }
  }

  function startClock() {
    const tickClock = function () {
      if (el.clock) el.clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    };
    tickClock();
    clockTimer = setInterval(tickClock, 1000);
  }

  function tagFor(slide) {
    if (!slide) return '';
    return slide.kind === 'title' ? 'Title' : (slide.label || '');
  }

  function slideContentKey(slide) {
    if (!slide) return '';
    if (slide.kind === 'title') return 't|' + (slide.title || '') + '|' + (slide.subtitle || '');
    return 's|' + (slide.type || '') + '|' + (slide.label || '') + '|' + (slide.verse || 0) + '|' + (slide.lines || []).join('\n');
  }
  function renderPreview(frame, slide, settings) {
    if (!frame) return;
    Core.applySlideVars(frame, settings);
    if (!slide) {
      frame.__slideKey = '';
      frame.classList.add('prv-frame-empty');
      frame.innerHTML = '<div class="prv-frame-placeholder">End of song</div>';
      return;
    }
    frame.classList.remove('prv-frame-empty');
    const key = slideContentKey(slide);
    if (frame.__slideKey === key) {
      const existing = frame.querySelector('.pres-slide');
      if (existing) {
        const fit = Core.fitFactor(slide, settings, { w: frame.clientWidth, h: frame.clientHeight });
        existing.style.setProperty('--pres-fit', String(fit));
      }
      return;
    }
    frame.__slideKey = key;
    frame.innerHTML = Core.slideHTML(slide);
    const slideEl = frame.querySelector('.pres-slide');
    if (slideEl) {
      const fit = Core.fitFactor(slide, settings, { w: frame.clientWidth, h: frame.clientHeight });
      slideEl.style.setProperty('--pres-fit', String(fit));
    }
  }

  function renderSlideList() {
    const key = (st.songId || '') + ':' + st.total + ':' + st.slides.map(function (s) {
      return (s.kind || '') + '|' + (s.label || s.title || '') + '|' + (s.subtitle || '') + '|' + (s.lines || []).join('\n');
    }).join('§');
    if (key !== lastSlidesKey) {
      lastSlidesKey = key;
      lastActiveIdx = -1;
      el.slides.innerHTML = st.slides.map(function (s, i) {
        const label = s.kind === 'title' ? 'Title' : s.label;
        const snippet = s.kind === 'title' ? (s.title || '') : ((s.lines && s.lines[0]) || '');
        return '<button type="button" class="prv-slide-item" data-prv-goto="' + i + '">'
          + '<span class="prv-slide-num">' + (i + 1) + '</span>'
          + '<span class="prv-slide-copy"><span class="prv-slide-label">' + Core.esc(label) + '</span>'
          + '<span class="prv-slide-snippet">' + Core.esc(snippet) + '</span></span>'
          + '</button>';
      }).join('');
    }
    el.slides.querySelectorAll('.prv-slide-item').forEach(function (btn) {
      const on = Number(btn.dataset.prvGoto) === st.index;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-current', on ? 'true' : 'false');
      if (on && lastActiveIdx !== st.index) btn.scrollIntoView({ block: 'nearest' });
    });
    lastActiveIdx = st.index;
  }

  function updateTick() {
    if (!st) return;
    const tick = lastTick;
    const progress = tick ? tick.progress : 0;
    el.progressFill.style.transform = 'scaleX(' + Math.max(0, Math.min(1, Number(progress) || 0)) + ')';
    el.timer.textContent = fmtTimer(tick ? tick.timerMs : st.timerMs);
    const running = tick ? tick.timerRunning : st.timerRunning;
    el.timerToggle.textContent = running ? 'Pause' : 'Start';
    const s = st.settings;
    let status;
    if (!s.autoAdvance) status = 'Auto-advance off';
    else if (st.blackout) status = 'Blank screen';
    else if (st.playing) {
      const rem = tick ? Math.max(0, tick.remainingMs) : Math.max(0, s.interval * 1000);
      status = 'Next in ' + Math.max(0, Math.ceil(rem / 1000)) + 's';
    } else status = 'Paused';
    el.autoStatus.textContent = status;
    el.autoStatus.classList.toggle('is-paused', !s.autoAdvance || !st.playing);
  }

  function updateControls() {
    const s = st.settings;
    el.prev.disabled = st.index <= 0;
    el.next.disabled = st.index >= st.total - 1 && !s.loop;
    const autoOn = !!s.autoAdvance && !!st.playing;
    el.play.disabled = st.total <= 1;
    el.play.textContent = autoOn ? 'Pause auto' : 'Start auto';
    el.play.classList.toggle('active', autoOn);
    if (document.activeElement !== el.interval) el.interval.value = String(s.interval);
    el.intervalVal.textContent = s.interval + 's';
    el.loop.checked = !!s.loop;
    el.blank.textContent = st.blackout ? 'Unblank screen' : 'Blank screen';
    el.blank.classList.toggle('active', !!st.blackout);
    el.blank.setAttribute('aria-pressed', st.blackout ? 'true' : 'false');
    el.timerToggle.textContent = st.timerRunning ? 'Pause' : 'Start';
  }

  function renderAll() {
    if (!st) return;
    const curSlide = st.slides[st.index];
    el.title.textContent = (curSlide && curSlide.songTitle) || st.songTitle || 'Untitled';
    el.sub.textContent = st.subtitle || st.bookLabel || '';
    el.counter.textContent = (st.index + 1) + ' / ' + st.total;
    el.curTag.textContent = tagFor(st.slides[st.index]);
    const nextSlide = st.slides[st.index + 1] || null;
    el.nextTag.textContent = nextSlide ? tagFor(nextSlide) : 'End of song';
    renderPreview(el.currentFrame, st.slides[st.index], st.settings);
    renderPreview(el.nextFrame, nextSlide, st.settings);
    renderSlideList();
    updateControls();
    const settingsJson = JSON.stringify(st.settings);
    if (settingsJson !== lastSettingsJson) {
      lastSettingsJson = settingsJson;
      Core.applySettingsForm(el.settingsHost, st.settings);
    }
    updateTick();
  }

  function showEmpty(title, text) {
    st = null;
    lastTick = null;
    lastSlidesKey = '';
    lastStateJson = '';
    lastSettingsJson = '';
    el.emptyTitle.textContent = title;
    el.emptyText.textContent = text;
    el.empty.classList.add('show');
    el.title.textContent = '—';
    el.sub.textContent = '';
    el.counter.textContent = '— / —';
    el.curTag.textContent = '';
    el.nextTag.textContent = '';
    el.progressFill.style.transform = 'scaleX(0)';
    el.timer.textContent = '00:00';
    el.autoStatus.textContent = '';
    renderPreview(el.currentFrame, null, Core.loadSettings());
    renderPreview(el.nextFrame, null, Core.loadSettings());
    el.slides.innerHTML = '';
    closeSettings();
  }

  function hideEmpty() {
    el.empty.classList.remove('show');
  }

  function onBusMessage(msg) {
    if (!msg) return;
    if (msg.type === 'state' && msg.state) {
      const sig = JSON.stringify(msg.state);
      if (sig === lastStateJson) return;
      lastStateJson = sig;
      st = msg.state;
      lastTick = null;
      hideEmpty();
      renderAll();
    } else if (msg.type === 'tick') {
      lastTick = msg;
      if (st) updateTick();
    } else if (msg.type === 'inactive') {
      showEmpty('No presentation is running', 'Open a song and choose “Present slides”, or start a show from Slide Studio on the home page.');
    } else if (msg.type === 'ended') {
      showEmpty('Presentation ended', 'Start another song or Slide Studio event to continue presenting.');
    }
  }

  build();
  bus = Core.createBus(onBusMessage);
  const saved = Core.loadSession();
  if (saved && saved.active && Array.isArray(saved.slides) && saved.slides.length) {
    st = saved;
    lastStateJson = JSON.stringify(saved);
    hideEmpty();
    renderAll();
  } else {
    showEmpty('No presentation is running', 'Open a song and choose “Present slides”, or start a show from Slide Studio on the home page.');
  }
  bus.post({ type: 'hello' });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { if (st) renderAll(); });
  }
  let resizeTimer = null;
  window.addEventListener('resize', function () {
    if (!st) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (st) renderAll(); }, 80);
  });

  window.addEventListener('beforeunload', function () {
    clearTimeout(resizeTimer);
    if (clockTimer) clearInterval(clockTimer);
    if (bus) bus.close();
  });
})();
