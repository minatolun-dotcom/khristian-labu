// Sync snapshot validation, Slide Studio data merge and Google account sync
// for the website and the Android app. Loaded before app.js; shares globals.
// ─── SYNC SNAPSHOT VALIDATION (used by account sync only) ───
const UNSAFE_BACKUP_IDS = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
function isSafeBackupId(v) {
  return typeof v === 'string' && /^[A-Za-z0-9&_.-]{1,160}$/.test(v) && !UNSAFE_BACKUP_IDS.has(v);
}
function isChordSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return false;
  if (typeof spec.ch !== 'string' || !spec.ch.trim() || spec.ch.length > 24) return false;
  if (spec.at == null) return Number.isInteger(spec.pos) && spec.pos >= 0 && spec.pos <= 100000;
  return typeof spec.at === 'number' && Number.isFinite(spec.at);
}
function isChordLine(line) {
  return Array.isArray(line) && line.length <= 200 && line.every(isChordSpec);
}
function isSafeChart(c) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  if (!Array.isArray(c.lines) || c.lines.length > 200 || !c.lines.every(isChordLine)) return false;
  if (c.verseLines != null && (!Array.isArray(c.verseLines) || c.verseLines.length > 200
    || !c.verseLines.every(verse => Array.isArray(verse) && verse.length <= 200 && verse.every(isChordLine)))) return false;
  if (c.chords != null && (!Array.isArray(c.chords) || c.chords.length > 500
    || !c.chords.every(name => name == null || (typeof name === 'string' && name.length <= 24)))) return false;
  if (c.key != null && (typeof c.key !== 'string' || c.key.length > 32)) return false;
  if (c.verses != null && (typeof c.verses !== 'number' || !Number.isFinite(c.verses) || c.verses < 0 || c.verses > 200)) return false;
  return true;
}
function isSafeStructName(v) {
  return typeof v === 'string' && !!v.trim() && v.length <= 200;
}
function isOptionalStructText(v, max) {
  return v == null || (typeof v === 'string' && v.length <= max);
}
function isSafeEdit(e) {
  if (!e || typeof e !== 'object' || !isSafeBackupId(e.id)) return false;
  const structural = ['addGroup', 'addBook', 'renameGroup', 'renameBook', 'deleteBook', 'deleteGroup'];
  if (e.cat === null) {
    if (!structural.includes(e.op)) return false;
  } else if (!isSafeBackupId(e.cat) || (e.op !== 'update' && e.op !== 'delete')) return false;
  if (e.from != null && !isSafeBackupId(e.from)) return false;
  if (!e.song || typeof e.song !== 'object' || Array.isArray(e.song)) return false;
  if (e.cat === null) {
    const nameRequired = e.op === 'addGroup' || e.op === 'addBook' || e.op === 'renameGroup' || e.op === 'renameBook';
    if (nameRequired ? !isSafeStructName(e.song.name) : (e.song.name != null && !isSafeStructName(e.song.name))) return false;
    if (!isOptionalStructText(e.song.desc, 2000) || !isOptionalStructText(e.song.icon, 100)) return false;
  }
  if (e.cat !== null) {
    if (!isSafeBackupId(e.song.id) || e.song.id !== e.id) return false;
    if (e.op === 'update') {
      if (typeof e.song.title !== 'string' || !e.song.title.trim()) return false;
      // Older published overlays may omit verses; the reader already tolerates
      // a missing verse list. Only validate it when present.
      if (e.song.verses != null && (!Array.isArray(e.song.verses)
        || !e.song.verses.every(v => v && typeof v === 'object' && Array.isArray(v.lines)
          && v.lines.every(line => typeof line === 'string')))) return false;
    }
  }
  if (e.op === 'addGroup') {
    return isSafeBackupId(e.song.id) && Array.isArray(e.song.books) && e.song.books.every(isSafeBackupId)
      && (e.song.bookDefs == null || (Array.isArray(e.song.bookDefs) && e.song.bookDefs.every(b => b && isSafeBackupId(b.code)
        && isSafeStructName(b.name) && isOptionalStructText(b.desc, 2000) && isOptionalStructText(b.icon, 100))));
  }
  if (e.op === 'addBook') return isSafeBackupId(e.song.code) && isSafeBackupId(e.song.group);
  return true;
}
const STUDIO_STORE_KEY = 'labu-studio-v2';
const STUDIO_SLIDE_TYPES = new Set(['v', 'c', 'b', 'pc', 'p']);
function isStudioText(v, max) { return typeof v === 'string' && v.length <= max; }
function isValidStudioSlide(s) {
  if (!s || typeof s !== 'object' || Array.isArray(s)) return false;
  if (!isSafeBackupId(s.uid)) return false;
  if (s.kind === 'title') {
    return s.type === 'title' && isStudioText(s.title, 500) && isStudioText(s.subtitle, 500)
      && Array.isArray(s.lines) && s.lines.length === 0;
  }
  if (s.kind !== 'stanza' || !STUDIO_SLIDE_TYPES.has(s.type)) return false;
  if (!isStudioText(s.label, 200)) return false;
  if (typeof s.verse !== 'number' || !Number.isInteger(s.verse) || s.verse < 0 || s.verse > 99) return false;
  return Array.isArray(s.lines) && s.lines.length <= 400 && s.lines.every(x => isStudioText(x, 2000));
}
function isValidStudioData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  if (data.activeId != null && data.activeId !== '' && !isSafeBackupId(data.activeId)) return false;
  if (!Array.isArray(data.events) || data.events.length > 100) return false;
  return data.events.every(ev => {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
    if (!isSafeBackupId(ev.id) || !isStudioText(ev.name, 120)) return false;
    if (!Array.isArray(ev.songs) || ev.songs.length > 300) return false;
    return ev.songs.every(song => {
      if (!song || typeof song !== 'object' || Array.isArray(song)) return false;
      if (!isSafeBackupId(song.uid) || !isStudioText(song.songId, 200) || !isStudioText(song.title, 500)
        || !isStudioText(song.bookLabel, 200)) return false;
      if (!Array.isArray(song.slides) || song.slides.length > 400) return false;
      return song.slides.every(isValidStudioSlide);
    });
  });
}
function readStudioLocalData() {
  if (window.LabuStudio && typeof window.LabuStudio.exportData === 'function') {
    try {
      const d = window.LabuStudio.exportData();
      if (isValidStudioData(d)) return d;
    } catch (e) {}
  }
  try {
    const raw = JSON.parse(localStorage.getItem(STUDIO_STORE_KEY) || 'null');
    if (isValidStudioData(raw)) return raw;
  } catch (e) {}
  return null;
}
function mergeStudioData(local, remote) {
  const loc = isValidStudioData(local) ? local : null;
  const rem = isValidStudioData(remote) ? remote : null;
  if (!loc && !rem) return null;
  if (!loc) return rem;
  if (!rem) return loc;
  const byId = new Map();
  rem.events.forEach(ev => { if (ev && ev.id) byId.set(ev.id, ev); });
  loc.events.forEach(ev => { if (ev && ev.id) byId.set(ev.id, ev); });
  const events = [...byId.values()];
  const activeId = (loc.activeId && byId.has(loc.activeId)) ? loc.activeId
    : ((rem.activeId && byId.has(rem.activeId)) ? rem.activeId : (events[0] ? events[0].id : ''));
  return { activeId, events };
}
function applyStudioData(data) {
  if (!isValidStudioData(data)) return;
  try {
    storeSet(STUDIO_STORE_KEY, JSON.stringify(data));
    if (window.LabuStudio && typeof window.LabuStudio.reloadFromStorage === 'function') window.LabuStudio.reloadFromStorage();
  } catch (e) {}
}
function isValidBackup(data) {
  if (!data || data.app !== 'khristian-labu' || !Array.isArray(data.favorites) || !data.favorites.every(x => typeof x === 'string')) return false;
  for (const key of ['recents', 'searchHistory', 'disabledGroups']) {
    if (data[key] != null && (!Array.isArray(data[key]) || !data[key].every(x => typeof x === 'string'))) return false;
  }
  if (data.playlists != null && (!Array.isArray(data.playlists) || !data.playlists.every(p => p && isSafeBackupId(p.id) && typeof p.name === 'string' && Array.isArray(p.songs) && p.songs.every(x => typeof x === 'string')))) return false;
  if (data.edits != null && (!Array.isArray(data.edits) || !data.edits.every(isSafeEdit))) return false;
  if (data.chordCharts != null && (typeof data.chordCharts !== 'object' || Array.isArray(data.chordCharts) || !Object.entries(data.chordCharts).every(([id, c]) => isSafeBackupId(id) && isSafeChart(c)))) return false;
  if (data.openHistory != null && (!Array.isArray(data.openHistory) || !data.openHistory.every(x => x && typeof x === 'object' && !Array.isArray(x) && typeof x.id === 'string' && x.id.length <= 200 && (x.t == null || typeof x.t === 'number')))) return false;
  if (data.accent != null && (typeof data.accent !== 'string' || !/^[a-z]{1,40}$/.test(data.accent))) return false;
  if (data.readerFont != null && typeof data.readerFont !== 'number') return false;
  if (data.readerLH != null && typeof data.readerLH !== 'number') return false;
  if (data.studio != null && !isValidStudioData(data.studio)) return false;
  return true;
}
async function buildBackupPayload() {
  let edits = [];
  try { edits = await idbGetAll('edits'); } catch (e) {}
  const chordCharts = {};
  USER_CHORD_IDS.forEach(id => { if (CHORD_CHARTS[id]) chordCharts[id] = CHORD_CHARTS[id]; });
  return {
    app: 'khristian-labu',
    version: APP_VERSION,
    exportedAt: new Date().toISOString(),
    favorites, recents, openHistory, playlists, searchHistory, disabledGroups,
    theme: localStorage.getItem('labu-theme') || 'system',
    readerFont, readerLH, readerFamily,
    accent: localStorage.getItem('labu-accent') || '',
    edits, chordCharts,
    studio: readStudioLocalData(),
  };
}

