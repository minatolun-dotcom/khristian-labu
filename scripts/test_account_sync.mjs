// Verifies website Google login + private cross-device data sync against a
// mocked Worker. Covers redirect request, return-to-settings merge, debounced
// local push, remote pull, 409 conflict (both directions), sign-out and hiding.
// Run: node scripts/test_account_sync.mjs
import http from 'http';
import fs from 'fs';
import path from 'path';
import { chromium } from 'playwright';

const ROOT = process.cwd();
const WEB = path.join(ROOT, 'web');
const MIME = {
  '.html': 'text/html', '.json': 'application/json', '.gzip': 'application/gzip',
  '.png': 'image/png', '.js': 'text/javascript', '.css': 'text/css',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2',
  '.avif': 'image/avif',
};
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const base = p.startsWith('/assets/') ? ROOT : WEB;
  const file = path.resolve(base, '.' + p);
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
    if (p === '/api/account/config') return json(route, { google: true, sync: true, googleClientId: 'mock-web-client-id.apps.googleusercontent.com' });
    if (p === '/api/auth/sign-in/social') {
      const b = body();
      socialRequests.push(b);
      if (b.idToken) {
        session = { id: 'u_google_native', name: 'Native User', email: 'native@example.com' };
        return json(route, { redirect: false, token: 'mock-native-session', user: session });
      }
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

async function installNativeMock(page) {
  await page.addInitScript(() => {
    window.__nativeInit = null;
    window.__nativeLogins = [];
    window.__nativeLogouts = 0;
    window.__nativeCancel = false;
    window.Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => 'android',
      isPluginAvailable: () => true,
      Plugins: {
        SocialLogin: {
          initialize: async options => { window.__nativeInit = options; },
          login: async options => {
            window.__nativeLogins.push(options);
            if (window.__nativeCancel) {
              const err = new Error('Google Sign-In cancelled by user');
              err.code = 'USER_CANCELLED';
              throw err;
            }
            return { provider: 'google', result: {
              idToken: 'mock.google.idtoken', profile: {}, accessToken: null, responseType: 'online',
            } };
          },
          logout: async () => { window.__nativeLogouts += 1; },
        },
      },
    };
  });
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
      hasStudio: isValidStudioData(p.studio),
      accepts: isValidBackup({ ...p, openHistory: [{ id: 'x', t: 1 }], accent: 'plum' }),
      rejectsBadOpen: !isValidBackup({ ...p, openHistory: [{ id: 4 }] }),
      rejectsBadAccent: !isValidBackup({ ...p, accent: 'Plum;alert(1)' }),
      rejectsBadStudio: !isValidBackup({ ...p, studio: { events: 'bad' } }),
    };
  });
  check('backup payload includes openHistory, accent and studio data',
    backupShape.hasOpen && backupShape.accent && backupShape.hasStudio, JSON.stringify(backupShape));
  check('backup validation accepts extended fields and rejects bad ones',
    backupShape.accepts && backupShape.rejectsBadOpen && backupShape.rejectsBadAccent
      && backupShape.rejectsBadStudio, JSON.stringify(backupShape));

  await page1.waitForSelector('.mobile-account-btn:not(.is-hidden)', { timeout: 10000 });
  await page1.locator('.mobile-account-btn').click();
  await page1.waitForSelector('#mobileAccountSheet.open #mobileAccountMenu [data-action="headerAccountGoogleSignIn"]', { timeout: 10000 });
  const signedOut = await page1.evaluate(() => ({
    sheetOpen: document.getElementById('mobileAccountSheet').classList.contains('open'),
    cardText: document.getElementById('mobileAccountMenu').textContent,
  }));
  check('mobile account sheet is visible on the website when cloud is on', signedOut.sheetOpen);
  check('signed-out sheet offers Google sign-in', /Sign in with Google/.test(signedOut.cardText), signedOut.cardText);

  await page1.locator('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]').click();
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
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '3'
    && document.querySelector('#mobileAccountMenu .header-account-status')?.textContent.includes('Synced'), null, { timeout: 10000 });

  const afterLink = await page2.evaluate(() => ({
    url: location.href,
    name: document.querySelector('#mobileAccountMenu .header-account-name')?.textContent || '',
    email: document.querySelector('#mobileAccountMenu .header-account-email')?.textContent || '',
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
    status: document.querySelector('#mobileAccountMenu .header-account-status')?.textContent || '',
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
    && document.querySelector('#mobileAccountMenu .header-account-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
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
  await page2.evaluate(() => openMobileAccountSheet());
  await page2.waitForSelector('#mobileAccountSheet.open #mobileAccountMenu [data-action="headerAccountSyncNow"]', { timeout: 5000 });
  await page2.locator('#mobileAccountMenu [data-action="headerAccountSyncNow"]').click();
  await page2.waitForFunction(() => localStorage.getItem('labu_account_version') === '5'
    && document.querySelector('#mobileAccountMenu .header-account-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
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
    && document.querySelector('#mobileAccountMenu .header-account-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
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
    && document.querySelector('#mobileAccountMenu .header-account-status')?.textContent.includes('Synced'), null, { timeout: 10000 });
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
    const btn = document.querySelector('.mobile-account-btn');
    btn.classList.add('is-hidden');
    const display = getComputedStyle(btn).display;
    btn.classList.remove('is-hidden');
    return display;
  });
  check('mobile account button is hidden when marked hidden for native builds', nativeHidden === 'none', nativeHidden);

  await page2.evaluate(() => { if (!document.getElementById('mobileAccountSheet').classList.contains('open')) openMobileAccountSheet(); });
  await page2.waitForSelector('#mobileAccountMenu [data-action="headerAccountSignOut"]', { timeout: 5000 });
  await page2.locator('#mobileAccountMenu [data-action="headerAccountSignOut"]').click();
  await page2.waitForFunction(() => !!document.querySelector('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]')
    && /Sign in with Google/.test(document.getElementById('mobileAccountMenu').textContent), null, { timeout: 10000 });
  const afterSignOut = await page2.evaluate(() => ({
    user: localStorage.getItem('labu_account_user'),
    version: localStorage.getItem('labu_account_version'),
    dirty: localStorage.getItem('labu_account_dirty'),
    signedOut: localStorage.getItem('labu_account_signed_out'),
    text: document.getElementById('mobileAccountMenu').textContent,
  }));
  check('sign-out clears account session state and shows the Google sign-in card',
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
    mobileHidden: document.querySelector('.mobile-account-btn').classList.contains('is-hidden'),
    headerVisible: !document.getElementById('headerAccount').classList.contains('is-hidden'),
    menuText: document.getElementById('headerAccountMenu').textContent,
    mobileText: document.getElementById('mobileAccountMenu').textContent,
  }));
  check('cloud off hides the mobile account button and shows no Google sign-in',
    off.mobileHidden && off.headerVisible && !/Sign in with Google/.test(off.menuText)
      && !/Sign in with Google/.test(off.mobileText), JSON.stringify(off));
  check('desktop header menu keeps shortcuts when cloud is off',
    /Settings/.test(off.menuText) && /Playlists/.test(off.menuText), JSON.stringify(off));
  check('no account API calls are made when cloud is off', calls.length === callsBefore, calls.slice(callsBefore).join(', '));
  await page3.close();

  // 9. Desktop header account icon and menu --------------------------------
  const page4 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page4.on('pageerror', e => errors.push(e.message));
  await installMock(page4);
  await page4.addInitScript(() => { try { localStorage.setItem('labu-theme', 'dark'); } catch (e) {} });
  session = null;
  syncRow = null;
  await page4.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page4.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  await page4.waitForFunction(() => typeof accountLoading !== 'undefined' && accountLoading === false, null, { timeout: 10000 });
  await page4.waitForSelector('#headerAccount:not(.is-hidden) #headerAccountBtn', { timeout: 10000 });
  const headerSignedOut = await page4.evaluate(() => {
    const btn = document.getElementById('headerAccountBtn');
    const rect = btn.getBoundingClientRect();
    return {
      visible: rect.width > 0 && rect.height > 0,
      dotShown: getComputedStyle(document.getElementById('headerAccountDot')).display !== 'none',
      menuClosed: !document.getElementById('headerAccountMenu').classList.contains('open'),
      toolCount: document.querySelectorAll('.ns-tools .ns-tool').length,
    };
  });
  check('desktop header shows only the account icon when signed out',
    headerSignedOut.visible && !headerSignedOut.dotShown && headerSignedOut.menuClosed
      && headerSignedOut.toolCount === 1, JSON.stringify(headerSignedOut));
  await page4.locator('#headerAccountBtn').click();
  await page4.waitForSelector('#headerAccountMenu.open', { timeout: 5000 });
  const signedOutMenu = await page4.evaluate(() => ({
    text: document.getElementById('headerAccountMenu').innerText,
    expanded: document.getElementById('headerAccountBtn').getAttribute('aria-expanded'),
    hasGoogle: !!document.querySelector('#headerAccountMenu [data-action="headerAccountGoogleSignIn"]'),
    hasFavs: !!document.querySelector('#headerAccountMenu [data-action="headerOpenFavs"]'),
    hasHistory: !!document.querySelector('#headerAccountMenu [data-action="headerOpenHistory"]'),
    hasPlaylists: !!document.querySelector('#headerAccountMenu [data-action="headerOpenPlaylists"]'),
    hasSettings: !!document.querySelector('#headerAccountMenu [data-action="headerOpenSettings"]'),
    hasTheme: !!document.querySelector('#headerAccountMenu [data-action="headerToggleTheme"]'),
  }));
  check('header signed-out menu has Google sign-in, account note and app shortcuts',
    signedOutMenu.expanded === 'true' && signedOutMenu.hasGoogle && signedOutMenu.hasFavs
      && signedOutMenu.hasHistory && signedOutMenu.hasPlaylists && signedOutMenu.hasSettings && signedOutMenu.hasTheme
      && /Sign in with Google/.test(signedOutMenu.text)
      && /Sync your songs on every device/.test(signedOutMenu.text)
      && /Favourites/.test(signedOutMenu.text) && /History/.test(signedOutMenu.text)
      && /Playlists/.test(signedOutMenu.text) && /Settings/.test(signedOutMenu.text)
      && /Switch to light mode/.test(signedOutMenu.text),
    JSON.stringify(signedOutMenu));
  await page4.locator('#headerAccountMenu [data-action="headerToggleTheme"]').click();
  await page4.waitForFunction(() => document.documentElement.getAttribute('data-theme') === 'light'
    && localStorage.getItem('labu-theme') === 'light'
    && /Switch to dark mode/.test(document.getElementById('headerAccountMenu').innerText), null, { timeout: 10000 });
  const afterMenuTheme = await page4.evaluate(() => ({
    theme: document.documentElement.getAttribute('data-theme'),
    stored: localStorage.getItem('labu-theme'),
    menuOpen: document.getElementById('headerAccountMenu').classList.contains('open'),
  }));
  check('theme option in the header menu switches mode and updates its label',
    afterMenuTheme.theme === 'light' && afterMenuTheme.stored === 'light' && afterMenuTheme.menuOpen,
    JSON.stringify(afterMenuTheme));
  const socialBeforeHeader = socialRequests.length;
  await page4.locator('#headerAccountMenu [data-action="headerAccountGoogleSignIn"]').click();
  await page4.waitForURL('https://accounts.google.com/mock-signin', { timeout: 10000 });
  check('header Google sign-in posts the same social request with account return URL',
    socialRequests.length === socialBeforeHeader + 1
      && /\/\?account=1$/.test(socialRequests[socialRequests.length - 1].callbackURL || ''),
    JSON.stringify(socialRequests[socialRequests.length - 1]));
  await page4.close();

  const page5 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page5.on('pageerror', e => errors.push(e.message));
  await installMock(page5);
  session = { id: 'u_google_1', name: 'Ada Test', email: 'ada@example.com' };
  syncRow = { version: 9, data: { ...remoteBase, favorites: [firstId], theme: 'dark' }, updatedAt: Date.now() };
  await page5.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page5.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  await page5.waitForFunction(() => document.getElementById('headerAccount')?.classList.contains('is-signed-in'), null, { timeout: 10000 });
  const headerSignedIn = await page5.evaluate(() => ({
    dotShown: getComputedStyle(document.getElementById('headerAccountDot')).display !== 'none',
    title: document.getElementById('headerAccountBtn').getAttribute('title'),
    mobileHidden: (() => { const r = document.getElementById('headerAccountBtn').getBoundingClientRect(); return r.width === 0; })(),
  }));
  check('desktop header account icon shows a status dot and account title when signed in',
    !headerSignedIn.mobileHidden && headerSignedIn.dotShown && headerSignedIn.title === 'ada@example.com',
    JSON.stringify(headerSignedIn));
  await page5.locator('#headerAccountBtn').click();
  await page5.waitForSelector('#headerAccountMenu.open', { timeout: 5000 });
  await page5.waitForFunction(() => /Synced/.test(document.getElementById('headerAccountMenu').innerText), null, { timeout: 10000 });
  const signedInMenu = await page5.evaluate(() => ({
    text: document.getElementById('headerAccountMenu').innerText,
    expanded: document.getElementById('headerAccountBtn').getAttribute('aria-expanded'),
    hasSync: !!document.querySelector('#headerAccountMenu [data-action="headerAccountSyncNow"]'),
    hasSignOut: !!document.querySelector('#headerAccountMenu [data-action="headerAccountSignOut"]'),
    hasFavs: !!document.querySelector('#headerAccountMenu [data-action="headerOpenFavs"]'),
    hasHistory: !!document.querySelector('#headerAccountMenu [data-action="headerOpenHistory"]'),
    hasPlaylists: !!document.querySelector('#headerAccountMenu [data-action="headerOpenPlaylists"]'),
    hasSettings: !!document.querySelector('#headerAccountMenu [data-action="headerOpenSettings"]'),
    hasTheme: !!document.querySelector('#headerAccountMenu [data-action="headerToggleTheme"]'),
  }));
  check('header signed-in menu shows account, sync actions and app shortcuts',
    signedInMenu.hasSync && signedInMenu.hasSignOut && signedInMenu.hasFavs && signedInMenu.hasHistory
      && signedInMenu.hasPlaylists && signedInMenu.hasSettings && signedInMenu.hasTheme
      && /Ada Test/.test(signedInMenu.text) && /ada@example\.com/.test(signedInMenu.text)
      && /Synced/.test(signedInMenu.text) && /Sign out/.test(signedInMenu.text)
      && /Favourites/.test(signedInMenu.text) && /History/.test(signedInMenu.text)
      && /Playlists/.test(signedInMenu.text) && /Settings/.test(signedInMenu.text)
      && /Switch to light mode/.test(signedInMenu.text),
    JSON.stringify(signedInMenu));
  await page5.locator('#headerAccountMenu [data-action="headerOpenSettings"]').click();
  await page5.waitForSelector('#settingsView.active', { timeout: 10000 });
  const afterHeaderSettings = await page5.evaluate(() => ({
    menuClosed: !document.getElementById('headerAccountMenu').classList.contains('open'),
    expanded: document.getElementById('headerAccountBtn').getAttribute('aria-expanded'),
  }));
  check('Settings in the header menu opens Settings and closes the menu',
    afterHeaderSettings.menuClosed && afterHeaderSettings.expanded === 'false', JSON.stringify(afterHeaderSettings));
  await page5.locator('#headerAccountBtn').click();
  await page5.waitForSelector('#headerAccountMenu.open', { timeout: 5000 });
  const signOutsBefore = signOutCalls;
  await page5.locator('#headerAccountMenu [data-action="headerAccountSignOut"]').click();
  await page5.waitForFunction(() => !document.getElementById('headerAccount').classList.contains('is-signed-in')
    && !document.getElementById('headerAccountMenu').classList.contains('open'), null, { timeout: 10000 });
  const afterHeaderSignOut = await page5.evaluate(() => ({
    menuClosed: !document.getElementById('headerAccountMenu').classList.contains('open'),
    signedOut: localStorage.getItem('labu_account_signed_out'),
    favs: JSON.parse(localStorage.getItem('labu_favs') || '[]'),
  }));
  check('Sign out in the header menu ends the session, closes the menu and keeps local data',
    signOutCalls === signOutsBefore + 1 && afterHeaderSignOut.menuClosed
      && afterHeaderSignOut.signedOut === '1' && afterHeaderSignOut.favs.includes(firstId),
    JSON.stringify(afterHeaderSignOut));
  await page5.close();

  // 10. Slide Studio events sync -------------------------------------------
  session = { id: 'u_google_1', name: 'Ada Test', email: 'ada@example.com' };
  const remoteStudio = {
    activeId: 'ev_remote',
    events: [{ id: 'ev_remote', name: 'Remote Service', songs: [] }],
  };
  const studioRemoteData = { ...remoteBase, favorites: [firstId], theme: 'light', studio: remoteStudio };
  syncRow = { version: 30, data: studioRemoteData, updatedAt: Date.now() };
  const page6 = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  page6.on('pageerror', e => errors.push(e.message));
  await installMock(page6);
  await page6.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page6.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  await page6.waitForFunction(() => localStorage.getItem('labu_account_version') === '31', null, { timeout: 15000 });
  const studioLink = await page6.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('labu-studio-v2') || 'null');
    const exported = window.LabuStudio.exportData();
    return { store, exported, names: store ? store.events.map(e => e.name) : [] };
  });
  const studioPush = syncPosts[syncPosts.length - 1];
  check('first link merges remote studio events with local ones and pushes them',
    studioLink.names.includes('Remote Service') && studioLink.names.includes('Sunday Service')
      && studioLink.exported.events.length === 2
      && studioPush && studioPush.baseVersion === 30 && studioPush.data.studio
      && studioPush.data.studio.events.some(e => e.name === 'Remote Service'),
    JSON.stringify({ names: studioLink.names, base: studioPush && studioPush.baseVersion }));

  await page6.evaluate(() => window.LabuStudio.open(false));
  await page6.waitForSelector('.st-app');
  await page6.waitForSelector('#stEventList .st-ev');
  await page6.locator('[data-st-act="event-new"]').click();
  await page6.waitForSelector('#stEventList .st-event-edit-input');
  await page6.locator('#stEventList .st-event-edit-input').fill('Youth Night');
  await page6.locator('#stEventList .st-event-edit-input').press('Enter');
  await page6.waitForFunction(() => localStorage.getItem('labu_account_version') === '32', null, { timeout: 15000 });
  const studioLocalPush = syncPosts[syncPosts.length - 1];
  check('a studio event change pushes through the account sync', studioLocalPush
    && studioLocalPush.baseVersion === 31
    && studioLocalPush.data.studio.events.some(e => e.name === 'Youth Night'),
    JSON.stringify(studioLocalPush && studioLocalPush.data.studio));

  syncRow = {
    version: 33,
    data: { ...studioRemoteData, studio: { activeId: 'ev_remote', events: [
      { id: 'ev_remote', name: 'Remote Service', songs: [] },
      { id: 'ev_pulled', name: 'Pulled Event', songs: [] },
    ] } },
    updatedAt: Date.now() + 1000,
  };
  await page6.evaluate(() => accountSyncNow());
  await page6.waitForFunction(() => localStorage.getItem('labu_account_version') === '33', null, { timeout: 15000 });
  const studioPulled = await page6.evaluate(() => {
    const store = JSON.parse(localStorage.getItem('labu-studio-v2') || 'null');
    return { names: store ? store.events.map(e => e.name) : [], list: document.getElementById('stEventList')?.innerText || '' };
  });
  check('a remote studio change pulls live into storage and the open events list',
    studioPulled.names.includes('Pulled Event') && studioPulled.names.includes('Remote Service')
      && /Pulled Event/.test(studioPulled.list), JSON.stringify(studioPulled));
  await page6.close();

  const pageMobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await installMock(pageMobile);
  await pageMobile.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await pageMobile.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  const headerMobile = await pageMobile.evaluate(() => {
    const r = document.getElementById('headerAccountBtn').getBoundingClientRect();
    return { width: r.width, height: r.height };
  });
  check('header account icon stays hidden on mobile widths', headerMobile.width === 0 && headerMobile.height === 0,
    JSON.stringify(headerMobile));
  await pageMobile.close();

  // 11. Native Android account entry and Google sign-in ---------------------
  const nativePage = await browser.newPage({ viewport: { width: 390, height: 844 } });
  nativePage.on('pageerror', e => errors.push(e.message));
  await installMock(nativePage);
  await installNativeMock(nativePage);
  session = null;
  syncRow = null;
  const nativePostsBefore = syncPosts.length;
  await nativePage.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await nativePage.waitForFunction(() => typeof songsReady !== 'undefined' && songsReady === true, null, { timeout: 30000 });
  await nativePage.waitForSelector('.mobile-account-btn:not(.is-hidden)', { timeout: 10000 });
  const nativeEntry = await nativePage.evaluate(() => ({
    nativeClass: document.body.classList.contains('app-native'),
    headerHidden: (() => { const r = document.getElementById('headerAccountBtn').getBoundingClientRect(); return r.width === 0 && r.height === 0; })(),
  }));
  check('native app shows the mobile account entry and hides the desktop header icon on phones',
    nativeEntry.nativeClass && nativeEntry.headerHidden, JSON.stringify(nativeEntry));
  await nativePage.locator('.mobile-account-btn').click();
  await nativePage.waitForSelector('#mobileAccountSheet.open #mobileAccountMenu [data-action="headerAccountGoogleSignIn"]', { timeout: 10000 });
  await nativePage.evaluate(() => { window.__nativeCancel = true; });
  await nativePage.locator('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]').click();
  await nativePage.waitForFunction(() => document.getElementById('mobileAccountSheet').classList.contains('open')
    && !accountLoading && accountError === '', null, { timeout: 10000 });
  const afterCancel = await nativePage.evaluate(() => ({
    logins: window.__nativeLogins.length, signedIn: accountSignedIn,
    hasButton: !!document.querySelector('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]'),
    error: accountError,
  }));
  check('cancelling native Google sign-in keeps the account signed out without an error',
    afterCancel.logins === 1 && !afterCancel.signedIn && afterCancel.hasButton && afterCancel.error === '',
    JSON.stringify(afterCancel));
  await nativePage.evaluate(() => { window.__nativeCancel = false; });
  await nativePage.locator('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]').click();
  await nativePage.waitForFunction(() => accountSignedIn === true
    && /native@example\.com/.test(document.getElementById('mobileAccountMenu').textContent)
    && /Synced/.test(document.getElementById('mobileAccountMenu').textContent), null, { timeout: 15000 });
  const nativeSignedIn = await nativePage.evaluate(() => ({
    init: window.__nativeInit,
    logins: window.__nativeLogins.length,
    signedIn: accountSignedIn,
    name: document.querySelector('#mobileAccountMenu .header-account-name')?.textContent || '',
    email: document.querySelector('#mobileAccountMenu .header-account-email')?.textContent || '',
    sheetOpen: document.getElementById('mobileAccountSheet').classList.contains('open'),
    version: localStorage.getItem('labu_account_version'),
  }));
  check('native Google sign-in initializes the plugin with the web client ID',
    nativeSignedIn.init && nativeSignedIn.init.google
      && nativeSignedIn.init.google.webClientId === 'mock-web-client-id.apps.googleusercontent.com'
      && nativeSignedIn.init.google.skipAuthOnlyAuthorizationAfterSignIn === true,
    JSON.stringify(nativeSignedIn.init));
  check('native Google sign-in signs in with the synced account',
    nativeSignedIn.logins === 2 && nativeSignedIn.signedIn
      && nativeSignedIn.name === 'Native User' && nativeSignedIn.email === 'native@example.com'
      && nativeSignedIn.sheetOpen && nativeSignedIn.version === '1',
    JSON.stringify(nativeSignedIn));
  check('native sign-in posts the ID token to the auth endpoint and pushes local data',
    socialRequests.length > 0 && socialRequests[socialRequests.length - 1].idToken
      && socialRequests[socialRequests.length - 1].idToken.token === 'mock.google.idtoken'
      && syncPosts.length > nativePostsBefore,
    JSON.stringify(socialRequests[socialRequests.length - 1]));
  await nativePage.setViewportSize({ width: 1280, height: 900 });
  await nativePage.waitForFunction(() => { const r = document.getElementById('headerAccountBtn').getBoundingClientRect(); return r.width > 0 && r.height > 0; }, null, { timeout: 10000 });
  const nativeWideTitle = await nativePage.evaluate(() => document.getElementById('headerAccountBtn').getAttribute('title'));
  check('native app at desktop width shows the header account entry', nativeWideTitle === 'native@example.com', String(nativeWideTitle));
  await nativePage.setViewportSize({ width: 390, height: 844 });
  await nativePage.evaluate(() => openMobileAccountSheet());
  await nativePage.waitForSelector('#mobileAccountMenu [data-action="headerAccountSignOut"]', { timeout: 5000 });
  const nativeSignOutsBefore = signOutCalls;
  await nativePage.locator('#mobileAccountMenu [data-action="headerAccountSignOut"]').click();
  await nativePage.waitForFunction(() => !!document.querySelector('#mobileAccountMenu [data-action="headerAccountGoogleSignIn"]'), null, { timeout: 10000 });
  const nativeOut = await nativePage.evaluate(() => ({ logoutCalls: window.__nativeLogouts, signedIn: accountSignedIn }));
  check('native sign-out ends the session and clears the Google credential',
    nativeOut.logoutCalls === 1 && !nativeOut.signedIn && signOutCalls === nativeSignOutsBefore + 1,
    JSON.stringify({ ...nativeOut, signOutCalls }));
  await nativePage.close();

  check('no page errors occurred', errors.length === 0, errors.join(' | '));
} finally {
  await browser.close();
  server.close();
}

if (failed) process.exit(1);
console.log('All account sync checks passed.');
