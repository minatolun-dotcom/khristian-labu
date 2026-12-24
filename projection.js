// Projector output window. Shows the live slide full-screen on a second display.
// It has no controls of its own except full screen; the presenter or Slide Studio
// sends commands over the shared bus.
(function () {
  'use strict';

  const Core = window.LabuPresentCore;
  if (!Core) return;

  const host = document.getElementById('projectionHost');
  const stage = document.getElementById('projectionStage');
  const blackoutEl = document.getElementById('projectionBlackout');
  const waitEl = document.getElementById('projectionWait');
  const hintEl = document.getElementById('projectionHint');
  const fsBtn = document.getElementById('projectionFsBtn');
  const progressFill = document.getElementById('projectionProgressFill');

  let bus = null;
  let st = null;
  let lastIndex = -1;
  let lastSlideKey = '';
  let hintTimer = null;
  let resizeTimer = null;
  let ending = false;
  let fsSelfExit = false;

  function showWait(on) {
    waitEl.classList.toggle('on', !!on);
  }

  function renderSlide(animated) {
    if (!st || !Array.isArray(st.slides) || !st.slides.length) { host.innerHTML = ''; return; }
    const slide = st.slides[st.index] || null;
    Core.applySlideVars(stage, st.settings || {});
    if (!slide) { host.innerHTML = ''; return; }
    const key = st.index + '|' + JSON.stringify(slide);
    if (key === lastSlideKey) { updateBlackout(); return; }
    lastSlideKey = key;
    host.innerHTML = Core.slideHTML(slide);
    const el = host.querySelector('.pres-slide');
    if (!el) return;
    fitSlide(el, stage.clientWidth, stage.clientHeight);
    if (animated && st.index !== lastIndex) {
      const forward = lastIndex < 0 || st.index >= lastIndex;
      el.classList.add(forward ? 'pres-enter-next' : 'pres-enter-prev');
      el.addEventListener('animationend', function () {
        el.classList.remove('pres-enter-next', 'pres-enter-prev');
      }, { once: true });
    }
    lastIndex = st.index;
    updateBlackout();
  }

  function fitSlide(el, w, h) {
    if (!el || !st) return;
    const slide = st.slides[st.index];
    const fit = Core.fitFactor(slide, st.settings || {}, { w: w, h: h });
    el.style.setProperty('--pres-fit', String(fit));
  }

  function updateBlackout() {
    const on = !!(st && st.blackout);
    blackoutEl.classList.toggle('on', on);
    stage.style.visibility = on ? 'hidden' : '';
  }

  function updateProgress(tick) {
    const p = tick && typeof tick.progress === 'number' ? tick.progress : 0;
    progressFill.style.transform = 'scaleX(' + Math.max(0, Math.min(1, p)) + ')';
    const auto = !!(st && st.settings && st.settings.autoAdvance);
    progressFill.parentNode.style.display = auto ? '' : 'none';
  }

  function applyState(next, animated) {
    if (!next || !Array.isArray(next.slides) || !next.slides.length) { showWait(true); return; }
    const prevIndex = st ? st.index : -1;
    st = next;
    showWait(false);
    if (next.index !== prevIndex) lastIndex = prevIndex;
    renderSlide(animated);
    updateProgress(null);
  }

  function onBusMessage(msg) {
    if (!msg) return;
    if (msg.type === 'state' && msg.state) {
      applyState(msg.state, true);
    } else if (msg.type === 'tick') {
      updateProgress(msg);
      if (st) {
        if (!!msg.blackout !== !!st.blackout) {
          st.blackout = !!msg.blackout;
          updateBlackout();
        }
      }
    } else if (msg.type === 'ended' || msg.type === 'inactive') {
      st = null;
      lastSlideKey = '';
      lastIndex = -1;
      host.innerHTML = '';
      blackoutEl.classList.remove('on');
      stage.style.visibility = '';
      showWait(true);
    }
  }

  function send(cmd) {
    if (bus) bus.post(Object.assign({ type: 'cmd' }, cmd));
  }

  function requestEnd() {
    if (ending) return;
    ending = true;
    send({ cmd: 'end' });
    // Close this window even if the controller window is already gone.
    setTimeout(function () { try { window.close(); } catch (e) {} }, 250);
  }

  function toggleFs() {
    if (document.fullscreenElement) {
      fsSelfExit = true;
      try {
        const p = document.exitFullscreen();
        if (p && typeof p.catch === 'function') p.catch(function () { fsSelfExit = false; });
      } catch (e) { fsSelfExit = false; }
    } else {
      const el = document.documentElement;
      if (el.requestFullscreen) {
        const p = el.requestFullscreen({ navigationUI: 'hide' });
        if (p && typeof p.catch === 'function') p.catch(function () {});
      }
    }
  }

  function showHint(ms) {
    hintEl.classList.add('show');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { hintEl.classList.remove('show'); }, ms || 6000);
  }

    function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    switch (e.key) {
      case 'Escape':
        e.preventDefault(); requestEnd(); break;
      case 'ArrowRight': case 'ArrowDown': case 'PageDown': case ' ':
        e.preventDefault(); send({ cmd: 'next' }); break;
      case 'ArrowLeft': case 'ArrowUp': case 'PageUp': case 'Backspace':
        e.preventDefault(); send({ cmd: 'prev' }); break;
      case 'Home':
        e.preventDefault(); send({ cmd: 'goto', index: 0 }); break;
      case 'End':
        e.preventDefault(); if (st) send({ cmd: 'goto', index: st.total - 1 }); break;
      case 'b': case 'B':
        e.preventDefault(); send({ cmd: 'toggleBlackout' }); break;
      case 'f': case 'F':
        e.preventDefault(); toggleFs(); break;
    }
  }

  fsBtn.addEventListener('click', function () {
    toggleFs();
    showHint(2600);
  });
  // Clicking the projector screen once fills the display. This makes
  // full screen easy on Windows, where popups do not open full screen.
  document.addEventListener('click', function (e) {
    if (document.fullscreenElement) return;
    if (e.target && e.target.closest && e.target.closest('#projectionFsBtn')) return;
    toggleFs();
  });
  document.addEventListener('keydown', onKey);
  document.addEventListener('mousemove', function () { showHint(2600); }, { passive: true });
  document.addEventListener('touchstart', function () { showHint(2600); }, { passive: true });
  document.addEventListener('fullscreenchange', function () {
    if (document.fullscreenElement) { fsSelfExit = false; hintEl.classList.remove('show'); return; }
    if (fsSelfExit) { fsSelfExit = false; return; }
    // Some browsers leave full screen on Escape without passing the key to the page.
    if (st && !ending) requestEnd();
  });

  window.addEventListener('resize', function () {
    if (!st) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      const el = host.querySelector('.pres-slide');
      if (el) fitSlide(el, stage.clientWidth, stage.clientHeight);
    }, 80);
  });

  window.addEventListener('beforeunload', function () {
    clearTimeout(hintTimer);
    clearTimeout(resizeTimer);
    if (bus) bus.close();
  });

  bus = Core.createBus(onBusMessage);

  // Recover a live show if this window opens late, then ask the controller for state.
  const saved = Core.loadSession();
  if (saved && saved.active && Array.isArray(saved.slides) && saved.slides.length) {
    applyState(saved, false);
  } else {
    showWait(true);
  }
  bus.post({ type: 'hello' });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      if (!st) return;
      const el = host.querySelector('.pres-slide');
      if (el) fitSlide(el, stage.clientWidth, stage.clientHeight);
    });
  }

  showHint(7000);
})();