// ─── WEBSITE ACCOUNT + CROSS-DEVICE SYNC ───
// Normal users sign in with Google (Better Auth on the Worker). The account card
// is hidden in the Capacitor app and when the cloud API is disabled. One private
// snapshot per user is versioned; local changes push after a short debounce and
// changes from another device pull on login, on focus and on a 60s poll.
const ACCOUNT_KEY_USER = 'labu_account_user';
const ACCOUNT_KEY_VERSION = 'labu_account_version';
const ACCOUNT_KEY_DIRTY = 'labu_account_dirty';
const ACCOUNT_KEY_CHANGED = 'labu_account_changed';
const ACCOUNT_KEY_SIGNED_OUT = 'labu_account_signed_out';
const ACCOUNT_GOOGLE_G = '<svg class="account-google-g" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.13 2.73-2.38 3.58v3h3.86c2.26-2.09 3.54-5.17 3.54-8.82z"/><path fill="currentColor" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="currentColor" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.23 0 10.06 0 12s.47 3.77 1.29 5.38l3.98-3.09z"/><path fill="currentColor" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z"/></svg>';
let accountLoading = true;
let accountSignedIn = false;
let accountUser = null;
let accountGoogleEnabled = false;
let accountError = '';
let accountConfigError = '';
let accountSyncState = 'idle';
let accountLastSyncAt = 0;
let accountGoogleClientId = '';
let _nativeGoogleInitedFor = '';
let accountApplyingRemote = false;
let accountListenersBound = false;
let accountReturnPending = false;
let _accountSyncTimer = null;
let _accountSyncPromise = null;
let _accountRetryMs = 0;

