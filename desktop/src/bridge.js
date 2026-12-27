// Khristian Labu desktop shell bridge. Injected by the Rust shell before any
// page script runs. It keeps the web UI unchanged and maps the few browser-only
// features it uses to native windows, native fullscreen, native Save As dialogs,
// and the native monitor list.
(function () {
  'use strict';

  // wry injects initialization scripts into every frame on Windows. The app has
  // no iframes; skip subframes so child frames do not install a second bridge.
  try {
    if (window.top !== window.self) return;
  } catch (e) {
    return;
  }
  if (window.__labuBridgeInstalled) return;
  window.__labuBridgeInstalled = true;

  // The desktop app is fully offline: hide website-only entry points and turn
  // cloud sync off (cloud-sync.js reads window.LABU_CLOUD_API).
  window.LABU_DESKTOP = true;
  window.LABU_CLOUD_API = '';

  function post(msg) {
    var ipc = window.ipc;
    if (!ipc || typeof ipc.postMessage !== 'function') return false;
    try {
      ipc.postMessage(JSON.stringify(msg));
      return true;
    } catch (e) {
      return false;
    }
  }

  var pending = {};
  var reqSeq = 0;
  function request(cmd, payload) {
    return new Promise(function (resolve) {
      var id = 'r' + (++reqSeq);
      pending[id] = resolve;
      var msg = { cmd: cmd, id: id };
      if (payload) for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
      if (!post(msg)) {
        delete pending[id];
        resolve({ ok: false, error: 'Native bridge is not ready' });
      }
    });
  }

  function toast(text) {
    try {
      if (typeof showToast === 'function') showToast(text);
    } catch (e) { /* popup pages have no toast */ }
  }

  function isAppUrl(abs) {
    try {
      var u = new URL(abs, location.href);
      return u.protocol === location.protocol && u.host === location.host;
    } catch (e) {
      return false;
    }
  }

  // ─── Replies from Rust ────────────────────────────────────────────────────
  var native = {
    resolve: function (id, payload) {
      var done = pending[id];
      if (!done) return;
      delete pending[id];
      done(payload);
    },
    popup: function (id, event) {
      var proxy = popupsById[id];
      if (!proxy) return;
      if (event === 'load') {
        if (proxy.__loaded) return;
        proxy.__loaded = true;
        var fns = proxy.__loadFns.slice();
        proxy.__loadFns.length = 0;
        for (var i = 0; i < fns.length; i++) {
          try { fns[i].call(proxy, { type: 'load', target: proxy }); } catch (e) {}
        }
      } else if (event === 'closed') {
        proxy.closed = true;
        if (proxy.__name && popupsByName[proxy.__name] === proxy) delete popupsByName[proxy.__name];
        var unload = proxy.__unloadFns.slice();
        proxy.__unloadFns.length = 0;
        for (var j = 0; j < unload.length; j++) {
          try { unload[j].call(proxy, { type: 'unload', target: proxy }); } catch (e) {}
        }
      }
    },
    displays: function (payload) {
      applyDisplays(payload);
    }
  };
  window.__labuNative = native;

  // ─── File saves ──────────────────────────────────────────────────────────
  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '').split(',')[1] || ''); };
      reader.onerror = function () { reject(reader.error || new Error('Could not read the file')); };
      reader.readAsDataURL(blob);
    });
  }

  function nameFromUrl(abs) {
    try {
      var u = new URL(abs);
      var last = decodeURIComponent((u.pathname.split('/').pop()) || '');
      return last || 'file';
    } catch (e) {
      return 'file';
    }
  }

  function reportSave(result) {
    window.__labuLastSave = result || null;
    if (result && result.ok) {
      window.__labuLastPath = result.path || '';
      toast('Saved');
    } else if (!(result && result.cancelled)) {
      toast('Could not save the file');
    }
  }

  function downloadUrl(abs, name) {
    var url = abs;
    if (url.indexOf('blob:') === 0 || url.indexOf('data:') === 0 || isAppUrl(url)) {
      return fetch(url).then(function (res) {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.blob();
      }).then(function (blob) {
        return window.LabuDesktop.saveFile(name, blob, blob.type);
      });
    }
    // Cross-origin and other schemes cannot be fetched from the page.
    return window.LabuDesktop.openExternal(url), Promise.resolve({ ok: false, error: 'Unsupported link' });
  }

  window.LabuDesktop = {
    // data: a Blob or a base64 string. Resolves with { ok, path } or
    // { ok: false, cancelled: true } or { ok: false, error }.
    saveFile: function (name, data, mime) {
      var safeName = String(name == null ? '' : name) || 'file';
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        var type = mime || data.type || '';
        return blobToBase64(data).then(function (b64) {
          return request('saveFile', { name: safeName, mime: type, data: b64 });
        }, function (err) {
          return { ok: false, error: String((err && err.message) || err) };
        });
      }
      if (typeof data === 'string') {
        return request('saveFile', { name: safeName, mime: mime || '', data: data });
      }
      return Promise.resolve({ ok: false, error: 'No file data' });
    },
    openExternal: function (url) {
      var abs;
      try { abs = new URL(String(url), location.href).href; } catch (e) { return; }
      post({ cmd: 'openExternal', url: abs });
    }
  };

  // Existing Capacitor bridge used by share.js for solfa downloads.
  window.KhristianDownload = {
    save: function (name, b64, mime) {
      request('saveFile', { name: String(name || 'file'), mime: mime || '', data: String(b64 || '') }).then(reportSave);
    }
  };

  // ─── Clicks: downloads and external links ─────────────────────────────────
  document.addEventListener('click', function (e) {
    var t = e.target;
    var a = t && t.closest ? t.closest('a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    var abs;
    try { abs = new URL(href, location.href).href; } catch (err) { return; }
    var target = String(a.getAttribute('target') || '').toLowerCase();
    var ext = !isAppUrl(abs);
    var isDownload = a.hasAttribute('download');

    if (isDownload) {
      e.preventDefault();
      var name = a.getAttribute('download') || nameFromUrl(abs);
      downloadUrl(abs, name).then(reportSave, function (err) {
        window.__labuLastSave = { ok: false, error: String((err && err.message) || err) };
        toast('Could not save the file');
      });
      return;
    }
    if (ext && (target === '_blank' || target === '_system' || /^[a-z][a-z0-9+.-]*:/i.test(href))) {
      e.preventDefault();
      if (target === '_blank' || target === '_system' || /^(https?|mailto|tel):/i.test(abs)) {
        window.LabuDesktop.openExternal(abs);
      }
      return;
    }
    if (target === '_blank' || target === '_system') {
      // No native new-tab for in-app pages; keep the current window as is.
      e.preventDefault();
    }
  }, true);

  // ─── window.open / window.close ──────────────────────────────────────────
  var popupsById = {};
  var popupsByName = {};
  var popupSeq = 0;

  function makeProxy(id) {
    var proxy = {
      closed: false,
      __id: id,
      __name: '',
      __loaded: false,
      __loadFns: [],
      __unloadFns: [],
      focus: function () { if (!proxy.closed) post({ cmd: 'popupFocus', id: id }); },
      close: function () { if (!proxy.closed) post({ cmd: 'popupClose', id: id }); },
      moveTo: function (x, y) {
        if (proxy.closed) return;
        var nx = Number(x), ny = Number(y);
        if (isFinite(nx) && isFinite(ny)) post({ cmd: 'popupMove', id: id, x: nx, y: ny });
      },
      resizeTo: function (w, h) {
        if (proxy.closed) return;
        var nw = Number(w), nh = Number(h);
        if (isFinite(nw) && isFinite(nh)) post({ cmd: 'popupResize', id: id, w: nw, h: nh });
      },
      addEventListener: function (type, fn) {
        if (typeof fn !== 'function') return;
        if (type === 'load') {
          if (proxy.__loaded) setTimeout(function () { try { fn.call(proxy, { type: 'load', target: proxy }); } catch (e) {} }, 0);
          else proxy.__loadFns.push(fn);
        } else if (type === 'unload') {
          proxy.__unloadFns.push(fn);
        }
      },
      removeEventListener: function (type, fn) {
        var list = type === 'load' ? proxy.__loadFns : (type === 'unload' ? proxy.__unloadFns : null);
        if (!list) return;
        var i = list.indexOf(fn);
        if (i >= 0) list.splice(i, 1);
      },
      dispatchEvent: function () { return true; }
    };
    return proxy;
  }

  function parseFeatures(features) {
    var out = {};
    if (!features) return out;
    String(features).split(',').forEach(function (part) {
      var kv = part.split('=');
      if (kv.length < 2) return;
      var key = kv[0].trim().toLowerCase();
      var val = Number(kv[1].trim());
      if (!isFinite(val)) return;
      if (key === 'left' || key === 'top' || key === 'width' || key === 'height') out[key] = val;
    });
    return out;
  }

  window.open = function (url, name, features) {
    if (url == null || url === '') url = 'about:blank';
    var abs;
    try { abs = new URL(String(url), location.href).href; } catch (e) { return null; }
    if (!isAppUrl(abs)) {
      if (/^(https?|mailto|tel):/i.test(abs)) window.LabuDesktop.openExternal(abs);
      return null;
    }
    var nm = name == null ? '' : String(name);
    if (nm && popupsByName[nm] && !popupsByName[nm].closed) {
      popupsByName[nm].focus();
      return popupsByName[nm];
    }
    var f = parseFeatures(features);
    var id = 'p' + (++popupSeq) + '-' + Math.random().toString(36).slice(2, 8);
    var proxy = makeProxy(id);
    proxy.__name = nm;
    popupsById[id] = proxy;
    if (nm) popupsByName[nm] = proxy;
    var u = new URL(abs);
    post({ cmd: 'popupOpen', id: id, name: nm, url: u.pathname + u.search + u.hash, x: f.left, y: f.top, w: f.width, h: f.height });
    return proxy;
  };

  window.close = function () {
    post({ cmd: 'closeSelf' });
  };

  // ─── Fullscreen (native window fullscreen) ────────────────────────────────
  var fsEl = null;

  function dispatchFsChange() {
    try { document.dispatchEvent(new Event('fullscreenchange')); } catch (e) {}
  }

  function setFullscreen(el, screenObj) {
    var prev = fsEl;
    fsEl = el || null;
    if (fsEl) {
      var idx = screenObj && typeof screenObj.__index === 'number' ? screenObj.__index : null;
      post({ cmd: 'setFullscreen', on: true, display: idx });
    } else if (prev) {
      post({ cmd: 'setFullscreen', on: false });
    }
    dispatchFsChange();
  }

  function overrideGetter(obj, prop, getter) {
    try {
      Object.defineProperty(obj, prop, { configurable: true, enumerable: true, get: getter });
      return true;
    } catch (e) {
      return false;
    }
  }

  overrideGetter(Document.prototype, 'fullscreenElement', function () { return fsEl; }) ||
    overrideGetter(document, 'fullscreenElement', function () { return fsEl; });
  overrideGetter(Document.prototype, 'fullscreenEnabled', function () { return true; }) ||
    overrideGetter(document, 'fullscreenEnabled', function () { return true; });

  Element.prototype.requestFullscreen = function (opts) {
    setFullscreen(this, opts && opts.screen);
    return Promise.resolve();
  };
  Element.prototype.webkitRequestFullscreen = Element.prototype.requestFullscreen;
  Document.prototype.exitFullscreen = function () {
    setFullscreen(null, null);
    return Promise.resolve();
  };

  // Browsers exit fullscreen on Escape without handing the key to the page.
  window.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && fsEl) {
      e.preventDefault();
      e.stopImmediatePropagation();
      setFullscreen(null, null);
    }
  }, true);

  // ─── Monitors (screen.isExtended / getScreenDetails) ─────────────────────
  var rawScreens = [];
  var currentIndex = 0;
  var screenObjs = [];
  var screenDetailsObj = null;
  var screenListeners = [];

  function makeScreenObject(o, raw) {
    o.__index = raw.index;
    o.label = raw.label || ('Screen ' + (raw.index + 1));
    o.isPrimary = !!raw.primary;
    o.isInternal = false;
    o.left = raw.left;
    o.top = raw.top;
    o.width = raw.width;
    o.height = raw.height;
    o.availLeft = raw.availLeft;
    o.availTop = raw.availTop;
    o.availWidth = raw.availWidth;
    o.availHeight = raw.availHeight;
    o.scaleFactor = raw.scaleFactor || 1;
    o.devicePixelRatio = raw.scaleFactor || 1;
    o.colorDepth = 24;
    o.pixelDepth = 24;
    o.orientation = { type: 'landscape-primary', angle: 0 };
    if (typeof o.addEventListener !== 'function') {
      o.addEventListener = function () {};
      o.removeEventListener = function () {};
      o.dispatchEvent = function () { return true; };
    }
    return o;
  }

  function ensureDetails() {
    if (!screenDetailsObj) {
      screenDetailsObj = {
        screens: screenObjs,
        currentScreen: null,
        oncurrentscreenchange: null,
        onscreenschange: null,
        addEventListener: function (type, fn) {
          if (typeof fn === 'function' && (type === 'screenschange' || type === 'currentscreenchange')) {
            if (screenListeners.indexOf(fn) < 0) screenListeners.push(fn);
          }
        },
        removeEventListener: function (type, fn) {
          var i = screenListeners.indexOf(fn);
          if (i >= 0) screenListeners.splice(i, 1);
        },
        dispatchEvent: function () { return true; }
      };
    }
    return screenDetailsObj;
  }

  function applyDisplays(payload) {
    var raw = (payload && Array.isArray(payload.screens)) ? payload.screens : [];
    var cur = payload && typeof payload.current === 'number' ? payload.current : 0;
    if (!raw.length) {
      // Fallback: describe the current browser screen as the only display.
      var s = window.screen || {};
      raw = [{
        index: 0,
        label: 'Screen 1',
        primary: true,
        left: 0, top: 0,
        width: s.width || 1280, height: s.height || 800,
        availLeft: typeof s.availLeft === 'number' ? s.availLeft : 0,
        availTop: typeof s.availTop === 'number' ? s.availTop : 0,
        availWidth: s.availWidth || s.width || 1280,
        availHeight: s.availHeight || s.height || 800,
        scaleFactor: window.devicePixelRatio || 1
      }];
    }
    raw = raw.map(function (r, i) {
      return {
        index: typeof r.index === 'number' ? r.index : i,
        label: r.label, primary: !!r.primary,
        left: r.left, top: r.top, width: r.width, height: r.height,
        availLeft: r.availLeft, availTop: r.availTop, availWidth: r.availWidth, availHeight: r.availHeight,
        scaleFactor: r.scaleFactor || 1
      };
    });
    if (cur < 0 || cur >= raw.length) cur = 0;
    var unchanged = rawScreens.length === raw.length && cur === currentIndex &&
      raw.every(function (r, i) {
        var o = rawScreens[i];
        return o && o.left === r.left && o.top === r.top && o.width === r.width && o.height === r.height &&
          o.scaleFactor === r.scaleFactor && o.label === r.label && o.primary === r.primary;
      });
    if (unchanged) return ensureDetails();
    rawScreens = raw;
    currentIndex = cur;
    screenObjs.length = raw.length;
    for (var i = 0; i < raw.length; i++) screenObjs[i] = makeScreenObject(screenObjs[i] || {}, raw[i]);
    var listeners = screenListeners.slice();
    var details = ensureDetails();
    details.currentScreen = screenObjs[cur] || screenObjs[0] || null;
    for (var k = 0; k < listeners.length; k++) {
      try { listeners[k].call(details, new Event('screenschange')); } catch (e) {}
    }
    return details;
  }

  window.getScreenDetails = function () {
    return request('getDisplays', {}).then(function (payload) {
      return applyDisplays(payload);
    });
  };

  var isExtendedGetter = function () { return rawScreens.length > 1; };
  if (window.screen) {
    overrideGetter(window.screen, 'isExtended', isExtendedGetter) ||
      overrideGetter(Screen.prototype, 'isExtended', isExtendedGetter);
  }

  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      var origQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = function (desc) {
        if (desc && desc.name === 'window-management') {
          return Promise.resolve({ name: 'window-management', state: 'granted', onchange: null });
        }
        return origQuery(desc);
      };
    }
  } catch (e) {}

  function prefetchDisplays() {
    request('getDisplays', {}).then(function (payload) {
      if (payload && Array.isArray(payload.screens)) applyDisplays(payload);
    });
  }
  if (window.ipc) setTimeout(prefetchDisplays, 0);
  window.addEventListener('DOMContentLoaded', prefetchDisplays);
  window.addEventListener('load', prefetchDisplays);

  // ─── App-like right-click: keep the native menu on inputs only ────────────
  document.addEventListener('contextmenu', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    var sel = '';
    try { sel = String(window.getSelection ? window.getSelection() : ''); } catch (err) {}
    if (sel) return;
    e.preventDefault();
  }, false);
})();
