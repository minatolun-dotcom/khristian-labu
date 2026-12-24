// Verifies website Google login + private cross-device data sync against a
// mocked Worker. Covers redirect request, return-to-settings merge, debounced
// local push, remote pull, 409 conflict (both directions), sign-out and hiding.
// Run: node scripts/test_account_sync.mjs
import http from 'http';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const MIME = {
  '.html': 'text/html', '.json': 'application/json', '.gzip': 'application/gzip',
  '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
  '.avif': 'image/avif',
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const file = path.resolve(ROOT, '.' + p);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end(); return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const ORIGIN = `http://localhost:${server.address().port}`;
const BASE_URL = ORIGIN + '/';

const browser = await chromium.launch();
let failed = false;
const check = (name, condition, detail = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : ' — ' + detail}`);
  if (!condition) failed = true;
};

// Mock Worker state ---------------------------------------------------------
let session = null;
let syncRow = null;
let conflictNext = null;
const socialRequests = [];
const syncPosts = [];
const syncGets = [];
let signOutCalls = 0;
const calls = [];

const json = (route, body, status = 200, headers = {}) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body), headers });

async function installMock(page) {
  await page.route('https://dl.labu.lengkhawm.online/**', route => route.abort());
  await page.route('https://accounts.google.com/**', route => route.fulfill({
    status: 200, contentType: 'text/html', body: '<!doctype html><title>Google mock</title><p>Google sign-in mock</p>',
  }));
  await page.route('https://mock.labu.api/**', async route => {
    const req = route.request();
    const url = new globalThis.URL(req.url());
    const p = url.pathname;
    const method = req.method();
    calls.push(method + ' ' + p);
    const body = () => { try { return JSON.parse(req.postData() || '{}'); } catch (e) { return {}; } };

    if (p === '/api/state') return json(route, { version: 0 });
    if (p === '/api/published-edits') return json(route, []);
    if (p === '/api/auth/get-session') return json(route, session ? { user: session, session: { id: 'mock-session' } } : null);
    if (p === '/api/account/config') return json(route, { google: true, sync: true });
    if (p === '/api/auth/sign-in/social') {
      socialRequests.push(body());
      return json(route, { url: 'https://accounts.google.com/mock-signin', redirect: true });
    }
    if (p === '/api/auth/sign-out') {
      signOutCalls += 1;
      session = null;
      return json(route, { success: true }, 200, {
        'set-cookie': 'better-auth.session_token=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None',
      });
    }
    if (p === '/api/account/sync' && method === 'GET') {
      if (!session) return json(route, { error: 'authentication required' }, 401);
      syncGets.push(true);
      return json(route, syncRow || { version: 0, data: null, updatedAt: null });
    }
    if (p === '/api/account/sync' && method === 'POST') {
      if (!session) return json(route, { error: 'authentication required' }, 401);
      const b = body();
      syncPosts.push(b);
      if (conflictNext) {
        syncRow = conflictNext;
        conflictNext = null;
        return json(route, {
          error: 'sync conflict', version: syncRow.version, data: syncRow.data, updatedAt: syncRow.updatedAt,
        }, 409);
      }
      const current = syncRow ? syncRow.version : 0;
      if (Number(b.baseVersion) !== current) {
        return json(route, {
          error: 'sync conflict', version: current, data: syncRow ? syncRow.data : null, updatedAt: syncRow ? syncRow.updatedAt : null,
        }, 409);
      }
      syncRow = { version: current + 1, data: b.data, updatedAt: Date.now() };
      return json(route, { version: syncRow.version, updatedAt: syncRow.updatedAt });
    }
    return json(route, { error: 'not found' }, 404);
  });
  await page.addInitScript(() => { window.LABU_CLOUD_API = 'https://mock.labu.api'; });
}

try {
  // 1. Signed-out account card + Google redirect request --------------------
  const page1 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page1.on('pageerror', e => errors.push(e.message));
  await installMock(page1);
  await page1.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page1.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  const firstId = await page1.evaluate(() => SONGS['B&P'].songs[0].id);
  const secondId = await page1.evaluate(() => SONGS['B&P'].songs[1].id);
  const thirdId = await page1.evaluate(() => SONGS['B&P'].songs[2].id);
  const fourthId = await page1.evaluate(() => SONGS['B&P'].songs[3].id);

  const backupShape = await page1.evaluate(async () => {
    const p = await buildBackupPayload();
    return {
      hasOpen: Array.isArray(p.openHistory),
      accent: typeof p.accent === 'string',
      accepts: isValidBackup({ ...p, openHistory: [{ id: 'x', t: 1 }], accent: 'plum' }),
      rejectsBadOpen: !isValidBackup({ ...p, openHistory: [{ id: 4 }] }),
      rejectsBadAccent: !isValidBackup({ ...p, accent: 'Plum;alert(1)' }),
    };
  });
  check('backup payload includes openHistory and accent', backupShape.hasOpen && backupShape.accent);
  check('backup validation accepts extended fields and rejects bad ones',
    backupShape.accepts && backupShape.rejectsBadOpen && backupShape.rejectsBadAccent, JSON.stringify(backupShape));

  await page1.evaluate(() => openSettings());
  await page1.waitForSelector('#settingsView.active');
  await page1.waitForSelector('#accountSection:not(.is-hidden) #accountGoogleBtn:not([disabled])', { timeout: 10000 });
  const signedOut = await page1.evaluate(() => ({
    sectionVisible: !document.getElementById('accountSection').classList.contains('is-hidden'),
    cardText: document.getElementById('accountCardBody').textContent,
    googleText: document.getElementById('accountCardBody').textContent.includes('Google'),
  }));
  check('account section is visible on the website when cloud is on', signedOut.sectionVisible);
  check('signed-out card offers Google sign-in', signedOut.googleText && /Sign in with Google/.test(signedOut.cardText));

  await page1.locator('#accountGoogleBtn').click();
  await page1.waitForURL('https://accounts.google.com/mock-signin', { timeout: 10000 });
  check('Google sign-in posts the social provider request', socialRequests.length === 1
    && socialRequests[0].provider === 'google', JSON.stringify(socialRequests));
  check('Google callback returns to the account settings view', socialRequests[0]
    && /\/\?account=1$/.test(socialRequests[0].callbackURL || ''), JSON.stringify(socialRequests[0]));
  await page1.close();

  // 2. Return from Google: session, merge and first push --------------------
  const now = Date.now();
  session = { id: 'u_google_1', name: 'Ada Test', email: 'ada@example.com' };
  const remoteBase = {
    app: 'khristian-labu', version: '1.5.93',
    favorites: [firstId], recents: [firstId],
    openHistory: [{ id: firstId, t: now - 5000 }],
    playlists: [{ id: 'pl_remote', name: 'Sunday', songs: [firstId] }],
    searchHistory: ['grace'], disabledGroups: [],
    theme: 'light', readerFont: 19, readerLH: 1.2, readerFamily: 'serif',
    accent: 'brass', edits: [], chordCharts: {},
  };
  syncRow = { version: 2, data: remoteBase, updatedAt: now - 5000 };

  const page2 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page2.on('pageerror', e => errors.push(e.message));
  await installMock(page2);
  await page2.goto(BASE_URL + '?account=1', { waitUntil: 'domcontentloaded' });
  await page2.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  await page2.waitForSelector('#settingsView.active', { timeout: 10000 });
  await page2.waitForSelector('.account-avatar', { timeout: 10000 });
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '3'
    && document.querySelector('.account-sync-status')?.textContent.includes('Synced'), null, { timeout: 10000 });

  const afterLink = await page2.evaluate(() => ({
    url: location.href,
    name: document.querySelector('.account-copy .admin-account-email')?.textContent || '',
    email: document.querySelector('.account-email')?.textContent || '',
    favs: JSON.parse(localStorage.getItem('labu_favs') || '[]'),
    playlists: JSON.parse(localStorage.getItem('labu_playlists') || '[]'),
    theme: localStorage.getItem('labu-theme'),
    accent: localStorage.getItem('labu-accent'),
    font: Number(localStorage.getItem('labu-reader-font')),
    family: localStorage.getItem('labu-reader-family'),
    openHistory: JSON.parse(localStorage.getItem('labu_open_history') || '[]'),
    searchHistory: JSON.parse(localStorage.getItem('labu_search_history') || '[]'),
    version: localStorage.getItem('labu_account_version'),
    dirty: localStorage.getItem('labu_account_dirty'),
    status: document.querySelector('.account-sync-status')?.textContent || '',
  }));
  check('return URL clears the account parameter', !afterLink.url.includes('account=1'), afterLink.url);
  check('signed-in card shows Google name and email', afterLink.name === 'Ada Test' && afterLink.email === 'ada@example.com',
    afterLink.name + ' / ' + afterLink.email);
  check('first link applies remote favourites, playlists, history and settings',
    afterLink.favs.includes(firstId) && afterLink.playlists.some(p => p.id === 'pl_remote' && p.name === 'Sunday')
      && afterLink.openHistory.some(x => x.id === firstId) && afterLink.searchHistory.includes('grace')
      && afterLink.theme === 'light' && afterLink.accent === 'brass' && afterLink.font === 19 && afterLink.family === 'serif',
    JSON.stringify(afterLink));
  check('first link saves the server version and clears dirty',
    afterLink.version === '3' && afterLink.dirty === null && afterLink.status.includes('Synced'), afterLink.version + ' ' + afterLink.dirty + ' ' + afterLink.status);
  check('first link pushes with the remote base version and keeps remote data',
    syncPosts.length === 1 && syncPosts[0].baseVersion === 2
      && syncPosts[0].data.favorites.includes(firstId) && syncPosts[0].data.theme === 'light',
    JSON.stringify(syncPosts[0] && { baseVersion: syncPosts[0].baseVersion, favs: syncPosts[0].data.favorites }));

  // 3. Local change pushes after debounce ------------------------------------
  await page2.locator('#themeDark').click();
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '4'
    && document.querySelector('.account-sync-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
  const push = syncPosts[syncPosts.length - 1];
  check('local theme change pushes with the next base version', syncPosts.length === 2
    && push.baseVersion === 3 && push.data.theme === 'dark', JSON.stringify({ n: syncPosts.length, base: push && push.baseVersion, theme: push && push.data.theme }));
  check('local change clears dirty and marks synced', await page2.evaluate(() =>
    localStorage.getItem('labu_account_dirty') === null && localStorage.getItem('labu_account_version') === '4'));

  // 4. Remote change pulls on Sync now ---------------------------------------
  const remoteV5 = {
    ...remoteBase,
    favorites: [firstId, secondId], theme: 'light', accent: 'teal',
    playlists: [{ id: 'pl_remote', name: 'Sunday', songs: [firstId, secondId] }],
  };
  syncRow = { version: 5, data: remoteV5, updatedAt: Date.now() + 1000 };
  const getsBefore = syncGets.length;
  await page2.locator('[data-action="accountSyncNow"]').click();
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '5'
    && document.querySelector('.account-sync-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
  const afterPull = await page2.evaluate(() => ({
    favs: JSON.parse(localStorage.getItem('labu_favs') || '[]'),
    theme: localStorage.getItem('labu-theme'),
    accent: localStorage.getItem('labu-accent'),
    playlists: JSON.parse(localStorage.getItem('labu_playlists') || '[]'),
    dirty: localStorage.getItem('labu_account_dirty'),
  }));
  check('Sync now pulls newer remote data live', syncGets.length > getsBefore
    && afterPull.favs.includes(secondId) && afterPull.theme === 'light' && afterPull.accent === 'teal'
    && afterPull.playlists[0].songs.includes(secondId) && afterPull.dirty === null, JSON.stringify(afterPull));

  // 5. 409 conflict where the server is newer: adopt server snapshot ---------
  await page2.evaluate(id => { toggleFav(id); }, thirdId);
  const postsBeforeConflict = syncPosts.length;
  conflictNext = {
    version: 6, data: { ...remoteV5, favorites: [fourthId], theme: 'dark', accent: 'olive' },
    updatedAt: Date.now() + 60000,
  };
  await page2.evaluate(() => accountSyncNow());
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '6'
    && document.querySelector('.account-sync-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
  const afterConflict = await page2.evaluate(() => ({
    favs: JSON.parse(localStorage.getItem('labu_favs') || '[]'),
    theme: localStorage.getItem('labu-theme'), accent: localStorage.getItem('labu-accent'),
    version: localStorage.getItem('labu_account_version'), dirty: localStorage.getItem('labu_account_dirty'),
  }));
  check('a 409 with newer server data adopts the server snapshot', syncPosts.length === postsBeforeConflict + 1
    && afterConflict.favs.includes(fourthId) && afterConflict.theme === 'dark' && afterConflict.accent === 'olive'
    && afterConflict.version === '6' && afterConflict.dirty === null, JSON.stringify(afterConflict));

  // 6. 409 conflict where local is newer: retry against the new version ------
  await page2.evaluate(id => { toggleFav(id); }, thirdId);
  const postsBeforeRetry = syncPosts.length;
  conflictNext = {
    version: 7, data: { ...remoteV5, favorites: [fourthId], theme: 'light' },
    updatedAt: Date.now() - 100000,
  };
  await page2.evaluate(() => accountSyncNow());
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '8'
    && document.querySelector('.account-sync-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
  const afterRetry = await page2.evaluate(() => ({
    favs: JSON.parse(localStorage.getItem('labu_favs') || '[]'),
    theme: localStorage.getItem('labu-theme'),
    version: localStorage.getItem('labu_account_version'), dirty: localStorage.getItem('labu_account_dirty'),
  }));
  check('a 409 with newer local data retries and saves on top',
    syncPosts.length === postsBeforeRetry + 2
      && syncPosts[syncPosts.length - 1].baseVersion === 7
      && afterRetry.favs.includes(thirdId) && afterRetry.version === '8' && afterRetry.dirty === null,
    JSON.stringify({ posts: syncPosts.slice(postsBeforeRetry).map(p => p.baseVersion), afterRetry }));

  // 7. Native CSS guard and sign-out -----------------------------------------
  const nativeHidden = await page2.evaluate(() => {
    document.body.classList.add('app-native');
    const display = getComputedStyle(document.getElementById('accountSection')).display;
    document.body.classList.remove('app-native');
    return display;
  });
  check('account section is hidden with the native body class', nativeHidden === 'none', nativeHidden);

  await page2.locator('.account-signout-btn').click();
  await page2.waitForSelector('#accountGoogleBtn:not([disabled])', { timeout: 10000 });
  const afterSignOut = await page2.evaluate(() => ({
    user: localStorage.getItem('labu_account_user'),
    version: localStorage.getItem('labu_account_version'),
    dirty: localStorage.getItem('labu_account_dirty'),
    signedOut: localStorage.getItem('labu_account_signed_out'),
    text: document.getElementById('accountCardBody').textContent,
  }));
  check('sign-out clears account session state and shows the Google card',
    signOutCalls === 1 && afterSignOut.user === null && afterSignOut.version === null
      && afterSignOut.dirty === null && afterSignOut.signedOut === '1' && /Sign in with Google/.test(afterSignOut.text),
    JSON.stringify(afterSignOut));
  await page2.close();

  // 8. Cloud disabled hides the account section and skips account requests ---
  const page3 = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page3.on('pageerror', e => errors.push(e.message));
  await page3.route('https://dl.labu.lengkhawm.online/**', route => route.abort());
  await page3.addInitScript(() => { window.LABU_CLOUD_API = ''; });
  const callsBefore = calls.length;
  await page3.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page3.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  const off = await page3.evaluate(() => ({
    hidden: document.getElementById('accountSection').classList.contains('is-hidden'),
    bodyText: document.getElementById('accountCardBody').textContent,
  }));
  check('account section is hidden when cloud is off and has no Google text',
    off.hidden && off.bodyText === '', JSON.stringify(off));
  check('no account API calls are made when cloud is off', calls.length === callsBefore, calls.slice(callsBefore).join(', '));
  await page3.close();

  check('no page errors occurred', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}

if (failed) process.exit(1);
console.log('All account sync checks passed.');