function accountUserCache(u) {
  if (!u || typeof u.id !== 'string' || !u.id || u.id.length > 128) return null;
  return { id: u.id, name: String(u.name || '').slice(0, 200), email: String(u.email || '').slice(0, 320) };
}
function readCachedAccountUser() {
  try { return accountUserCache(JSON.parse(localStorage.getItem(ACCOUNT_KEY_USER) || 'null')); } catch (e) { return null; }
}
function writeCachedAccountUser(u) {
  try {
    if (u) storeSet(ACCOUNT_KEY_USER, JSON.stringify(accountUserCache(u)));
    else storeRemove(ACCOUNT_KEY_USER);
  } catch (e) {}
}
function accountDirtyNow() { try { return localStorage.getItem(ACCOUNT_KEY_DIRTY) === '1'; } catch (e) { return false; } }
function accountChangedAt() { try { return Number(localStorage.getItem(ACCOUNT_KEY_CHANGED)) || 0; } catch (e) { return 0; } }
function accountSetVersion(v) { try { storeSet(ACCOUNT_KEY_VERSION, String(Number(v) || 0)); } catch (e) {} }
function accountClearDirty(ifUnchangedSince) {
  try {
    const current = localStorage.getItem(ACCOUNT_KEY_CHANGED) || '';
    if (ifUnchangedSince !== undefined && current !== ifUnchangedSince) return false;
    storeRemove(ACCOUNT_KEY_DIRTY);
    storeRemove(ACCOUNT_KEY_CHANGED);
    return true;
  } catch (e) { return false; }
}
function accountInitials(u) {
  const name = String((u && u.name) || '').trim();
  const parts = name.split(/\s+/).filter(Boolean);
  let out = parts.slice(0, 2).map(p => p[0]).join('');
  if (!out) out = String((u && u.email) || '?')[0] || '?';
  return out.toUpperCase().slice(0, 2);
}
function accountSyncStatusText() {
  if (accountSyncState === 'syncing') return 'Syncing…';
  if (accountSyncState === 'error') return 'Sync failed';
  if (accountSyncState === 'pending' || accountDirtyNow()) return 'Waiting to sync';
  if (accountSyncState === 'synced') return 'Synced';
  return 'Ready to sync';
}
function accountLastSyncText() {
  if (!accountLastSyncAt) return '';
  return 'Last synced ' + cloudAgo(accountLastSyncAt);
}
function accountSyncDotClass() {
  if (accountSyncState === 'syncing') return ' is-busy';
  if (accountSyncState === 'error') return ' is-error';
  if (accountSyncState === 'pending' || accountDirtyNow()) return ' is-busy';
  if (accountSyncState === 'synced') return ' is-ok';
  return '';
}
function accountSyncErrorText(e) {
  if (e && e.message === 'LOCAL_TOO_LARGE') return 'This device has too much local data to sync.';
  if (e && e.status === 401) return 'Your session expired. Sign in again.';
  if (e && e.cloudUnreachable) return 'Cannot reach the account service. Your changes stay on this device.';
  if (e && e.status === 409) return 'Sync conflicted. Try again.';
  return 'Could not sync right now. Your changes stay on this device.';
}
function accountSignInErrorText(e) {
  if (e && e.code === 'USER_CANCELLED') return '';
  if (e && e.message === 'NATIVE_GOOGLE_NOT_READY') return 'Google sign-in is not ready yet. Try again in a moment.';
  if (e && e.message === 'NATIVE_GOOGLE_UNAVAILABLE') return 'Google sign-in is not available in this app build yet.';
  if (e && e.message === 'NATIVE_GOOGLE_NO_TOKEN') return 'Google sign-in did not return an account. Try again.';
  if (e && /not configured for this installed build/i.test(String(e.message || ''))) return 'Google sign-in is not set up for this app yet.';
  if (e && (e.status === 404 || e.status === 400)) return 'Google sign-in is not set up on this server yet.';
  if (e && e.status === 401) return 'Google sign-in could not be verified. Try again.';
  if (e && e.cloudUnreachable) return 'Cannot reach the account service. Check your connection.';
  return 'Could not start Google sign-in. Try again.';
}
function accountReturnUrl() {
  const url = new URL(location.href);
  url.search = '?account=1';
  url.hash = '';
  return url.toString();
}

const HEADER_SETTINGS_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
const HEADER_RETRY_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 12a9 9 0 0 1 15.5-6.2L21 8"/><polyline points="3 21 3 16 8 16"/><polyline points="21 3 21 8 16 8"/></svg>';

