// Tests desktop/src/bridge.js in Chromium with a stub window.ipc that behaves
// like the Rust shell. Run: node scripts/test_desktop_bridge.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bridgeJs = fs.readFileSync(path.join(ROOT, 'desktop', 'src', 'bridge.js'), 'utf8');

const html = `<!DOCTYPE html><html><head><title>bridge test</title></head><body>
  <button id="btn">btn</button>
  <input id="inp">
  <a id="ext" href="https://example.com/page" target="_blank">ext</a>
  <a id="dl" href="#" download="song-1.png">dl</a>
  <div id="target" style="width:100px;height:100px"></div>
</body></html>`;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const browser = await chromium.launch();
const page = await browser.newPage();
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(String(e.message || e)));

// Stub IPC + toast, then the bridge, both installed before page scripts.
const stubJs = `
  window.__ipcLog = [];
  window.__toasts = [];
  window.showToast = function (text) { window.__toasts.push(String(text)); };
  window.ipc = {
    postMessage: function (raw) {
      var msg = JSON.parse(raw);
      window.__ipcLog.push(msg);
      var reply = function (payload) { setTimeout(function () { window.__labuNative.resolve(msg.id, payload); }, 0); };
      if (msg.cmd === 'getDisplays') {
        reply({
          current: 0,
          screens: [
            { index: 0, label: 'Laptop', primary: true, left: 0, top: 0, width: 1280, height: 800, availLeft: 0, availTop: 0, availWidth: 1280, availHeight: 800, scaleFactor: 1 },
            { index: 1, label: 'Projector', primary: false, left: 1280, top: 0, width: 1920, height: 1080, availLeft: 1280, availTop: 0, availWidth: 1920, availHeight: 1080, scaleFactor: 1 },
          ],
        });
      } else if (msg.cmd === 'saveFile') {
        if (msg.name === 'cancel.bin') reply({ ok: false, cancelled: true });
        else if (msg.name === 'fail.bin') reply({ ok: false, error: 'disk full' });
        else reply({ ok: true, path: '/tmp/' + msg.name });
      }
    },
  };
`;
await page.addInitScript({ content: stubJs + '\n' + bridgeJs });
await page.goto(base + '/test.html');
await page.waitForTimeout(150);

const results = {};
results.flags = await page.evaluate(() => ({
  desktop: window.LABU_DESKTOP === true,
  cloudOff: window.LABU_CLOUD_API === '',
  bridge: typeof window.LabuDesktop === 'object' && typeof window.KhristianDownload === 'object',
  ipc: typeof window.__labuNative === 'object',
}));

// Displays / screen details / permissions.
results.screens = await page.evaluate(async () => {
  const sd = await window.getScreenDetails();
  const perm = await navigator.permissions.query({ name: 'window-management' });
  return {
    count: sd.screens.length,
    current: sd.currentScreen && sd.currentScreen.label,
    isExtended: window.screen.isExtended,
    perm: perm.state,
    second: sd.screens[1] && { left: sd.screens[1].left, width: sd.screens[1].width, idx: sd.screens[1].__index },
  };
});

// window.open proxy, named reuse, load/closed, external open.
results.open = await page.evaluate(async () => {
  window.__ipcLog.length = 0;
  const w = window.open('presenter.html', 'labu_presenter', 'popup=yes,width=1180,height=820,left=60,top=40');
  const openedMsg = window.__ipcLog.find(m => m.cmd === 'popupOpen');
  let loaded = 0;
  w.addEventListener('load', () => { loaded++; });
  window.__labuNative.popup(w.__id, 'load');
  const again = window.open('presenter.html', 'labu_presenter', 'popup=yes');
  w.focus(); w.moveTo(10, 20); w.resizeTo(800, 600);
  w.close();
  window.__labuNative.popup(w.__id, 'closed');
  const ext = window.open('https://wa.me/?text=hi', '_blank');
  const cmds = window.__ipcLog.map(m => m.cmd);
  return {
    proxy: !!w && w.closed === true,
    openedMsg: openedMsg && { url: openedMsg.url, x: openedMsg.x, y: openedMsg.y, w: openedMsg.w, h: openedMsg.h, name: openedMsg.name },
    sameProxy: again === w,
    loaded,
    cmds,
    extReturnNull: ext === null,
    extUrl: (window.__ipcLog.find(m => m.cmd === 'openExternal') || {}).url,
  };
});

