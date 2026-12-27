// Smoke test injected after bridge.js in the main window when the app is
// started with --smoke-test. It exercises the shell in a real web engine and
// posts one result object to Rust, which writes it out and sets the exit code.
(function () {
  'use strict';

  function post(msg) {
    try { window.ipc.postMessage(JSON.stringify(msg)); } catch (e) {}
  }
  function done(ok, payload) {
    post({ cmd: 'smoke', id: 'smoke', ok: !!ok, payload: payload });
  }
  function wait(cond, ms) {
    return new Promise(function (resolve) {
      var start = Date.now();
      (function tick() {
        var v = false;
        try { v = !!cond(); } catch (e) { v = false; }
        if (v) return resolve(true);
        if (Date.now() - start > ms) return resolve(false);
        setTimeout(tick, 100);
      })();
    });
  }

  function openBl1() {
    return new Promise(function (resolve) {
      try {
        currentList = SONGS['BL'].songs;
        var idx = currentList.findIndex(function (s) { return s.id === 'BL_1'; });
        if (idx < 0) { resolve(false); return; }
        currentSongIdx = idx;
        openSong(currentList[idx]);
        var start = Date.now();
        (function tick() {
          var detail = document.getElementById('detailView');
          var h1 = document.querySelector('#songDetail h1');
          if (detail && detail.classList.contains('active') && h1 && h1.textContent.trim()) { resolve(true); return; }
          if (Date.now() - start > 10000) { resolve(false); return; }
          setTimeout(tick, 100);
        })();
      } catch (e) {
        resolve(false);
      }
    });
  }

  async function run() {
    var checks = {};

    checks.origin = location.origin;
    checks.protocol = location.protocol;
    checks.href = location.href;
    checks.desktopFlag = window.LABU_DESKTOP === true;
    checks.cloudOff = window.LABU_CLOUD_API === '';
    checks.bridge = !!(window.LabuDesktop && window.KhristianDownload && window.__labuNative);
    checks.saveApi = !!(window.LabuDesktop && typeof window.LabuDesktop.saveFile === 'function');

    // Embedded files through the custom protocol.
    try {
      var vr = await fetch('version.json');
      checks.versionStatus = vr.status;
      var vj = await vr.json();
      checks.versionJson = vj.version || '';
    } catch (e) { checks.versionJson = ''; }
    try {
      var gr = await fetch('groups.json');
      var gj = await gr.json();
      checks.groupsJson = Array.isArray(gj) ? gj.length : (gj && gj.groups ? gj.groups.length : -1);
    } catch (e) { checks.groupsJson = -1; }
    try {
      var sr = await fetch('songs.json.gzip');
      checks.gzipOk = sr.ok;
      checks.gzipBytes = (await sr.arrayBuffer()).byteLength;
    } catch (e) { checks.gzipOk = false; checks.gzipBytes = 0; }
    try {
      var fr = await fetch('assets/fonts/inter-400.woff2');
      checks.fontOk = fr.ok;
    } catch (e) { checks.fontOk = false; }
    try {
      var af = await fetch('assets/solfa/BL_1-t1.avif');
      checks.solfaOk = af.ok;
    } catch (e) { checks.solfaOk = false; }

    // App boot.
    checks.booted = await wait(function () {
      return typeof SONGS !== 'undefined' && typeof GROUPS !== 'undefined' &&
        Object.keys(SONGS).length >= 19 && !document.body.classList.contains('boot-loading');
    }, 40000);
    try {
      checks.books = Object.keys(SONGS).length;
      checks.songs = Object.values(SONGS).reduce(function (n, b) { return n + ((b.songs && b.songs.length) || 0); }, 0);
      checks.groups = GROUPS.length;
      checks.appVersion = APP_VERSION;
    } catch (e) { checks.books = 0; checks.songs = 0; checks.groups = 0; }
    checks.defaultFont = (window.LabuPresentCore && window.LabuPresentCore.defaultSettings) ? window.LabuPresentCore.defaultSettings().bodyFont : '';
    checks.studio = !!(window.LabuStudio && typeof window.LabuStudio.open === 'function');

    // No service worker in the desktop shell.
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.getRegistrations) {
        checks.serviceWorkers = (await navigator.serviceWorker.getRegistrations()).length;
      } else {
        checks.serviceWorkers = 0;
      }
    } catch (e) { checks.serviceWorkers = -1; }

    // Open a song from the corpus.
    checks.openedSong = checks.booted ? await openBl1() : false;

    // Native Save As path (writes into a temp folder in smoke mode).
    try {
      var saved = await window.LabuDesktop.saveFile('smoke-save.txt', new Blob(['hello smoke'], { type: 'text/plain' }), 'text/plain');
      checks.saved = !!(saved && saved.ok && saved.path);
      checks.savePath = (saved && saved.path) || '';
    } catch (e) { checks.saved = false; }

    // Monitors and the screen-details shim used by projection.
    try {
      var sd = await window.getScreenDetails();
      checks.screens = sd && sd.screens ? sd.screens.length : 0;
      checks.currentScreen = !!(sd && sd.currentScreen);
      checks.isExtended = window.screen.isExtended === (checks.screens > 1);
      var js = sd && sd.screens && sd.screens[0] ? sd.screens[0] : null;
      checks.screenWidth = js ? js.width : 0;
    } catch (e) { checks.screens = 0; checks.currentScreen = false; checks.isExtended = false; }
    try {
      var perm = await navigator.permissions.query({ name: 'window-management' });
      checks.windowPerm = perm && perm.state;
    } catch (e) { checks.windowPerm = ''; }

    // Native popup window (projector page) and its lifecycle.
    var pop = null;
    try {
      pop = window.open('projection.html', 'smoke_proj', 'popup=yes,width=640,height=360,left=40,top=40');
      checks.popupCreated = !!pop;
      if (pop) {
        checks.popupLoaded = await new Promise(function (resolve) {
          var t = setTimeout(function () { resolve(false); }, 20000);
          pop.addEventListener('load', function () { clearTimeout(t); resolve(true); });
          if (pop.closed) { clearTimeout(t); resolve(false); }
        });
        checks.popupOpen = !pop.closed;
        pop.close();
        checks.popupClosed = await wait(function () { return pop.closed === true; }, 10000);
      }
    } catch (e) {
      checks.popupCreated = false;
      checks.popupLoaded = false;
      checks.popupOpen = false;
      checks.popupClosed = false;
    }

    var ok = checks.desktopFlag && checks.cloudOff && checks.bridge && checks.saveApi &&
      checks.versionStatus === 200 && checks.versionJson && checks.versionJson === checks.appVersion &&
      checks.groupsJson >= 7 && checks.gzipOk && checks.gzipBytes > 100000 &&
      checks.fontOk && checks.solfaOk && checks.booted &&
      checks.books >= 19 && checks.songs > 6000 && checks.groups >= 7 &&
      checks.defaultFont === 'arialnarrow' && checks.studio &&
      checks.serviceWorkers === 0 && checks.openedSong && checks.saved &&
      checks.screens >= 1 && checks.currentScreen && checks.windowPerm === 'granted' &&
      checks.popupCreated && checks.popupLoaded && checks.popupOpen && checks.popupClosed;
    done(ok, checks);
  }

  window.addEventListener('load', function () {
    run().catch(function (e) {
      done(false, { error: String((e && e.stack) || e) });
    });
  });
})();