function headerAccountMenuOpen() {
  const menu = document.getElementById('headerAccountMenu');
  return !!(menu && menu.classList.contains('open'));
}
function closeHeaderAccountMenu() {
  const menu = document.getElementById('headerAccountMenu');
  const btn = document.getElementById('headerAccountBtn');
  if (menu) { menu.classList.remove('open'); menu.setAttribute('aria-hidden', 'true'); }
  if (btn) btn.setAttribute('aria-expanded', 'false');
}
function openHeaderAccountMenu() {
  const wrap = document.getElementById('headerAccount');
  const menu = document.getElementById('headerAccountMenu');
  const btn = document.getElementById('headerAccountBtn');
  if (!wrap || !menu || !btn || wrap.classList.contains('is-hidden')) return;
  closeMobileAccountSheet();
  renderHeaderAccount();
  menu.classList.add('open');
  menu.setAttribute('aria-hidden', 'false');
  btn.setAttribute('aria-expanded', 'true');
}
function toggleHeaderAccount() {
  if (headerAccountMenuOpen()) closeHeaderAccountMenu();
  else openHeaderAccountMenu();
}
const HEADER_FAVS_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
const HEADER_HISTORY_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>';
const HEADER_PLAYLIST_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>';
const HEADER_SUN_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
const HEADER_MOON_IC = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
function headerToggleTheme() {
  const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
  setTheme(next, document.getElementById('headerAccountBtn'));
}
function headerShortcutsHTML() {
  const isLight = document.documentElement.getAttribute('data-theme') === 'light';
  return '<div class="header-account-sep"></div>'
    + '<button class="header-account-item" type="button" role="menuitem" data-action="headerOpenFavs">' + HEADER_FAVS_IC + '<span>Favourites</span></button>'
    + '<button class="header-account-item" type="button" role="menuitem" data-action="headerOpenHistory">' + HEADER_HISTORY_IC + '<span>History</span></button>'
    + '<button class="header-account-item" type="button" role="menuitem" data-action="headerOpenPlaylists">' + HEADER_PLAYLIST_IC + '<span>Playlists</span></button>'
    + '<button class="header-account-item" type="button" role="menuitem" data-action="headerOpenSettings">' + HEADER_SETTINGS_IC + '<span>Settings</span></button>'
    + '<button class="header-account-item" type="button" role="menuitem" data-action="headerToggleTheme">' + (isLight ? HEADER_MOON_IC : HEADER_SUN_IC) + '<span>' + (isLight ? 'Switch to dark mode' : 'Switch to light mode') + '</span></button>';
}
let mobileAccountOpen = false;
function closeMobileAccountSheet() {
  if (!mobileAccountOpen) return;
  mobileAccountOpen = false;
  const sheet = document.getElementById('mobileAccountSheet');
  if (sheet) { sheet.classList.remove('open'); sheet.setAttribute('aria-hidden', 'true'); }
  document.body.classList.remove('mobile-account-open');
  document.querySelectorAll('.mobile-account-btn').forEach(b => b.setAttribute('aria-expanded', 'false'));
}
function openMobileAccountSheet() {
  if (!CLOUD_ON) return;
  closeHeaderAccountMenu();
  renderHeaderAccount();
  const sheet = document.getElementById('mobileAccountSheet');
  if (!sheet) return;
  mobileAccountOpen = true;
  sheet.classList.add('open');
  sheet.setAttribute('aria-hidden', 'false');
  document.body.classList.add('mobile-account-open');
  document.querySelectorAll('.mobile-account-btn').forEach(b => b.setAttribute('aria-expanded', 'true'));
}
function toggleMobileAccount() {
  if (mobileAccountOpen) closeMobileAccountSheet();
  else openMobileAccountSheet();
}
async function headerAccountGoogleSignIn() {
  const mobile = mobileAccountOpen;
  closeHeaderAccountMenu();
  closeMobileAccountSheet();
  await accountGoogleSignIn();
  if (accountError) { renderHeaderAccount(); if (mobile) openMobileAccountSheet(); else openHeaderAccountMenu(); }
  else if (mobile && isNativeApp()) openMobileAccountSheet();
}
async function headerAccountSyncNow() {
  await accountSyncNow();
  renderHeaderAccount();
}
async function headerAccountSignOut() {
  await accountSignOut();
  closeHeaderAccountMenu();
  closeMobileAccountSheet();
}
function headerAccountHTML(withShortcuts) {
  const u = accountUser || {};
  let html = '';
  if (CLOUD_ON && accountLoading) {
    html += '<div class="header-account-head"><span class="header-account-copy"><span class="header-account-name">Account</span>'
      + '<span class="header-account-status"><span class="btn-spinner" aria-hidden="true"></span>Checking account…</span></span></div>';
  } else if (accountSignedIn) {
    html += '<div class="header-account-head"><span class="account-avatar" aria-hidden="true">' + esc(accountInitials(u)) + '</span>'
      + '<span class="header-account-copy"><span class="header-account-name">' + esc(u.name || 'Google account') + '</span>'
      + (u.email ? '<span class="header-account-email">' + esc(u.email) + '</span>' : '')
      + '<span class="header-account-status"><span class="account-sync-dot' + accountSyncDotClass() + '" aria-hidden="true"></span>' + esc(accountSyncStatusText()) + '</span>'
      + (accountLastSyncAt ? '<span class="header-account-last">' + esc(accountLastSyncText()) + '</span>' : '')
      + '</span></div>';
    if (accountError) html += '<div class="header-account-error" role="alert">' + esc(accountError) + '</div>';
    html += '<div class="header-account-sep"></div>'
      + '<button class="header-account-item" type="button" role="menuitem" data-action="headerAccountSyncNow"' + (accountSyncState === 'syncing' ? ' disabled' : '') + '>' + ADMIN_SYNC + '<span>' + (accountSyncState === 'syncing' ? 'Syncing…' : (accountSyncState === 'error' ? 'Retry sync' : 'Sync now')) + '</span></button>'
      + (withShortcuts ? headerShortcutsHTML() : '')
      + '<div class="header-account-sep"></div>'
      + '<button class="header-account-item header-account-item-danger" type="button" role="menuitem" data-action="headerAccountSignOut">' + ADMIN_SIGNOUT + '<span>Sign out</span></button>';
  } else if (!CLOUD_ON || !accountGoogleEnabled) {
    const unavailableNote = !CLOUD_ON
      ? 'Account sign-in is not available.'
      : (accountConfigError || 'Google sign-in is not available on this server yet.');
    html += '<div class="header-account-head"><span class="header-account-copy"><span class="header-account-name">Account</span>'
      + '<span class="header-account-email">Sync your songs on every device.</span></span></div>'
      + '<p class="header-account-note">' + esc(unavailableNote) + '</p>';
    if (CLOUD_ON && accountError) html += '<div class="header-account-error" role="alert">' + esc(accountError) + '</div>';
    if (CLOUD_ON && (accountError || accountConfigError)) {
      html += '<button class="header-account-item" type="button" role="menuitem" data-action="headerAccountRetry">' + HEADER_RETRY_IC + '<span>Try again</span></button>';
    }
    if (withShortcuts) html += headerShortcutsHTML();
  } else {
    html += '<div class="header-account-head"><span class="header-account-copy"><span class="header-account-name">Account</span>'
      + '<span class="header-account-email">Sync your songs on every device.</span></span></div>'
      + '<button class="header-account-item header-account-item-primary" type="button" role="menuitem" data-action="headerAccountGoogleSignIn">' + ACCOUNT_GOOGLE_G + '<span>Sign in with Google</span></button>'
      + (accountError ? '<div class="header-account-error" role="alert">' + esc(accountError) + '</div>' : '')
      + (withShortcuts ? headerShortcutsHTML() : '');
  }
  return html;
}
function renderHeaderAccount() {
  const wrap = document.getElementById('headerAccount');
  const mobileMenu = document.getElementById('mobileAccountMenu');
  const mobileBtns = document.querySelectorAll('.mobile-account-btn');
  const u = accountUser || {};
  const mobileAvailable = CLOUD_ON;
  mobileBtns.forEach(b => {
    b.classList.toggle('is-hidden', !mobileAvailable);
    b.classList.toggle('is-signed-in', !!accountSignedIn);
    b.setAttribute('aria-label', accountSignedIn ? 'Account: ' + (u.name || u.email || 'signed in') : 'Account');
    b.title = accountSignedIn ? (u.email || u.name || 'Account') : 'Account';
    const av = b.querySelector('.mobile-account-avatar');
    if (av) av.textContent = accountSignedIn ? accountInitials(u) : '';
  });
  if (mobileMenu) mobileMenu.innerHTML = headerAccountHTML(false);
  if (!wrap) return;
  if (window.LABU_DESKTOP) wrap.classList.add('is-hidden');
  else wrap.classList.remove('is-hidden');
  const btn = document.getElementById('headerAccountBtn');
  const menu = document.getElementById('headerAccountMenu');
  const dot = document.getElementById('headerAccountDot');
  if (!btn || !menu) return;
  const wasOpen = headerAccountMenuOpen();
  wrap.classList.toggle('is-signed-in', !!accountSignedIn);
  btn.setAttribute('aria-label', accountSignedIn ? 'Account: ' + (u.name || u.email || 'signed in') : 'Account');
  btn.title = accountSignedIn ? (u.email || u.name || 'Account') : 'Account';
  if (dot) dot.className = 'header-account-dot' + (accountSignedIn ? accountSyncDotClass() : '');
  menu.innerHTML = headerAccountHTML(true);
  if (wasOpen) { menu.classList.add('open'); menu.setAttribute('aria-hidden', 'false'); btn.setAttribute('aria-expanded', 'true'); }
  else { menu.classList.remove('open'); menu.setAttribute('aria-hidden', 'true'); btn.setAttribute('aria-expanded', 'false'); }
}