// Anchor clicks: download and external link.
results.clicks = await page.evaluate(async () => {
  window.__ipcLog.length = 0;
  window.__toasts.length = 0;
  window.__labuLastSave = null;
  const blob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  const a = document.getElementById('dl');
  a.href = url;
  a.click();
  for (let i = 0; i < 50 && !window.__labuLastSave; i++) await new Promise(r => setTimeout(r, 20));
  URL.revokeObjectURL(url);
  const save = window.__ipcLog.find(m => m.cmd === 'saveFile');
  document.getElementById('ext').click();
  const extOpen = window.__ipcLog.filter(m => m.cmd === 'openExternal').map(m => m.url);
  return {
    saveName: save && save.name,
    saveMime: save && save.mime,
    saveB64: save && save.data,
    lastSave: window.__labuLastSave,
    toasts: window.__toasts.slice(),
    extOpen,
  };
});

// KhristianDownload.save and cancel/fail results.
results.downloadBridge = await page.evaluate(async () => {
  window.__ipcLog.length = 0;
  window.__toasts.length = 0;
  window.KhristianDownload.save('sheet.avif', 'aGVsbG8=', 'image/avif');
  await new Promise(r => setTimeout(r, 30));
  const saved = window.__labuLastSave;
  window.__labuLastSave = null;
  const cancelled = await window.LabuDesktop.saveFile('cancel.bin', 'aGVsbG8=', 'application/octet-stream');
  window.__labuLastSave = null;
  const failed = await window.LabuDesktop.saveFile('fail.bin', 'aGVsbG8=', 'application/octet-stream');
  window.KhristianDownload.save('cancel.bin', 'aGVsbG8=', 'application/octet-stream');
  await new Promise(r => setTimeout(r, 30));
  const saveMsgs = window.__ipcLog.filter(m => m.cmd === 'saveFile').map(m => [m.name, m.data]);
  return { saved, cancelled, failed, saveMsgs, toasts: window.__toasts.slice(), lastAfterCancel: window.__labuLastSave };
});

// Fullscreen shim.
results.fullscreen = await page.evaluate(async () => {
  window.__ipcLog.length = 0;
  let events = 0;
  document.addEventListener('fullscreenchange', () => { events++; });
  const sd = await window.getScreenDetails();
  const el = document.getElementById('target');
  let pageSawEscape = false;
  document.addEventListener('keydown', e => { pageSawEscape = true; });
  await el.requestFullscreen({ navigationUI: 'hide', screen: sd.screens[1] });
  const afterEnter = {
    el: document.fullscreenElement === el,
    msg: window.__ipcLog.find(m => m.cmd === 'setFullscreen'),
  };
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true, bubbles: true }));
  const afterEscape = { el: document.fullscreenElement, events, pageSawEscape };
  await document.getElementById('target').requestFullscreen();
  const second = window.__ipcLog.filter(m => m.cmd === 'setFullscreen').map(m => [m.on, m.display]);
  await document.exitFullscreen();
  const third = window.__ipcLog.filter(m => m.cmd === 'setFullscreen').map(m => [m.on, m.display]);
  return { afterEnter, afterEscape, second, third, events };
});

// window.close -> closeSelf.
results.closeSelf = await page.evaluate(() => {
  window.__ipcLog.length = 0;
  window.close();
  return window.__ipcLog.some(m => m.cmd === 'closeSelf');
});

// Context menu: blocked on normal content, kept on inputs.
results.context = await page.evaluate(() => {
  function fire(el) {
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
    return ev.defaultPrevented;
  }
  return { bodyBlocked: fire(document.body), inputKept: !fire(document.getElementById('inp')) };
});

