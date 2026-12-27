// Update checker: version.json, R2 latest.json and the GitHub Release fallback,
// plus the native resumable installer UI. Loaded before app.js; shares globals.
let latestUpdate = null;
let updateState = 'idle';
let updatePercent = -1;
let updateMessage = '';
let updateMinimized = false;
let _lastUpdateCheckAt = 0;

// ─── UPDATE CHECKER (version.json + latest.json → native resumable install) ───
// The highest published version wins; latest.json supplies the verified APK URL.
// Native builds download in-app. The browser fallback remains for old APKs.
function compareVer(a, b) {
  const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0, y = pb[i] || 0;
    if (x > y) return 1; if (x < y) return -1;
  }
  return 0;
}
// ponytail: link the release ASSET, not the HTML release page — the browser then
// downloads the APK and Android prompts to install it in one step.
function apkDownloadUrl() { return (latestUpdate && latestUpdate.url) || 'https://github.com/' + REPO + '/releases/latest/download/khristian-labu.apk'; }
function isNativeApp() { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); }
function isNativeUpdater() { return isNativeApp() && !!window.KhristianUpdate && typeof window.KhristianUpdate.start === 'function'; }
// ponytail: the installed package is authoritative. A stale bundled APP_VERSION once
// made 1.5.75 offer itself forever, so the checker asks Android for the real version.
async function runningVersion() {
  try {
    const App = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
    if (App && typeof App.getInfo === 'function') {
      const info = await App.getInfo();
      const v = String((info && info.version) || '').replace(/^v/, '');
      if (/^\d+\.\d+/.test(v)) return v;
    }
  } catch (e) { /* fall through to the bundled constant */ }
  return APP_VERSION;
}
async function fetchGithubReleaseMeta() {
  try {
    const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest',
      { headers: { 'Accept': 'application/vnd.github+json' } });
    if (!res.ok) return null;
    const d = await res.json();
    const version = String(d.tag_name || '').replace(/^v/, '');
    const asset = (d.assets || []).find(a => a && a.name === 'khristian-labu.apk' && typeof a.browser_download_url === 'string');
    if (!version || !asset) return null;
    const digest = /^sha256:([0-9a-f]{64})$/i.exec(String(asset.digest || ''));
    const url = String(asset.browser_download_url || '');
    if (!digest || !/^https:\/\//.test(url)) return null;
    return { version, url, sha256: digest[1].toLowerCase(), size: Number(asset.size) || 0 };
  } catch (e) { return null; }
}
async function fetchLatestJsonMeta() {
  try {
    const res = await fetch(LATEST_JSON + '?t=' + Date.now(), { cache: 'no-store' });
    if (res.ok) {
      const j = await res.json();
      const version = String(j.version || '').replace(/^v/, '');
      const url = String(j.url || '');
      const sha256 = String(j.sha256 || '').toLowerCase();
      if (version && /^https:\/\//.test(url) && /^[0-9a-f]{64}$/.test(sha256)) {
        return { version, url, sha256, size: Number(j.size) || 0 };
      }
    }
  } catch (e) { /* fall back to the GitHub Release asset */ }
  return await fetchGithubReleaseMeta();
}
async function fetchLatestMeta(version) {
  const meta = await fetchLatestJsonMeta();
  if (!meta) return null;
  return !version || meta.version === version ? meta : null;
}
function githubApkUrl() { return 'https://github.com/' + REPO + '/releases/latest/download/khristian-labu.apk'; }
function openApkDownload() {
  const url = apkDownloadUrl();
  const launcher = isNativeApp() && window.Capacitor.Plugins && window.Capacitor.Plugins.AppLauncher;
  if (launcher) { launcher.openUrl({ url }).catch(() => window.open(url, '_system')); return; }
  window.open(url, isNativeApp() ? '_system' : '_blank');
}
function openGithubApkDownload() {
  const url = githubApkUrl();
  const launcher = isNativeApp() && window.Capacitor.Plugins && window.Capacitor.Plugins.AppLauncher;
  if (launcher) { launcher.openUrl({ url }).catch(() => window.open(url, '_system')); return; }
  window.open(url, isNativeApp() ? '_system' : '_blank');
}
function githubRepoUrl() { return 'https://github.com/' + REPO; }
// ponytail: install + source links live on the website home page only — inside the
// APK the app has no reason to download itself, and the repo link is for visitors.
function initHomeActions() {
  const wrap = document.getElementById('homeActions');
  if (!wrap) return;
  if (isNativeApp()) {
    wrap.remove();
    document.documentElement.classList.add('app-native');
    document.body.classList.add('app-native');
    return;
  }
  // Windows desktop build: no website download/repo buttons. Cloud sync and the
  // update checker are off there, so hide the rows that open them.
  if (window.LABU_DESKTOP) {
    wrap.remove();
    const checkRow = document.getElementById('checkUpdateRow'); if (checkRow) checkRow.remove();
    const accountRow = document.querySelector('[data-action="openAdminAccountFromSettings"]'); if (accountRow) accountRow.remove();
    return;
  }
  const apk = document.getElementById('homeApkBtn'); if (apk) apk.href = apkDownloadUrl();
  const repo = document.getElementById('homeRepoBtn'); if (repo) repo.href = githubRepoUrl();
  wrap.hidden = false; // markup ships hidden; the website is the only place that shows it
}
function setUpdateStatus(text) {
  const el = document.getElementById('updateStatus');
  if (!el) return;
  el.textContent = text || '';
  el.hidden = !text;
}
function updateFabVisual() {
  const fab = document.getElementById('updateFab');
  const label = document.getElementById('updateFabText');
  if (!fab || !label) return;
  const version = document.getElementById('updVer').textContent || '';
  let text = 'Update';
  if (updateState === 'preparing') text = 'Preparing…';
  else if (updateState === 'downloading') text = updatePercent >= 0 ? 'Downloading ' + updatePercent + '%' : 'Downloading…';
  else if (updateState === 'permission') text = 'Allow installs';
  else if (updateState === 'installing' || updateState === 'ready') text = 'Installing…';
  else if (updateState === 'error') text = 'Retry update';
  else if (version) text = 'Update ' + version;
  label.textContent = text;
  fab.classList.toggle('error', updateState === 'error');
  fab.setAttribute('aria-label', 'Show update: ' + text);
}
function openUpdatePopup() {
  const overlay = document.getElementById('updateOverlay');
  if (overlay) overlay.hidden = false;
  const fab = document.getElementById('updateFab');
  if (fab) fab.hidden = true;
  updateMinimized = false;
}
function minimizeUpdate() {
  if (updateState === 'idle') return;
  const overlay = document.getElementById('updateOverlay');
  if (overlay) overlay.hidden = true;
  updateMinimized = true;
  const fab = document.getElementById('updateFab');
  if (fab) fab.hidden = false;
  updateFabVisual();
}
function restoreUpdate() {
  const fab = document.getElementById('updateFab');
  if (fab) fab.hidden = true;
  const overlay = document.getElementById('updateOverlay');
  if (overlay) overlay.hidden = false;
  updateMinimized = false;
}
function setUpdButton(label, handler) {
  const btn = document.getElementById('updBtn');
  if (!btn) return;
  btn.textContent = label;
  btn.hidden = false;
  btn.href = apkDownloadUrl();
  btn.onclick = handler ? (e) => { e.preventDefault(); handler(); } : null;
}
function renderUpdateState() {
  const overlay = document.getElementById('updateOverlay');
  const progress = document.getElementById('updProgress');
  const fill = document.getElementById('updProgressFill');
  const note = document.getElementById('updProgressNote');
  const hint = document.getElementById('updHint');
  const btn = document.getElementById('updBtn');
  const fallbackBtn = document.getElementById('updFallback');
  if (!overlay || !progress || !fill || !note || !hint || !btn) return;
  if (fallbackBtn) fallbackBtn.hidden = true;
  overlay.hidden = updateMinimized;
  const fab = document.getElementById('updateFab');
  if (fab) fab.hidden = !updateMinimized;
  if (updateState === 'available') {
    progress.hidden = true;
    fill.style.width = '0%';
    note.textContent = '';
    btn.hidden = false;
    btn.textContent = 'Update now';
    hint.textContent = 'Tap outside to minimize this prompt.';
  } else if (updateState === 'preparing' || updateState === 'downloading') {
    progress.hidden = false;
    const base = updateMessage || (updateState === 'preparing' ? 'Preparing update…' : 'Downloading update…');
    fill.style.width = updatePercent >= 0 ? Math.max(1, Math.min(99, updatePercent)) + '%' : '8%';
    note.textContent = updatePercent >= 0 && !/%/.test(base) ? base + ' ' + updatePercent + '%' : base;
    btn.hidden = true;
    hint.textContent = 'Tap outside to keep downloading in the background.';
  } else if (updateState === 'permission') {
    progress.hidden = true;
    note.textContent = '';
    btn.hidden = false;
    setUpdButton('Open settings', () => window.KhristianUpdate.openInstallSettings());
    hint.textContent = 'Allow installs from Khristian Labu, then return here.';
  } else if (updateState === 'installing' || updateState === 'ready') {
    progress.hidden = false;
    fill.style.width = '100%';
    note.textContent = updateMessage || 'Opening the Android installer…';
    btn.hidden = true;
    hint.textContent = 'Android will ask you to confirm the install.';
  } else if (updateState === 'installed') {
    progress.hidden = false;
    fill.style.width = '100%';
    note.textContent = updateMessage || 'Update installed.';
    btn.hidden = true;
    hint.textContent = '';
  } else if (updateState === 'error') {
    progress.hidden = false;
    fill.style.width = '0%';
    note.textContent = updateMessage || 'Update failed.';
    btn.hidden = false;
    setUpdButton('Retry', () => startInAppUpdate({ version: (latestUpdate && latestUpdate.version) || document.getElementById('updVer').textContent, meta: latestUpdate }));
    hint.textContent = 'Your partial download is kept, so Retry can resume it.';
    if (fallbackBtn) fallbackBtn.hidden = false;
  }
  updateFabVisual();
}
function setUpdateProgress(state, percent, message) {
  updateState = state || 'idle';
  updatePercent = Number.isFinite(percent) ? percent : -1;
  updateMessage = message || '';
  renderUpdateState();
}
async function startInAppUpdate(info, opts) {
  if (!isNativeUpdater()) { openApkDownload(); return; }
  info = info || {};
  const version = String(info.version || document.getElementById('updVer').textContent || '');
  updateState = 'preparing';
  updatePercent = -1;
  updateMessage = '';
  // Startup downloads run in the pill: the app is usable while it downloads.
  if (opts && opts.minimized) updateMinimized = true; else openUpdatePopup();
  renderUpdateState();
  const meta = (info.meta && info.meta.version === version ? info.meta : null)
    || (latestUpdate && latestUpdate.version === version ? latestUpdate : null)
    || await fetchLatestMeta(version);
  if (!meta) {
    setUpdateProgress('error', -1, 'Update details are unavailable. Try again.');
    return;
  }
  latestUpdate = meta;
  try {
    window.KhristianUpdate.start(meta.url, meta.sha256, String(meta.size || ''), meta.version);
  } catch (e) {
    setUpdateProgress('error', -1, 'Could not start the update. Try again.');
  }
}
window.__labuUpdateProgress = function(state, percent, message) {
  setUpdateProgress(String(state || ''), Number(percent), String(message || ''));
};
function showUpdateBanner(latest, meta, opts) {
  latestUpdate = meta && meta.version === latest ? meta : null;
  updateState = 'available';
  updatePercent = -1;
  updateMessage = '';
  updateMinimized = !!(opts && opts.minimized);
  setUpdateStatus('');
  document.getElementById('updVer').textContent = latest;
  document.getElementById('updProgress').hidden = true;
  document.getElementById('updProgressFill').style.width = '0%';
  document.getElementById('updProgressNote').textContent = '';
  setUpdButton('Update now', () => startInAppUpdate({ version: latest, meta: latestUpdate }));
  if (!updateMinimized) openUpdatePopup();
  renderUpdateState();
  const lv = document.getElementById('latestVersion');
  if (lv) { document.getElementById('latestVersionVal').textContent = latest; lv.classList.remove('is-hidden'); }
}
// ponytail: version.json can lag the R2 metadata right after a publish, so use the
// highest version from both sources. latest.json also carries URL/size/SHA-256.
async function fetchUpdateInfo() {
  let best = null;
  const consider = (version, meta) => {
    version = String(version || '').replace(/^v/, '');
    if (!version) return;
    if (!best || compareVer(version, best.version) > 0) {
      best = { version, meta: meta && meta.version === version ? meta : null };
    }
  };
  const latest = await fetchLatestJsonMeta();
  if (latest) consider(latest.version, latest);
  // Native builds can only install the APK described by latest.json. The site
  // version can be newer before its APK is published, so do not offer a
  // native update that has no APK metadata yet.
  if (isNativeUpdater() && latest) return { version: latest.version, meta: latest };
  const hosts = [
    'https://raw.githubusercontent.com/' + REPO + '/main/version.json',
    'https://labu.lengkhawm.online/version.json',
  ];
  for (const u of hosts) {
    try {
      const res = await fetch(u, { headers: { 'Accept': 'application/json' }, cache: 'no-store' });
      if (!res.ok) continue;
      const j = await res.json();
      consider(j.version, null);
    } catch (e) { /* try next host */ }
  }
  if (!best) {
    try {
      const res = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest',
        { headers: { 'Accept': 'application/vnd.github+json' } });
      if (res.ok) {
        const d = await res.json();
        consider(d.tag_name, null);
      }
    } catch (e) { /* no release fallback */ }
  }
  return best;
}
function setCheckUpdateBusy(busy) {
  const row = document.getElementById('checkUpdateRow');
  if (!row) return;
  const label = row.querySelector('.sr-label');
  const chev = row.querySelector('.sr-chev');
  if (!label) return;
  if (!row.dataset.idleLabel) row.dataset.idleLabel = label.textContent;
  row.disabled = busy;
  row.classList.toggle('is-checking', busy);
  if (busy) row.setAttribute('aria-busy', 'true'); else row.removeAttribute('aria-busy');
  label.textContent = busy ? 'Checking…' : row.dataset.idleLabel;
  if (chev) chev.classList.toggle('is-hidden', busy);
  let spinner = row.querySelector('.row-spinner');
  if (busy && !spinner) {
    spinner = document.createElement('span');
    spinner.className = 'btn-spinner row-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    row.append(spinner);
  } else if (!busy && spinner) {
    spinner.remove();
  }
}
async function manualCheckUpdate() {
  if (!isNativeUpdater()) return;
  setCheckUpdateBusy(true);
  setUpdateStatus('Checking for updates…');
  try {
    const info = await fetchUpdateInfo();
    if (!info) { setUpdateStatus('Could not check for updates. Try again.'); return; }
    const current = await runningVersion();
    if (compareVer(info.version, current) > 0) {
      if (!info.meta) { setUpdateStatus('Update details are unavailable. Try again.'); return; }
      showUpdateBanner(info.version, info.meta);
      startInAppUpdate(info);
    } else {
      setUpdateStatus('You are on the latest version (' + current + ').');
    }
  } finally {
    setCheckUpdateBusy(false);
  }
}
// ponytail: native-only startup check. The website always serves the newest build.
async function checkForUpdate() {
  if (!isNativeUpdater() || updateState !== 'idle') return;
  if (Date.now() - _lastUpdateCheckAt < 30000) return;
  _lastUpdateCheckAt = Date.now();
  const info = await fetchUpdateInfo();
  if (!info || !info.meta) return;
  // Compare against Android's view of the installed package, never the bundled string.
  if (compareVer(info.version, await runningVersion()) <= 0) return;
  // Download straight away, but minimized: a pill at the bottom shows the
  // percentage while the songbook stays usable. The pill opens the dialog.
  showUpdateBanner(info.version, info.meta, { minimized: true });
  startInAppUpdate(info, { minimized: true });
}