function renderAccountCard() {
  renderHeaderAccount();
  const body = document.getElementById('accountCardBody');
  const section = document.getElementById('accountSection');
  if (!body || !section) return;
  if (!CLOUD_ON) { section.classList.add('is-hidden'); return; }
  section.classList.remove('is-hidden');
  if (accountLoading) {
    body.innerHTML = '<div class="glass-card settings-panel account-card">'
      + '<div class="sc-head"><span class="sc-ic">' + ADMIN_USERS + '</span><span>Account</span></div>'
      + '<div class="admin-account-loading"><span class="btn-spinner" aria-hidden="true"></span><span>Checking account…</span></div>'
      + '</div>';
    return;
  }
  if (!accountSignedIn) {
    const unavailable = !accountGoogleEnabled;
    const help = unavailable
      ? '<p class="account-help">' + esc(accountConfigError || 'Google sign-in is not available on this server yet.') + '</p>'
      : '<p class="account-help">Your favourites, playlists, history, theme and edits stay in step on every device you sign in on.</p>';
    const btn = unavailable
      ? '<button class="btn btn-primary btn-block account-google-btn" type="button" disabled>' + ACCOUNT_GOOGLE_G + '<span>Sign in with Google</span></button>'
      : '<button class="btn btn-primary btn-block account-google-btn" type="button" data-action="accountGoogleSignIn" id="accountGoogleBtn">' + ACCOUNT_GOOGLE_G + '<span>Sign in with Google</span></button>';
    const retry = accountError || accountConfigError
      ? '<button class="btn btn-ghost btn-block account-retry-btn" type="button" data-action="accountRetry">Try again</button>'
      : '';
    body.innerHTML = '<div class="glass-card settings-panel account-card">'
      + '<div class="sc-head"><span class="sc-ic">' + ADMIN_USERS + '</span><span>Sync across devices</span></div>'
      + help + btn + retry
      + '<div class="cloud-err" role="alert">' + esc(accountError) + '</div>'
      + '</div>';
    return;
  }
  const u = accountUser || {};
  const err = accountError
    ? '<div class="cloud-err" role="alert">' + esc(accountError) + '</div>'
    : '<p class="account-help">Changes sync automatically in the background.</p>';
  body.innerHTML = '<div class="glass-card settings-panel account-card">'
    + '<div class="sc-head"><span class="sc-ic">' + ADMIN_USERS + '</span><span>Sync across devices</span></div>'
    + '<div class="admin-account-head">'
    +   '<span class="account-avatar" aria-hidden="true">' + esc(accountInitials(u)) + '</span>'
    +   '<div class="account-copy"><span class="admin-account-email">' + esc(u.name || 'Google account') + '</span>'
    +   (u.email ? '<span class="account-email">' + esc(u.email) + '</span>' : '') + '</div>'
    + '</div>'
    + '<div class="account-sync-row"><span class="account-sync-status"><span class="account-sync-dot' + accountSyncDotClass() + '" aria-hidden="true"></span>' + accountSyncStatusText() + '</span></div>'
    + err
    + '<div class="account-actions">'
    +   '<button class="btn btn-ghost account-sync-btn" type="button" data-action="accountSyncNow"' + (accountSyncState === 'syncing' ? ' disabled' : '') + '>' + ADMIN_SYNC + '<span>' + (accountSyncState === 'syncing' ? 'Syncing…' : 'Sync now') + '</span></button>'
    +   '<button class="admin-icon-btn admin-icon-btn-out account-signout-btn" type="button" data-action="accountSignOut" aria-label="Sign out" title="Sign out">' + ADMIN_SIGNOUT + '</button>'
    + '</div>'
    + '</div>';
}

function accountMergeList(remote, local) {
  const out = [], seen = new Set();
  [...(remote || []), ...(local || [])].forEach(x => {
    if (typeof x === 'string' && !seen.has(x)) { seen.add(x); out.push(x); }
  });
  return out;
}
function accountMergePlaylists(remote, local) {
  const byId = new Map();
  [...(remote || []), ...(local || [])].forEach(p => {
    if (p && typeof p.id === 'string') byId.set(p.id, { id: p.id, name: String(p.name || ''), songs: Array.isArray(p.songs) ? p.songs.filter(x => typeof x === 'string') : [] });
  });
  return [...byId.values()];
}
function accountMergeOpenHistory(remote, local) {
  const byId = new Map();
  [...(remote || []), ...(local || [])].forEach(x => {
    if (!x || typeof x.id !== 'string') return;
    const t = Number(x.t) || 0;
    if (!byId.has(x.id) || t > byId.get(x.id)) byId.set(x.id, t);
  });
  return [...byId.entries()].map(([id, t]) => ({ id, t })).sort((a, b) => b.t - a.t).slice(0, 2000);
}
function accountMergeById(remote, local) {
  const byId = new Map();
  [...(remote || []), ...(local || [])].forEach(e => {
    if (e && typeof e.id === 'string') byId.set(e.id, e);
  });
  return [...byId.values()];
}
function mergeAccountSyncData(local, remote) {
  return {
    app: 'khristian-labu',
    version: local.version || remote.version || APP_VERSION,
    favorites: accountMergeList(remote.favorites, local.favorites),
    recents: accountMergeList(remote.recents, local.recents).slice(0, 20),
    openHistory: accountMergeOpenHistory(remote.openHistory, local.openHistory),
    playlists: accountMergePlaylists(remote.playlists, local.playlists),
    searchHistory: accountMergeList(local.searchHistory, remote.searchHistory).slice(0, 8),
    disabledGroups: accountMergeList(remote.disabledGroups, local.disabledGroups),
    theme: remote.theme || local.theme || 'system',
    readerFont: remote.readerFont != null ? remote.readerFont : local.readerFont,
    readerLH: remote.readerLH != null ? remote.readerLH : local.readerLH,
    readerFamily: remote.readerFamily || local.readerFamily || 'default',
    accent: remote.accent || local.accent || '',
    edits: accountMergeById(remote.edits, local.edits),
    chordCharts: Object.assign({}, remote.chordCharts || {}, local.chordCharts || {}),
    studio: mergeStudioData(local.studio, remote.studio),
  };
}
function accountEditMap(edits) {
  const m = new Map();
  (Array.isArray(edits) ? edits : []).forEach(e => {
    if (e && typeof e.id === 'string') m.set(e.id, JSON.stringify(e));
  });
  return m;
}
function accountSameEdits(a, b) {
  const ma = accountEditMap(a), mb = accountEditMap(b);
  if (ma.size !== mb.size) return false;
  for (const [id, value] of ma) { if (mb.get(id) !== value) return false; }
  return true;
}