// Displays push updates isExtended.
results.displaysUpdate = await page.evaluate(async () => {
  const sd = await window.getScreenDetails();
  let changes = 0;
  sd.addEventListener('screenschange', () => { changes++; });
  window.__labuNative.displays({ current: 0, screens: [{ index: 0, label: 'Only', primary: true, left: 0, top: 0, width: 1280, height: 800, availLeft: 0, availTop: 0, availWidth: 1280, availHeight: 800, scaleFactor: 1 }] });
  const one = { extended: window.screen.isExtended, count: sd.screens.length, changes };
  window.__labuNative.displays({ current: 1, screens: [
    { index: 0, label: 'Only', primary: true, left: 0, top: 0, width: 1280, height: 800, availLeft: 0, availTop: 0, availWidth: 1280, availHeight: 800, scaleFactor: 1 },
    { index: 1, label: 'Ext', primary: false, left: 1280, top: 0, width: 1920, height: 1080, availLeft: 1280, availTop: 0, availWidth: 1920, availHeight: 1080, scaleFactor: 1 },
  ] });
  const two = { extended: window.screen.isExtended, count: sd.screens.length, current: sd.currentScreen && sd.currentScreen.label, changes };
  return { one, two };
});

console.log(JSON.stringify(results, null, 2));
console.log('pageErrors', JSON.stringify(pageErrors));
await browser.close();
server.close();

const fails = [];
const eq = (name, a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) fails.push(`${name}: got ${JSON.stringify(a)} want ${JSON.stringify(b)}`); };
eq('flags', results.flags, { desktop: true, cloudOff: true, bridge: true, ipc: true });
eq('screens', results.screens, { count: 2, current: 'Laptop', isExtended: true, perm: 'granted', second: { left: 1280, width: 1920, idx: 1 } });
eq('open.basic', [results.open.proxy, results.open.sameProxy, results.open.loaded, results.open.extReturnNull], [true, true, 1, true]);
eq('open.msg', results.open.openedMsg, { url: '/presenter.html', x: 60, y: 40, w: 1180, h: 820, name: 'labu_presenter' });
eq('open.cmds', results.open.cmds, ['popupOpen', 'popupFocus', 'popupFocus', 'popupMove', 'popupResize', 'popupClose', 'openExternal']);
eq('open.ext', results.open.extUrl, 'https://wa.me/?text=hi');
eq('clicks.save', [results.clicks.saveName, results.clicks.saveMime, results.clicks.saveB64, results.clicks.lastSave], ['song-1.png', 'image/png', 'AQIDBA==', { ok: true, path: '/tmp/song-1.png' }]);
eq('clicks.toasts', results.clicks.toasts, ['Saved']);
eq('clicks.ext', results.clicks.extOpen, ['https://example.com/page']);
eq('dl.saveMsgs', results.downloadBridge.saveMsgs, [['sheet.avif', 'aGVsbG8='], ['cancel.bin', 'aGVsbG8='], ['fail.bin', 'aGVsbG8='], ['cancel.bin', 'aGVsbG8=']]);
eq('dl.results', [results.downloadBridge.saved, results.downloadBridge.cancelled, results.downloadBridge.failed], [{ ok: true, path: '/tmp/sheet.avif' }, { ok: false, cancelled: true }, { ok: false, error: 'disk full' }]);
eq('dl.toasts', results.downloadBridge.toasts, ['Saved']);
eq('dl.cancelLast', results.downloadBridge.lastAfterCancel, { ok: false, cancelled: true });
eq('fs.enter', results.fullscreen.afterEnter, { el: true, msg: { cmd: 'setFullscreen', id: results.fullscreen.afterEnter.msg && results.fullscreen.afterEnter.msg.id, on: true, display: 1 } });
eq('fs.escape', [results.fullscreen.afterEscape.el, results.fullscreen.afterEscape.events, results.fullscreen.afterEscape.pageSawEscape], [null, 2, false]);
eq('fs.sequence', results.fullscreen.third, [[true, 1], [false, null], [true, null], [false, null]]);
eq('fs.events', results.fullscreen.events, 4);
eq('closeSelf', results.closeSelf, true);
eq('context', results.context, { bodyBlocked: true, inputKept: true });
eq('displayUpdate', results.displaysUpdate, { one: { extended: false, count: 1, changes: 1 }, two: { extended: true, count: 2, current: 'Ext', changes: 2 } });
eq('pageErrors', pageErrors, []);

if (fails.length) {
  console.log('BRIDGE TEST FAILED');
  for (const f of fails) console.log(' -', f);
  process.exit(1);
}
console.log('BRIDGE TEST PASSED');