// Apply a validated remote snapshot without reloading for favourites, playlists,
// history, settings or chord charts. Song edits need the boot replay, so report
// that a reload is needed while everything else changes live.
async function applyAccountSyncData(data) {
  if (!isValidBackup(data)) throw new Error('invalid sync data');
  accountApplyingRemote = true;
  let needsReload = false;
  try {
    favorites = data.favorites.slice();
    storeSet('labu_favs', JSON.stringify(favorites));
    if (Array.isArray(data.recents)) {
      recents = data.recents.slice();
      storeSet('labu_recents', JSON.stringify(recents));
    }
    if (Array.isArray(data.openHistory)) {
      openHistory = data.openHistory.filter(x => x && typeof x.id === 'string' && (x.t == null || typeof x.t === 'number'))
        .map(x => ({ id: x.id, t: Number(x.t) || 0 })).slice(0, 2000);
      storeSet('labu_open_history', JSON.stringify(openHistory));
    }
    if (Array.isArray(data.playlists)) {
      playlists = data.playlists.map(p => ({ id: p.id, name: p.name, songs: (p.songs || []).slice() }));
      storeSet('labu_playlists', JSON.stringify(playlists));
    }
    if (Array.isArray(data.searchHistory)) {
      searchHistory = data.searchHistory.slice();
      storeSet('labu_search_history', JSON.stringify(searchHistory));
    }
    if (Array.isArray(data.disabledGroups)) {
      disabledGroups = data.disabledGroups.filter(id => typeof id === 'string');
      storeSet('labu_disabled_groups', JSON.stringify(disabledGroups));
    }
    if (data.theme) storeSet('labu-theme', data.theme);
    if (data.readerFont != null) setReaderFont(data.readerFont);
    if (data.readerLH != null) {
      readerLH = Math.max(1, Math.min(3, Number(data.readerLH) || 1.2));
      storeSet('labu-reader-lh', String(readerLH));
    }
    if (data.readerFamily && READER_FAMILIES[data.readerFamily]) setReaderFamily(data.readerFamily);
    if (typeof data.accent === 'string') {
      if (data.accent && ACCENTS.some(a => a.id === data.accent)) storeSet('labu-accent', data.accent);
      else if (!data.accent) storeRemove('labu-accent');
    }
    applyTheme();
    renderAccentSwatches();
    if (data.chordCharts) {
      USER_CHORD_IDS.forEach(id => delete CHORD_CHARTS[id]);
      USER_CHORD_IDS.clear();
      const saved = {};
      Object.entries(data.chordCharts).forEach(([id, chart]) => { CHORD_CHARTS[id] = chart; USER_CHORD_IDS.add(id); saved[id] = chart; });
      storeSet('labu_chord_charts_v1', JSON.stringify(saved));
    }
    if (data.studio) applyStudioData(data.studio);
    if (Array.isArray(data.edits)) {
      let previous = [];
      try { previous = await idbGetAll('edits'); } catch (e) {}
      needsReload = !accountSameEdits(previous, data.edits);
      try {
        const db = await _idbOpen();
        const tx = db.transaction('edits', 'readwrite');
        tx.objectStore('edits').clear();
        data.edits.forEach(e => { if (e && e.id) tx.objectStore('edits').put(e); });
        await new Promise(res => { tx.oncomplete = res; tx.onerror = res; tx.onabort = res; });
      } catch (e) {}
    }
    _listCache = {}; _listNodes = {}; _renderedListKey = null;
    _catNodes = {}; _catGroup = null;
    renderGroups();
    renderFavRecents();
    renderRecentSearch();
    renderSidebarGroups();
    if (currentView === 'settings') renderSongbookPrefs();
  } finally { accountApplyingRemote = false; }
  return needsReload;
}

async function pushAccountSnapshot(payload, baseVersion, startedChanged, retry) {
  if (JSON.stringify(payload).length > 480000) throw new Error('LOCAL_TOO_LARGE');
  let saved;
  try {
    saved = await accountReq('/api/account/sync', { body: { data: payload, baseVersion }, timeout: 25000 });
  } catch (e) {
    if (e && e.status === 409 && e.data && e.data.data && isValidBackup(e.data.data)) {
      const serverVersion = Number(e.data.version) || 0;
      const serverAt = Number(e.data.updatedAt) || 0;
      if (!retry && accountChangedAt() >= serverAt) return pushAccountSnapshot(payload, serverVersion, startedChanged, true);
      const needsReload = await applyAccountSyncData(e.data.data);
      accountSetVersion(serverVersion);
      const cleared = accountClearDirty(startedChanged);
      accountLastSyncAt = Date.now();
      accountSyncState = cleared ? 'synced' : 'pending';
      if (!cleared) scheduleAccountSync(900);
      accountError = '';
      renderAccountCard();
      if (needsReload) location.reload();
      return { conflictPulled: true, needsReload };
    }
    throw e;
  }
  accountSetVersion(Number(saved && saved.version) || 0);
  const cleared = accountClearDirty(startedChanged);
  accountLastSyncAt = Date.now();
  accountSyncState = cleared ? 'synced' : 'pending';
  if (!cleared) scheduleAccountSync(900);
  accountError = '';
  renderAccountCard();
  return { ok: true, cleared };
}

async function buildAccountSyncPayload() {
  return buildBackupPayload();
}

async function accountSyncOnce(opts) {
  const startedChanged = localStorage.getItem(ACCOUNT_KEY_CHANGED) || '';
  try {
    const baseVer = Number(localStorage.getItem(ACCOUNT_KEY_VERSION) || 0);
    // Pending changes go straight up with the known base version. If another
    // device moved ahead, the Worker answers 409 with its snapshot and the
    // conflict code below decides what to keep. This avoids a full download
    // before every upload.
    if (!opts.firstLink && accountDirtyNow() && baseVer > 0) {
      const payload = await buildAccountSyncPayload();
      const pushed = await pushAccountSnapshot(payload, baseVer, startedChanged, false);
      if (pushed && pushed.conflictPulled) return true;
      return true;
    }
    // Ask only for the version when this device is clean: the Worker answers
    // with a tiny "unchanged" reply instead of sending the whole snapshot.
    const remotePath = opts.firstLink ? '/api/account/sync' : ('/api/account/sync?version=' + baseVer);
    const remote = await accountReq(remotePath, { timeout: 20000 });
    const remoteVersion = Number(remote && remote.version) || 0;
    const remoteData = remote && remote.data;
    const remoteAt = Number(remote && remote.updatedAt) || 0;
    const dirty = accountDirtyNow();
    const localVersion = Number(localStorage.getItem(ACCOUNT_KEY_VERSION) || 0);
    const localChanged = accountChangedAt();

    if (!opts.firstLink && !dirty && remote && remote.unchanged && remoteVersion === localVersion) {
      accountLastSyncAt = Date.now();
      accountSyncState = 'synced';
      accountError = '';
      renderAccountCard();
      return true;
    }

    if (opts.firstLink) {
      if (!remoteData) {
        const payload = await buildAccountSyncPayload();
        await pushAccountSnapshot(payload, 0, startedChanged, false);
        return true;
      }
      if (!isValidBackup(remoteData)) throw new Error('invalid sync data');
      const localPayload = await buildAccountSyncPayload();
      const merged = mergeAccountSyncData(localPayload, remoteData);
      const beforeStart = localStorage.getItem(ACCOUNT_KEY_CHANGED) || '';
      const pushed = await pushAccountSnapshot(merged, remoteVersion, beforeStart, false);
      if (pushed && pushed.conflictPulled) return true;
      let needsReload = false;
      if (!accountDirtyNow()) needsReload = await applyAccountSyncData(merged);
      accountLastSyncAt = Date.now();
      if (!accountDirtyNow()) accountSyncState = 'synced';
      renderAccountCard();
      if (needsReload) location.reload();
      return true;
    }

    if (!remoteData) {
      const payload = await buildAccountSyncPayload();
      await pushAccountSnapshot(payload, remoteVersion, startedChanged, false);
      return true;
    }
    if (!isValidBackup(remoteData)) throw new Error('invalid sync data');
    if (dirty) {
      if (localVersion === remoteVersion || localChanged >= remoteAt) {
        const payload = await buildAccountSyncPayload();
        await pushAccountSnapshot(payload, remoteVersion, startedChanged, false);
      } else {
        const needsReload = await applyAccountSyncData(remoteData);
        accountSetVersion(remoteVersion);
        const cleared = accountClearDirty(startedChanged);
        accountLastSyncAt = Date.now();
        accountSyncState = cleared ? 'synced' : 'pending';
        if (!cleared) scheduleAccountSync(900);
        accountError = '';
        renderAccountCard();
        if (needsReload) location.reload();
      }
    } else if (localVersion !== remoteVersion) {
      const needsReload = await applyAccountSyncData(remoteData);
      accountSetVersion(remoteVersion);
      accountClearDirty(startedChanged);
      accountLastSyncAt = Date.now();
      accountSyncState = 'synced';
      accountError = '';
      renderAccountCard();
      if (needsReload) location.reload();
    } else {
      accountLastSyncAt = Date.now();
      accountSyncState = 'synced';
      accountError = '';
      renderAccountCard();
    }
    return true;
  } catch (e) {
    if (e && e.status === 401) {
      accountSignedIn = false;
      accountUser = null;
      writeCachedAccountUser(null);
      try { storeRemove(ACCOUNT_KEY_VERSION); } catch (err) {}
      accountSyncState = 'error';
      accountError = 'Your session expired. Sign in again.';
      renderAccountCard();
      return false;
    }
    accountSyncState = 'error';
    accountError = accountSyncErrorText(e);
    renderAccountCard();
    return false;
  }
}

async function syncAccount(opts) {
  opts = opts || {};
  if (!CLOUD_ON || !accountSignedIn) return false;
  if (_accountSyncPromise) {
    if (!opts.force) return false;
    try { await _accountSyncPromise; } catch (e) {}
    if (!accountSignedIn) return false;
  }
  accountSyncState = 'syncing';
  accountError = '';
  renderAccountCard();
  _accountSyncPromise = accountSyncOnce(opts);
  try {
    const ok = await _accountSyncPromise;
    if (ok) _accountRetryMs = 0;
    else if (accountSignedIn && accountSyncState === 'error') {
      // Retry after a short pause and back off, so a flaky connection recovers
      // without hammering the server or waiting a full minute.
      _accountRetryMs = Math.min(60000, _accountRetryMs ? _accountRetryMs * 2 : 5000);
      scheduleAccountSync(_accountRetryMs);
    }
    return ok;
  } finally { _accountSyncPromise = null; }
}

function scheduleAccountSync(delay) {
  clearTimeout(_accountSyncTimer);
  _accountSyncTimer = setTimeout(() => {
    _accountSyncTimer = null;
    if (accountSignedIn && !document.hidden) syncAccount();
  }, delay || 1600);
}
function accountMarkDirty() {
  if (accountApplyingRemote || !CLOUD_ON || !accountSignedIn) return;
  try {
    storeSet(ACCOUNT_KEY_DIRTY, '1');
    storeSet(ACCOUNT_KEY_CHANGED, String(Date.now()));
  } catch (e) {}
  if (accountSyncState !== 'syncing') accountSyncState = 'pending';
  accountError = '';
  renderAccountCard();
  scheduleAccountSync();
}

function _accountApplyConfig(cfg, cfgErr) {
  if (cfg && cfg.sync) {
    accountGoogleEnabled = !!cfg.google;
    accountGoogleClientId = (cfg.google && typeof cfg.googleClientId === 'string') ? cfg.googleClientId : '';
    if (!accountGoogleEnabled) accountConfigError = 'Google sign-in is not configured on this server yet.';
    else if (isNativeApp() && !accountGoogleClientId) {
      accountGoogleEnabled = false;
      accountConfigError = 'Google sign-in is not available on this server yet.';
    } else accountConfigError = '';
  } else if (cfgErr && cfgErr.status === 404) {
    accountGoogleEnabled = false;
    accountGoogleClientId = '';
    accountConfigError = 'Account sign-in is not available on this server yet.';
  } else if (cfgErr) {
    accountGoogleEnabled = false;
    accountGoogleClientId = '';
    accountConfigError = accountSyncErrorText(cfgErr);
  } else {
    accountGoogleEnabled = false;
    accountGoogleClientId = '';
    accountConfigError = 'Account sign-in is not available on this server yet.';
  }
}

async function initAccount() {
  if (!CLOUD_ON) { renderHeaderAccount(); return; }
  const url = new URL(location.href);
  accountReturnPending = !isNativeApp() && url.searchParams.get('account') === '1';
  if (accountReturnPending) {
    url.searchParams.delete('account');
    history.replaceState(buildState(), '', url.pathname + url.search + url.hash);
  }
  if (!accountListenersBound) {
    accountListenersBound = true;
    window.addEventListener('online', () => { if (accountSignedIn) syncAccount({ force: true }); });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !accountSignedIn) return;
      if (accountDirtyNow() || Date.now() - accountLastSyncAt > 60000) syncAccount({ force: true });
    });
    setInterval(() => {
      if (!accountSignedIn || document.hidden || accountDirtyNow() || currentView === 'detail') return;
      if (Date.now() - accountLastSyncAt > 60000) syncAccount({ force: true });
    }, 60000);
    document.addEventListener('click', e => {
      const wrap = document.getElementById('headerAccount');
      if (wrap && !wrap.contains(e.target)) closeHeaderAccountMenu();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') { closeHeaderAccountMenu(); closeMobileAccountSheet(); }
    });
  }
  accountLoading = true;
  accountError = '';
  accountConfigError = '';
  renderAccountCard();

  // The app signs in with a Google ID token and needs the web client ID. Fetch
  // it even when a session exists so it is ready again after signing out.
  if (isNativeApp()) {
    try {
      const cfg = await accountReq('/api/account/config', { timeout: 8000 });
      if (cfg && cfg.sync) {
        accountGoogleEnabled = !!cfg.google;
        accountGoogleClientId = (cfg.google && typeof cfg.googleClientId === 'string') ? cfg.googleClientId : '';
      }
    } catch (e) {}
  }

  const cached = readCachedAccountUser();
  let session = null, sessionErr = null;
  try { session = await accountReq('/api/auth/get-session', { timeout: 8000 }); } catch (e) { sessionErr = e; }
  if (session && session.user && typeof session.user.id === 'string') {
    const wasSignedOut = localStorage.getItem(ACCOUNT_KEY_SIGNED_OUT) === '1';
    const versionMissing = localStorage.getItem(ACCOUNT_KEY_VERSION) === null;
    const firstLink = !wasSignedOut && (!cached || cached.id !== session.user.id || versionMissing);
    accountSignedIn = true;
    accountUser = accountUserCache(session.user);
    accountGoogleEnabled = true;
    writeCachedAccountUser(accountUser);
    try { storeRemove(ACCOUNT_KEY_SIGNED_OUT); } catch (e) {}
    accountLoading = false;
    renderAccountCard();
    await syncAccount({ firstLink, force: true });
  } else if (sessionErr && sessionErr.status !== 404 && cached) {
    accountSignedIn = true;
    accountUser = cached;
    accountLoading = false;
    renderAccountCard();
    await syncAccount({ force: true });
  } else if (sessionErr && sessionErr.status !== 404) {
    accountSignedIn = false;
    accountUser = null;
    accountGoogleEnabled = false;
    accountConfigError = '';
    accountError = accountSyncErrorText(sessionErr);
    accountLoading = false;
    renderAccountCard();
  } else {
    accountSignedIn = false;
    accountUser = null;
    writeCachedAccountUser(null);
    accountError = '';
    const authUnavailable = !!(sessionErr && sessionErr.status === 404);
    if (authUnavailable) {
      accountGoogleEnabled = false;
      accountGoogleClientId = '';
      accountConfigError = 'Account sign-in is not available on this server yet.';
    } else {
      let cfg = null, cfgErr = null;
      try { cfg = await accountReq('/api/account/config', { timeout: 6000 }); } catch (e) { cfgErr = e; }
      _accountApplyConfig(cfg, cfgErr);
    }
    accountLoading = false;
    renderAccountCard();
    if (accountReturnPending) {
      accountReturnPending = false;
      openSettings();
      const sec = document.getElementById('accountSection');
      if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'center' });
    }
  }
  if (accountReturnPending && accountSignedIn) {
    accountReturnPending = false;
    openSettings();
    const sec = document.getElementById('accountSection');
    if (sec && sec.scrollIntoView) sec.scrollIntoView({ block: 'center' });
  }
}

function _nativeGooglePlugin() {
  return (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SocialLogin) || null;
}
async function _nativeGoogleSignIn() {
  if (!accountGoogleClientId) throw new Error('NATIVE_GOOGLE_NOT_READY');
  const plugin = _nativeGooglePlugin();
  if (!plugin || typeof plugin.initialize !== 'function' || typeof plugin.login !== 'function') {
    throw new Error('NATIVE_GOOGLE_UNAVAILABLE');
  }
  if (_nativeGoogleInitedFor !== accountGoogleClientId) {
    await plugin.initialize({ google: {
      webClientId: accountGoogleClientId,
      mode: 'online',
      skipAuthOnlyAuthorizationAfterSignIn: true,
    } });
    _nativeGoogleInitedFor = accountGoogleClientId;
  }
  const login = await plugin.login({ provider: 'google', options: {} });
  const idToken = login && login.result && login.result.idToken;
  if (typeof idToken !== 'string' || !idToken) throw new Error('NATIVE_GOOGLE_NO_TOKEN');
  // The Worker verifies the Google ID token and sets the same HttpOnly session
  // cookie the website uses. All other account calls then work unchanged.
  await accountReq('/api/auth/sign-in/social', {
    body: { provider: 'google', idToken: { token: idToken } },
    timeout: 20000,
  });
  await initAccount();
}
async function accountGoogleSignIn() {
  if (!accountGoogleEnabled) return;
  const btn = document.getElementById('accountGoogleBtn');
  if (btn) { btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.textContent = isNativeApp() ? 'Signing in…' : 'Opening Google…'; }
  accountError = '';
  try {
    if (isNativeApp()) { await _nativeGoogleSignIn(); return; }
    const res = await accountReq('/api/auth/sign-in/social', { body: { provider: 'google', callbackURL: accountReturnUrl() } });
    if (!res || typeof res.url !== 'string' || !res.url) throw new Error('missing redirect');
    window.location.href = res.url;
  } catch (e) {
    if (e && (e.code === 'USER_CANCELLED' || /cancelled by user/i.test(String(e.message || '')))) { renderAccountCard(); return; }
    accountError = accountSignInErrorText(e);
    renderAccountCard();
  }
}
async function accountSyncNow() {
  if (!accountSignedIn || accountSyncState === 'syncing') return;
  accountError = '';
  await syncAccount({ force: true });
}
async function accountSignOut() {
  clearTimeout(_accountSyncTimer);
  _accountSyncTimer = null;
  try {
    await accountReq('/api/auth/sign-out', { body: {} });
  } catch (e) {
    if (!e || e.status !== 401) {
      accountSyncState = 'error';
      accountError = 'Could not sign out right now. Try again.';
      renderAccountCard();
      return;
    }
  }
  if (isNativeApp()) {
    const plugin = _nativeGooglePlugin();
    if (plugin && typeof plugin.logout === 'function') {
      try { await plugin.logout({ provider: 'google' }); } catch (e) {}
    }
  }
  accountSignedIn = false;
  accountUser = null;
  accountSyncState = 'idle';
  accountError = '';
  accountLastSyncAt = 0;
  writeCachedAccountUser(null);
  try {
    storeRemove(ACCOUNT_KEY_VERSION);
    storeRemove(ACCOUNT_KEY_DIRTY);
    storeRemove(ACCOUNT_KEY_CHANGED);
    storeSet(ACCOUNT_KEY_SIGNED_OUT, '1');
  } catch (e) {}
  renderAccountCard();
}
async function accountRetry() { await initAccount(); }
