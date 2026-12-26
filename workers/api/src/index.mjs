import { env } from 'cloudflare:workers';
import { getMigrations } from 'better-auth/db/migration';
import { auth, googleAuthEnabled, googleWebClientId } from './auth.mjs';
import { baseRev, canonical, changedSince, payloadTarget, publishedChartFrom, publishedSongFrom, sha256Text, staleProposals } from './revisions.mjs';
import { clientNetwork } from './network.mjs';

const KINDS = new Set(['song', 'struct', 'chord']);
const OWNER_EMAIL = 'minatolun@gmail.com';
// Username-only admins still need an address row for Better Auth. This private
// domain is never shown or accepted as a login address.
const USERNAME_EMAIL_DOMAIN = 'admins.labu.local';
const USERNAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
const USER_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const LOGIN_ATTEMPTS_PER_MINUTE = 10;
const MAX_PAYLOAD_BYTES = 200_000;
const MAX_JSON_BYTES = 250_000;
const MAX_SYNC_JSON_BYTES = 600_000;
const MAX_SYNC_DATA_CHARS = 500_000;
const MAX_PENDING = 1_000;
const MAX_PENDING_PER_IP = 25;
const MAX_BATCH_IDS = 100;
const PROPOSALS_PER_MINUTE = 20;
const SAFE_ID = /^[A-Za-z0-9&_.-]{1,160}$/;
const UNSAFE_ID = new Set([...Object.getOwnPropertyNames(Object.prototype), 'prototype']);
const SOLFA_SRC = /^assets\/solfa\/[A-Za-z0-9._-]+\.(?:avif|png|jpe?g|webp)$/;
const STRUCT_OPS = new Set(['addGroup', 'addBook', 'renameGroup', 'renameBook', 'deleteBook', 'deleteGroup']);
const SONG_OPS = new Set(['update', 'delete']);
const VERSE_TYPES = new Set(['v', 'c', 'b', 'p', 'pc']);
let lastRateCleanup = 0;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function allowedOrigins() {
  return new Set(
    String(env.CORS_ORIGINS || '')
      .split(',')
      .map(origin => origin.trim())
      .filter(Boolean),
  );
}

function corsHeaders(request) {
  const origin = request.headers.get('Origin');
  const headers = new Headers();
  if (origin && allowedOrigins().has(origin)) {
    headers.set('Access-Control-Allow-Origin', origin);
    headers.set('Access-Control-Allow-Credentials', 'true');
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function withCors(response, request) {
  const headers = new Headers(response.headers);
  for (const [key, value] of corsHeaders(request)) headers.set(key, value);
  if (!headers.has('Cache-Control') && request.url.includes('/api/')) {
    headers.set('Cache-Control', 'no-store');
  }
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extra,
    },
  });
}

function preflight(request) {
  const headers = corsHeaders(request);
  headers.set('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
  headers.set('Access-Control-Allow-Headers', 'Content-Type, X-Setup-Token');
  headers.set('Access-Control-Max-Age', '600');
  return new Response(null, { status: 204, headers });
}

async function readJson(request, maxBytes = MAX_JSON_BYTES) {
  // Only the app's own fetch calls this, and they always send JSON. Refusing
  // other types also removes the form/text-plain shape a cross-site page can
  // send without a CORS preflight.
  const type = (request.headers.get('Content-Type') || '').toLowerCase();
  if (request.body && !type.includes('json')) {
    throw new HttpError(415, 'expected a JSON body');
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, 'request body is too large');
  }

  let raw = '';
  if (request.body) {
    const reader = request.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw new HttpError(413, 'request body is too large');
      }
      raw += decoder.decode(value, { stream: true });
    }
    raw += decoder.decode();
  }

  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new HttpError(400, 'invalid JSON body');
  }
}

function isSafeId(value) {
  return typeof value === 'string' && SAFE_ID.test(value) && !UNSAFE_ID.has(value);
}

function requireObject(value, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(400, field + ' must be an object');
  }
  return value;
}

function requireId(value, field) {
  if (!isSafeId(value)) throw new HttpError(400, field + ' must be a safe ID');
  return value;
}

function validateSong(song, op) {
  requireObject(song, 'payload.song');
  requireId(song.id, 'payload.song.id');
  if (op === 'delete') return;

  if (typeof song.title !== 'string' || !song.title.trim() || song.title.length > 500) {
    throw new HttpError(400, 'payload.song.title must be a non-empty string');
  }
  for (const field of ['author', 'number', 'key', 'solfa', 'solfa2']) {
    if (song[field] != null && typeof song[field] !== 'string'
      && !(field === 'number' && typeof song[field] === 'number')) {
      throw new HttpError(400, 'payload.song.' + field + ' must be a string');
    }
  }
  for (const field of ['solfa', 'solfa2']) {
    if (song[field] && !SOLFA_SRC.test(song[field])) {
      throw new HttpError(400, 'payload.song.' + field + ' must be a local solfa asset');
    }
  }
  if (!Array.isArray(song.verses) || song.verses.length > 200) {
    throw new HttpError(400, 'payload.song.verses must be an array');
  }
  for (const verse of song.verses) {
    requireObject(verse, 'payload.song.verses[]');
    if (verse.type != null && !VERSE_TYPES.has(verse.type)) {
      throw new HttpError(400, 'payload.song.verses[].type is not supported');
    }
    if (!Array.isArray(verse.lines) || verse.lines.length > 100
      || !verse.lines.every(line => typeof line === 'string' && line.length <= 5000)) {
      throw new HttpError(400, 'payload.song.verses[].lines must be an array of strings');
    }
  }
}

const MAX_STRUCT_NAME = 200;
const MAX_STRUCT_DESC = 2000;
const MAX_STRUCT_ICON = 100;
const MAX_CHART_VERSES = 200;
const MAX_CHART_LINES = 200;
const MAX_CHART_SPECS = 200;
const MAX_CHART_CHORDS = 500;

function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function requireStructText(value, field, max, required = false) {
  if (value == null) {
    if (required) throw new HttpError(400, field + ' is required');
    return;
  }
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) {
    throw new HttpError(400, field + (required ? ' must be a non-empty string' : ' must be a string') + ' up to ' + max + ' characters');
  }
}

function requireStructFields(song, op, prefix = 'payload.song') {
  const nameRequired = op === 'addGroup' || op === 'addBook' || op === 'renameGroup' || op === 'renameBook';
  requireStructText(song.name, prefix + '.name', MAX_STRUCT_NAME, nameRequired);
  requireStructText(song.desc, prefix + '.desc', MAX_STRUCT_DESC);
  requireStructText(song.icon, prefix + '.icon', MAX_STRUCT_ICON);
}

function isChordSpec(value) {
  if (!isPlainObject(value)) return false;
  if (typeof value.ch !== 'string' || !value.ch.trim() || value.ch.length > 24) return false;
  if (value.at == null) return Number.isInteger(value.pos) && value.pos >= 0 && value.pos <= 100000;
  return typeof value.at === 'number' && Number.isFinite(value.at);
}

function isChordLine(value) {
  return Array.isArray(value) && value.length <= MAX_CHART_SPECS && value.every(isChordSpec);
}

function validateChart(chart) {
  requireObject(chart, 'payload.chart');
  if (!Array.isArray(chart.lines) || chart.lines.length > MAX_CHART_LINES || !chart.lines.every(isChordLine)) {
    throw new HttpError(400, 'payload.chart.lines must be an array of chord lines');
  }
  if (chart.verseLines != null && (!Array.isArray(chart.verseLines) || chart.verseLines.length > MAX_CHART_VERSES
    || !chart.verseLines.every(verse => Array.isArray(verse) && verse.length <= MAX_CHART_LINES && verse.every(isChordLine)))) {
    throw new HttpError(400, 'payload.chart.verseLines must be an array of chord lines per verse');
  }
  if (chart.chords != null && (!Array.isArray(chart.chords) || chart.chords.length > MAX_CHART_CHORDS
    || !chart.chords.every(name => name == null || (typeof name === 'string' && name.length <= 24)))) {
    throw new HttpError(400, 'payload.chart.chords must be an array of chord names');
  }
  if (chart.key != null && (typeof chart.key !== 'string' || chart.key.length > 32)) {
    throw new HttpError(400, 'payload.chart.key must be a string');
  }
  if (chart.verses != null && (typeof chart.verses !== 'number' || !Number.isFinite(chart.verses)
    || chart.verses < 0 || chart.verses > MAX_CHART_VERSES)) {
    throw new HttpError(400, 'payload.chart.verses must be a valid count');
  }
  return chart;
}

function validateEditPayload(kind, payload) {
  requireObject(payload, 'payload');
  if (kind === 'chord') {
    requireId(payload.id, 'payload.id');
    validateChart(payload.chart);
    return payload;
  }

  const op = payload.op;
  requireId(payload.id, 'payload.id');
  if (payload.from != null) requireId(payload.from, 'payload.from');

  if (kind === 'struct') {
    if (payload.cat !== null || !STRUCT_OPS.has(op)) {
      throw new HttpError(400, 'payload must be a supported structural edit');
    }
    requireObject(payload.song, 'payload.song');
    requireStructFields(payload.song, op);
    if (op === 'addGroup') {
      requireId(payload.song.id, 'payload.song.id');
      if (!Array.isArray(payload.song.books) || !payload.song.books.every(isSafeId)) {
        throw new HttpError(400, 'payload.song.books must contain safe IDs');
      }
      if (payload.song.bookDefs != null) {
        if (!Array.isArray(payload.song.bookDefs)) {
          throw new HttpError(400, 'payload.song.bookDefs must be an array');
        }
        for (const book of payload.song.bookDefs) {
          requireObject(book, 'payload.song.bookDefs[]');
          requireId(book.code, 'payload.song.bookDefs[].code');
          requireStructFields(book, 'addBook', 'payload.song.bookDefs[]');
        }
      }
    } else if (op === 'addBook') {
      requireId(payload.song.code, 'payload.song.code');
      requireId(payload.song.group, 'payload.song.group');
    }
    return payload;
  }

  if (!isSafeId(payload.cat) || !SONG_OPS.has(op)) {
    throw new HttpError(400, 'payload must be a supported song edit');
  }
  validateSong(payload.song, op);
  if (payload.song.id !== payload.id) {
    throw new HttpError(400, 'payload.song.id must match payload.id');
  }
  return payload;
}

function assertKind(kind) {
  if (!KINDS.has(kind)) throw new HttpError(400, 'kind must be song, struct, or chord');
  return kind;
}

function payloadText(payload) {
  if (!payload || typeof payload !== 'object') throw new HttpError(400, 'payload must be an object');
  let text;
  try {
    text = JSON.stringify(payload);
  } catch {
    throw new HttpError(400, 'payload must be JSON-serializable');
  }
  if (!text || new TextEncoder().encode(text).length >= MAX_PAYLOAD_BYTES) {
    throw new HttpError(413, 'payload must be smaller than 200 KB');
  }
  return text;
}

// Published-layer replay, revision fingerprints and staleness live in
// revisions.mjs so they can be unit tested without D1.
async function publishedRowsFor(target) {
  if (!target) return [];
  // Rows written before the `target` column existed carry NULL and may belong to
  // any song, so they are replayed too and filtered by the caller.
  const rows = await env.DB.prepare(`
    SELECT seq, kind, payload, target, published_at
    FROM published_edits
    WHERE target = ? OR target IS NULL
    ORDER BY seq ASC
  `).bind(target).all();
  return (rows.results || []).map(row => ({
    seq: Number(row.seq),
    kind: row.kind,
    payload: JSON.parse(row.payload),
    published_at: Number(row.published_at) || 0,
  }));
}

function truncate(value, max) {
  return String(value ?? '').slice(0, max);
}

function nowMs() {
  return Date.now();
}

function adminEmails() {
  return new Set(
    String(env.ADMIN_EMAILS || '')
      .split(',')
      .map(email => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

function isAdmin(user) {
  if (!user) return false;
  // ADMIN_EMAILS bootstraps the first account; additional admins are stored with
  // role='admin' in D1 so they do not need a Worker redeploy.
  return user.role === 'admin' || adminEmails().has(String(user.email || '').toLowerCase());
}

function isOwner(user) {
  return !!user && String(user.email || '').toLowerCase() === OWNER_EMAIL;
}

function parseUsername(value) {
  const username = String(value || '').trim();
  if (!username) return '';
  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(400, 'username must be 3-32 characters using letters, numbers, dot, dash or underscore');
  }
  return username;
}

function usernameEmail(username) {
  return username.toLowerCase() + '@' + USERNAME_EMAIL_DOMAIN;
}

function isPrivateEmail(email) {
  return String(email || '').toLowerCase().endsWith('@' + USERNAME_EMAIL_DOMAIN);
}

// The UI shows @username when an admin has one, otherwise the real email.
function displayLogin(user) {
  const username = String(user?.username || '').trim();
  if (username) return '@' + username;
  const email = String(user?.email || '');
  return isPrivateEmail(email) ? '@' + email.split('@')[0] : email;
}

function publicAdmin(user, viewerId) {
  const email = isPrivateEmail(user?.email) ? '' : String(user?.email || '');
  return {
    id: user?.id || '',
    name: user?.name || '',
    role: user?.role || 'user',
    username: user?.username || '',
    email: email,
    login: displayLogin(user),
    isOwner: isOwner(user),
    isSelf: !!viewerId && user?.id === viewerId,
  };
}

async function optionalSession(request) {
  try {
    return await auth.api.getSession({ headers: request.headers });
  } catch {
    return null;
  }
}

async function requireAdmin(request) {
  const session = await optionalSession(request);
  if (!session?.user) throw new HttpError(401, 'authentication required');
  if (!isAdmin(session.user)) throw new HttpError(403, 'admin access required');
  return session;
}

async function requireUser(request) {
  const session = await optionalSession(request);
  if (!session?.user) throw new HttpError(401, 'authentication required');
  return session;
}

async function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(a)),
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(b)),
  ]);
  const left = new Uint8Array(ha);
  const right = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0;
}

async function requireSetupToken(request) {
  const token = request.headers.get('x-setup-token');
  if (!env.SETUP_TOKEN || !(await safeEqual(token, env.SETUP_TOKEN))) {
    throw new HttpError(404, 'not found');
  }
}

async function consumeRateLimit(key, max = PROPOSALS_PER_MINUTE, message = 'too many submissions; try again in a minute') {
  const now = nowMs();
  const windowStart = Math.floor(now / 60_000) * 60_000;
  if (now - lastRateCleanup > 60 * 60 * 1000) {
    lastRateCleanup = now;
    await env.DB.prepare('DELETE FROM rate_limits WHERE window_start < ?')
      .bind(now - 24 * 60 * 60 * 1000).run();
  }
  const row = await env.DB.prepare(`
    INSERT INTO rate_limits (key, window_start, count)
    VALUES (?, ?, 1)
    ON CONFLICT(key) DO UPDATE SET
      count = CASE WHEN window_start = excluded.window_start THEN count + 1 ELSE 1 END,
      window_start = excluded.window_start
    RETURNING count
  `).bind(key, windowStart).first();
  if (!row || Number(row.count) > max) {
    throw new HttpError(429, message);
  }
}

async function getState() {
  const row = await env.DB.prepare(
    'SELECT version, updated_at FROM publish_state WHERE id = 1',
  ).first();
  return { version: Number(row?.version) || 0, updated_at: Number(row?.updated_at) || 0 };
}

async function handleState() {
  return json(await getState());
}

const LAYER_PAGE_SIZE = 200;
const LAYER_MAX_PAGE_SIZE = 1_000;

async function handlePublishedEdits(request) {
  const params = new URL(request.url).searchParams;
  const since = Number(params.get('since') || 0);
  const asked = Number(params.get('limit') || 0);
  // No `limit` means the whole layer, not one page: 1.5.85 clients ask for the
  // overlay in a single request and would silently keep only the first 200 rows,
  // then treat themselves as up to date. -1 is SQLite's "no limit".
  const limit = Number.isFinite(asked) && asked > 0
    ? Math.min(Math.floor(asked), LAYER_MAX_PAGE_SIZE)
    : -1;
  const rows = await env.DB.prepare(`
    SELECT seq, kind, payload, published_at
    FROM published_edits
    WHERE seq > ?
    ORDER BY seq ASC
    LIMIT ?
  `).bind(Number.isFinite(since) && since > 0 ? since : 0, limit).all();
  const edits = (rows.results || []).map(row => ({
    seq: Number(row.seq),
    kind: row.kind,
    payload: JSON.parse(row.payload),
    published_at: Number(row.published_at),
  }));
  return json(edits);
}

async function handleProposal(request) {
  const network = clientNetwork(request);
  await consumeRateLimit(`proposal:${network}`);
  const body = await readJson(request);
  const kind = assertKind(body.kind);
  const payload = validateEditPayload(kind, body.payload);
  const text = payloadText(payload);
  const hash = await sha256Text(kind + '\n' + canonical(payload));

  const existing = await env.DB.prepare(`
    SELECT id FROM proposals
    WHERE status = 'pending' AND kind = ? AND payload_hash = ?
    LIMIT 1
  `).bind(kind, hash).first();
  if (existing) return json({ id: Number(existing.id), duplicate: true });

  const pending = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending'",
  ).first();
  if (Number(pending?.n) >= MAX_PENDING) {
    throw new HttpError(429, 'review queue is full; try again later');
  }
  // Per-network cap so one script cannot occupy the shared queue.
  const mine = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM proposals WHERE status = 'pending' AND submitter_ip = ?",
  ).bind(network).first();
  if (Number(mine?.n) >= MAX_PENDING_PER_IP) {
    throw new HttpError(429, 'you already have several edits waiting for review; try again once they are reviewed');
  }

  const session = await optionalSession(request);
  const submitter = session?.user || null;
  const summary = truncate(body.summary, 300);
  const name = truncate(submitter?.name || submitter?.email || body.name, 120);
  const baseVersion = Number.isInteger(Number(body.baseVersion)) ? Number(body.baseVersion) : 0;
  const createdAt = nowMs();
  const target = payloadTarget(kind, payload);
  // Fingerprint the published revision this proposal was written against. An
  // approval recomputes it, so an outdated proposal is refused instead of
  // silently overwriting whatever landed in the meantime.
  const revision = await baseRev(kind, payload, await publishedRowsFor(target));

  const result = await env.DB.prepare(`
    INSERT OR IGNORE INTO proposals
      (kind, payload, payload_hash, summary, status, base_version, submitter_user_id, submitter_name, created_at, target, base_rev, submitter_ip)
    VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?)
  `).bind(kind, text, hash, summary, baseVersion, submitter?.id || null, name, createdAt, target, revision, network).run();

  if (Number(result.meta?.changes) === 1) {
    return json({ id: Number(result.meta.last_row_id), duplicate: false }, 201);
  }

  const raced = await env.DB.prepare(`
    SELECT id FROM proposals
    WHERE status = 'pending' AND kind = ? AND payload_hash = ?
    LIMIT 1
  `).bind(kind, hash).first();
  if (!raced) throw new HttpError(409, 'proposal could not be queued');
  return json({ id: Number(raced.id), duplicate: true });
}

// ── normal-user account sync ──
// Each signed-in user has one private snapshot. Writes are versioned so two
// devices cannot silently overwrite each other; the client resolves a 409.
function checkStudioSlide(slide) {
  requireObject(slide, 'data.studio slide');
  if (!isSafeId(slide.uid)) throw new HttpError(400, 'slide uid is invalid');
  if (slide.kind === 'title') {
    if (slide.type !== 'title') throw new HttpError(400, 'slide type is invalid');
    if (typeof slide.title !== 'string' || slide.title.length > 500) throw new HttpError(400, 'slide title is invalid');
    if (typeof slide.subtitle !== 'string' || slide.subtitle.length > 500) throw new HttpError(400, 'slide subtitle is invalid');
    if (!Array.isArray(slide.lines) || slide.lines.length !== 0) throw new HttpError(400, 'slide lines are invalid');
    return;
  }
  if (slide.kind !== 'stanza' || !VERSE_TYPES.has(slide.type)) throw new HttpError(400, 'slide kind is invalid');
  if (typeof slide.label !== 'string' || slide.label.length > 200) throw new HttpError(400, 'slide label is invalid');
  if (typeof slide.verse !== 'number' || !Number.isInteger(slide.verse) || slide.verse < 0 || slide.verse > 99) {
    throw new HttpError(400, 'slide verse is invalid');
  }
  if (!Array.isArray(slide.lines) || slide.lines.length > 400 ||
      !slide.lines.every(x => typeof x === 'string' && x.length <= 2000)) {
    throw new HttpError(400, 'slide lines are invalid');
  }
}
function checkStudioData(studio) {
  requireObject(studio, 'data.studio');
  if (studio.activeId != null && studio.activeId !== '' && !isSafeId(studio.activeId)) {
    throw new HttpError(400, 'data.studio.activeId is invalid');
  }
  if (!Array.isArray(studio.events) || studio.events.length > 100) {
    throw new HttpError(400, 'data.studio.events must be a list');
  }
  for (const ev of studio.events) {
    requireObject(ev, 'data.studio event');
    if (!isSafeId(ev.id)) throw new HttpError(400, 'event id is invalid');
    if (typeof ev.name !== 'string' || ev.name.length > 120) throw new HttpError(400, 'event name is invalid');
    if (!Array.isArray(ev.songs) || ev.songs.length > 300) throw new HttpError(400, 'event songs must be a list');
    for (const song of ev.songs) {
      requireObject(song, 'data.studio song');
      if (!isSafeId(song.uid)) throw new HttpError(400, 'song uid is invalid');
      if (typeof song.songId !== 'string' || song.songId.length > 200) throw new HttpError(400, 'song id is invalid');
      if (typeof song.title !== 'string' || song.title.length > 500) throw new HttpError(400, 'song title is invalid');
      if (typeof song.bookLabel !== 'string' || song.bookLabel.length > 200) throw new HttpError(400, 'song book label is invalid');
      if (!Array.isArray(song.slides) || song.slides.length > 400) throw new HttpError(400, 'song slides must be a list');
      for (const slide of song.slides) checkStudioSlide(slide);
    }
  }
}
function normalizeSyncData(value) {
  requireObject(value, 'data');
  if (value.app !== 'khristian-labu') throw new HttpError(400, 'data.app must be khristian-labu');
  const stringList = (list, field, max = 5000, maxLen = 200) => {
    if (list == null) return;
    if (!Array.isArray(list) || list.length > max || !list.every(x => typeof x === 'string' && x.length <= maxLen)) {
      throw new HttpError(400, field + ' must be a list of short strings');
    }
  };
  if (!Array.isArray(value.favorites)) throw new HttpError(400, 'data.favorites must be a list');
  stringList(value.favorites, 'data.favorites');
  stringList(value.recents, 'data.recents', 200);
  stringList(value.searchHistory, 'data.searchHistory', 100);
  stringList(value.disabledGroups, 'data.disabledGroups', 200);
  if (value.openHistory != null) {
    if (!Array.isArray(value.openHistory) || value.openHistory.length > 2000 ||
        !value.openHistory.every(x => x && typeof x === 'object' && !Array.isArray(x) &&
          typeof x.id === 'string' && x.id.length <= 200 && (x.t == null || Number.isFinite(Number(x.t))))) {
      throw new HttpError(400, 'data.openHistory is invalid');
    }
  }
  if (value.playlists != null) {
    if (!Array.isArray(value.playlists) || value.playlists.length > 500 ||
        !value.playlists.every(p => p && typeof p === 'object' && !Array.isArray(p) &&
          isSafeId(p.id) && typeof p.name === 'string' && p.name.length <= 500 &&
          Array.isArray(p.songs) && p.songs.length <= 5000 &&
          p.songs.every(id => typeof id === 'string' && id.length <= 200))) {
      throw new HttpError(400, 'data.playlists is invalid');
    }
  }
  if (value.edits != null) {
    if (!Array.isArray(value.edits) || value.edits.length > 5000 ||
        !value.edits.every(e => e && typeof e === 'object' && !Array.isArray(e) && isSafeId(e.id) && typeof e.op === 'string')) {
      throw new HttpError(400, 'data.edits is invalid');
    }
  }
  if (value.chordCharts != null) {
    if (!value.chordCharts || typeof value.chordCharts !== 'object' || Array.isArray(value.chordCharts)) {
      throw new HttpError(400, 'data.chordCharts must be an object');
    }
    const entries = Object.entries(value.chordCharts);
    if (entries.length > 2000) throw new HttpError(400, 'data.chordCharts has too many entries');
    for (const [id, chart] of entries) {
      if (!isSafeId(id)) throw new HttpError(400, 'data.chordCharts key must be a safe ID');
      validateChart(chart);
    }
  }
  if (value.theme != null && !['light', 'dark', 'system'].includes(value.theme)) {
    throw new HttpError(400, 'data.theme is invalid');
  }
  if (value.readerFont != null) {
    const n = Number(value.readerFont);
    if (!Number.isFinite(n) || n < 14 || n > 30) throw new HttpError(400, 'data.readerFont is invalid');
  }
  if (value.readerLH != null) {
    const n = Number(value.readerLH);
    if (!Number.isFinite(n) || n < 1 || n > 3) throw new HttpError(400, 'data.readerLH is invalid');
  }
  if (value.readerFamily != null && (typeof value.readerFamily !== 'string' || !/^[a-z]{1,40}$/.test(value.readerFamily))) {
    throw new HttpError(400, 'data.readerFamily is invalid');
  }
  if (value.accent != null && (typeof value.accent !== 'string' || !/^[a-z]{1,40}$/.test(value.accent))) {
    throw new HttpError(400, 'data.accent is invalid');
  }
  if (value.studio != null) checkStudioData(value.studio);
  return value;
}

async function handleAccountConfig() {
  return json({
    google: googleAuthEnabled,
    sync: true,
    googleClientId: googleAuthEnabled ? googleWebClientId : '',
  });
}

async function handleAccountSyncGet(request) {
  const session = await requireUser(request);
  const url = new URL(request.url);
  const known = url.searchParams.has('version') ? Number(url.searchParams.get('version')) : -1;
  const meta = await env.DB.prepare(
    'SELECT version, updated_at FROM user_sync WHERE user_id = ? LIMIT 1',
  ).bind(session.user.id).first();
  if (!meta) return json({ version: 0, data: null, updatedAt: null });
  const version = Number(meta.version) || 0;
  // Polling clients know their version: if nothing changed, answer small.
  if (Number.isFinite(known) && known === version) {
    return json({ version, data: null, updatedAt: Number(meta.updated_at) || null, unchanged: true });
  }
  const row = await env.DB.prepare(
    'SELECT data FROM user_sync WHERE user_id = ? LIMIT 1',
  ).bind(session.user.id).first();
  let data = null;
  try { data = row ? JSON.parse(row.data) : null; } catch { data = null; }
  return json({
    version,
    data,
    updatedAt: Number(meta.updated_at) || null,
  });
}

async function handleAccountSyncSave(request) {
  const session = await requireUser(request);
  const userId = session.user.id;
  await consumeRateLimit('sync:' + userId, 120, 'too many sync updates; try again in a minute');
  const body = await readJson(request, MAX_SYNC_JSON_BYTES);
  const data = normalizeSyncData(body.data);
  const text = JSON.stringify(data);
  if (text.length > MAX_SYNC_DATA_CHARS) throw new HttpError(413, 'sync data is too large');
  const baseVersion = Number.isInteger(Number(body.baseVersion)) && Number(body.baseVersion) >= 0
    ? Number(body.baseVersion) : 0;
  const now = nowMs();
  let existing = await env.DB.prepare(
    'SELECT version, updated_at FROM user_sync WHERE user_id = ? LIMIT 1',
  ).bind(userId).first();

  const conflict = async () => {
    const row = await env.DB.prepare(
      'SELECT data, version, updated_at FROM user_sync WHERE user_id = ? LIMIT 1',
    ).bind(userId).first();
    let current = null;
    try { current = row ? JSON.parse(row.data) : null; } catch { current = null; }
    return json({
      error: 'sync conflict',
      version: Number(row?.version) || 0,
      data: current,
      updatedAt: Number(row?.updated_at) || null,
    }, 409);
  };

  if (!existing) {
    const inserted = await env.DB.prepare(
      'INSERT OR IGNORE INTO user_sync (user_id, data, version, updated_at) VALUES (?, ?, 1, ?)',
    ).bind(userId, text, now).run();
    if (Number(inserted.meta?.changes) === 1) return json({ version: 1, updatedAt: now });
    existing = await env.DB.prepare(
      'SELECT version, updated_at FROM user_sync WHERE user_id = ? LIMIT 1',
    ).bind(userId).first();
    if (!existing) throw new HttpError(409, 'sync could not be saved');
  }

  if (Number(existing.version) !== baseVersion) return conflict();
  const next = Number(existing.version) + 1;
  const updated = await env.DB.prepare(
    'UPDATE user_sync SET data = ?, version = ?, updated_at = ? WHERE user_id = ? AND version = ?',
  ).bind(text, next, now, userId, Number(existing.version)).run();
  if (Number(updated.meta?.changes) !== 1) {
    const raced = await env.DB.prepare(
      'SELECT version FROM user_sync WHERE user_id = ? LIMIT 1',
    ).bind(userId).first();
    if (!raced) throw new HttpError(409, 'sync could not be saved');
    return conflict();
  }
  return json({ version: next, updatedAt: now });
}

const PROPOSAL_STATUSES = new Set(['pending', 'approved', 'rejected', 'all']);

// Shaped for the review UI: the raw patch plus who/when/which revision.
function adminProposal(row) {
  if (!row) return null;
  let payload = null;
  try { payload = JSON.parse(row.payload); } catch { payload = null; }
  return {
    id: Number(row.id),
    kind: row.kind,
    status: row.status,
    payload,
    summary: row.summary || '',
    submitter_name: row.submitter_name || '',
    created_at: Number(row.created_at),
    reviewed_at: row.reviewed_at == null ? null : Number(row.reviewed_at),
    reviewed_by_name: row.reviewed_by_name || '',
    note: row.note || '',
    base_rev: row.base_rev == null ? null : String(row.base_rev),
    base_version: Number(row.base_version) || 0,
    target: row.target || (payload ? payloadTarget(row.kind, payload) : ''),
  };
}

// GET /api/admin/proposals?status=pending&song=<id>&limit=100
// Defaults to the pending queue, which is what older clients expect (an array).
async function handleAdminProposals(request) {
  await requireAdmin(request);
  const url = new URL(request.url);
  const status = String(url.searchParams.get('status') || 'pending');
  if (!PROPOSAL_STATUSES.has(status)) throw new HttpError(400, 'status must be pending, approved, rejected or all');
  const song = url.searchParams.get('song');
  if (song != null && !isSafeId(song)) throw new HttpError(400, 'song must be a safe ID');
  const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 100));
  const order = status === 'pending' ? 'created_at ASC' : 'created_at DESC';

  const clauses = [];
  const binds = [];
  if (status !== 'all') { clauses.push('status = ?'); binds.push(status); }
  if (song) { clauses.push('target = ?'); binds.push(song); }
  const where = clauses.length ? 'WHERE ' + clauses.join(' AND ') : '';
  const rows = await env.DB.prepare(`
    SELECT id, kind, payload, summary, submitter_name, created_at, status,
           reviewed_at, reviewed_by_name, note, base_rev, base_version, target
    FROM proposals
    ${where}
    ORDER BY ${order}
    LIMIT ?
  `).bind(...binds, limit).all();
  return json((rows.results || []).map(adminProposal));
}

// Queue counters for the dashboard, in one grouped query.
async function handleAdminProposalCounts(request) {
  await requireAdmin(request);
  const rows = await env.DB.prepare(
    'SELECT status, COUNT(*) AS n FROM proposals GROUP BY status',
  ).all();
  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const row of rows.results || []) {
    if (row.status in counts) counts[row.status] = Number(row.n) || 0;
  }
  return json(counts);
}

// The detail carries the side the reviewer cannot see from the patch: what the
// published layer says right now. The page renders "Original" from this, not
// from the device's synced corpus, and `stale` is decided here before any
// decision is attempted, so an outdated submission is flagged on open.
async function handleAdminProposal(request, id) {
  await requireAdmin(request);
  const row = await env.DB.prepare(`
    SELECT id, kind, payload, summary, submitter_name, created_at, status,
           reviewed_at, reviewed_by_name, note, base_rev, base_version, target
    FROM proposals WHERE id = ?
  `).bind(Number(id)).first();
  if (!row) throw new HttpError(404, 'proposal not found');
  const proposal = adminProposal(row);
  const target = proposal.target || payloadTarget(proposal.kind, proposal.payload);
  const rows = target ? await publishedRowsFor(target) : [];
  const rev = await baseRev(proposal.kind, proposal.payload, rows);
  const published = {
    rev,
    song: null,
    cat: null,
    deleted: false,
    chart: null,
  };
  if (proposal.kind === 'song') {
    const state = publishedSongFrom(rows, target);
    published.song = state.song;
    published.cat = state.cat;
    published.deleted = state.deleted;
  } else if (proposal.kind === 'chord') {
    published.chart = publishedChartFrom(rows, target);
  }
  // base_rev is null on proposals written before migration 0003. There is no
  // fingerprint to compare, but the published layer's timestamps still answer
  // the question that matters: did this song change after the submission?
  const legacy = proposal.base_rev == null && proposal.status === 'pending';
  const stale = legacy
    ? changedSince(rows, target, proposal.created_at)
    : proposal.base_rev != null && rev !== proposal.base_rev;
  return json({ ...proposal, published, legacy, stale });
}

// GET /api/admin/song-revisions?id=<songId>
// Everything moderation knows about one song: the published layer that produced
// what readers see now, and every reviewed proposal (approved or rejected) with
// its reviewer and rejection reason. Admin-only: this is internal history.
async function handleAdminSongRevisions(request) {
  await requireAdmin(request);
  const id = new URL(request.url).searchParams.get('id') || '';
  if (!isSafeId(id)) throw new HttpError(400, 'id must be a safe song ID');
  const rows = await env.DB.prepare(`
    SELECT seq, kind, payload, proposal_id, published_at, target
    FROM published_edits
    WHERE target = ? OR target IS NULL
    ORDER BY seq ASC
  `).bind(id).all();
  const published = (rows.results || [])
    .map(row => ({
      seq: Number(row.seq),
      kind: row.kind,
      payload: JSON.parse(row.payload),
      proposal_id: row.proposal_id == null ? null : Number(row.proposal_id),
      published_at: Number(row.published_at),
    }))
    .filter(row => row.payload && row.payload.id === id);
  const reviewed = await env.DB.prepare(`
    SELECT id, kind, status, summary, submitter_name, created_at, reviewed_at,
           reviewed_by_name, note, base_rev, base_version
    FROM proposals
    WHERE target = ? AND status IN ('approved', 'rejected')
    ORDER BY created_at DESC
    LIMIT 100
  `).bind(id).all();
  return json({ id, published, reviewed: (reviewed.results || []).map(row => ({
    id: Number(row.id),
    kind: row.kind,
    status: row.status,
    summary: row.summary || '',
    submitter_name: row.submitter_name || '',
    created_at: Number(row.created_at),
    reviewed_at: row.reviewed_at == null ? null : Number(row.reviewed_at),
    reviewed_by_name: row.reviewed_by_name || '',
    note: row.note || '',
    base_rev: row.base_rev == null ? null : String(row.base_rev),
  })) });
}

async function handleAdminMe(request) {
  const session = await requireAdmin(request);
  const user = session.user;
  // Read the row so username (not part of Better Auth's session payload) and the
  // primary-admin flag travel with the session.
  const row = await env.DB.prepare(
    'SELECT id, name, email, role, username FROM user WHERE id = ?',
  ).bind(user.id).first();
  const admin = publicAdmin(row || user, user.id);
  return json({
    user: admin,
    isAdmin: true,
    canCreateAdmin: admin.isOwner,
  });
}

// Sign in with an email address or a username. The client posts one field so a
// username-only admin never has to know the private address behind the account.
async function handleSignIn(request) {
  await consumeRateLimit('login:' + clientNetwork(request), LOGIN_ATTEMPTS_PER_MINUTE,
    'too many sign-in attempts; try again in a minute');
  const body = await readJson(request);
  const login = String(body.login || body.email || '').trim();
  const password = String(body.password || '');
  if (!login || !password) throw new HttpError(400, 'email or username and password are required');

  let email = login.toLowerCase();
  if (!login.includes('@')) {
    const row = await env.DB.prepare(
      'SELECT email FROM user WHERE lower(username) = ? OR lower(email) = ? LIMIT 1',
    ).bind(login.toLowerCase(), usernameEmail(login)).first();
    email = row ? String(row.email) : usernameEmail(login);
  }

  // Hand the resolved address to Better Auth so it owns password checks, the
  // HttpOnly cookie and its own rate limiter. Unknown accounts fail the same way
  // as a wrong password, so this endpoint cannot be used to enumerate admins.
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  headers.set('content-type', 'application/json');
  const target = new URL(request.url);
  target.pathname = '/api/auth/sign-in/email';
  target.search = '';
  return auth.handler(new Request(target.toString(), {
    method: 'POST',
    headers: headers,
    body: JSON.stringify({ email: email, password: password }),
  }));
}

async function listAdmins(viewerId) {
  const owners = [...adminEmails()];
  const sql = "SELECT id, name, email, role, username FROM user WHERE role = 'admin'"
    + (owners.length ? ` OR lower(email) IN (${owners.map(() => '?').join(',')})` : '')
    + ' ORDER BY createdAt ASC';
  const rows = await env.DB.prepare(sql).bind(...owners).all();
  return (rows.results || []).map(row => publicAdmin(row, viewerId));
}

async function requireOwner(request) {
  const session = await requireAdmin(request);
  if (!isOwner(session.user)) throw new HttpError(403, 'only the main admin can manage admins');
  return session;
}

async function handleAdminUsers(request) {
  const session = await requireOwner(request);
  return json({ admins: await listAdmins(session.user.id) });
}

async function adminTarget(request, userId) {
  const session = await requireOwner(request);
  const id = String(userId || '');
  if (!USER_ID_PATTERN.test(id)) throw new HttpError(400, 'invalid admin id');
  const target = await env.DB.prepare(
    'SELECT id, name, email, role, username FROM user WHERE id = ?',
  ).bind(id).first();
  if (!target) throw new HttpError(404, 'admin not found');
  return { session, target };
}

async function handleRemoveAdmin(request, userId) {
  const { session, target } = await adminTarget(request, userId);
  if (target.id === session.user.id) throw new HttpError(400, 'you cannot remove your own account');
  if (isOwner(target)) throw new HttpError(400, 'the main admin cannot be removed');
  await auth.api.removeUser({ body: { userId: target.id }, headers: request.headers });
  return json({ removed: true, id: target.id, login: displayLogin(target) });
}

async function handleSetAdminPassword(request, userId) {
  const { session, target } = await adminTarget(request, userId);
  if (target.id === session.user.id) {
    throw new HttpError(400, 'use change password for your own account');
  }
  const body = await readJson(request);
  const newPassword = String(body.newPassword || body.password || '');
  if (newPassword.length < 12 || newPassword.length > 128) {
    throw new HttpError(400, 'password must be 12-128 characters');
  }
  await auth.api.setUserPassword({
    body: { userId: target.id, newPassword: newPassword },
    headers: request.headers,
  });
  // Anyone holding the old password loses their session with it.
  await env.DB.prepare('DELETE FROM session WHERE userId = ?').bind(target.id).run();
  return json({ updated: true, id: target.id, login: displayLogin(target) });
}

async function handleCreateAdmin(request) {
  await requireOwner(request);
  const body = await readJson(request);
  const username = parseUsername(body.username);
  const emailInput = String(body.email || '').trim().toLowerCase();
  if (emailInput && (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput) || emailInput.length > 254)) {
    throw new HttpError(400, 'a valid email is required');
  }
  if (!username && !emailInput) throw new HttpError(400, 'a username or email is required');
  const password = String(body.password || '');
  const hasPassword = password.length > 0;
  if (hasPassword && (password.length < 12 || password.length > 128)) {
    throw new HttpError(400, 'password must be 12-128 characters');
  }
  // A passwordless admin signs in with Google, so a real email is required.
  if (!hasPassword && !emailInput) {
    throw new HttpError(400, 'an email is required when no password is set');
  }
  const email = emailInput || usernameEmail(username);
  const name = truncate(body.name || username || email.split('@')[0] || 'Admin', 120) || 'Admin';

  const existingByEmail = await env.DB.prepare(
    'SELECT id, name, email, role, username FROM user WHERE lower(email) = ? LIMIT 1',
  ).bind(email).first();
  const usernameOwner = username
    ? await env.DB.prepare(
      'SELECT id FROM user WHERE lower(username) = ? LIMIT 1',
    ).bind(username.toLowerCase()).first()
    : null;

  // Giving an existing account admin rights (for example a Google user who
  // already signed in once) keeps the same person and sync snapshot.
  if (existingByEmail && emailInput) {
    if (usernameOwner && usernameOwner.id !== existingByEmail.id) {
      throw new HttpError(409, 'that username is already taken');
    }
    const wasAdmin = isAdmin(existingByEmail);
    const nextUsername = username || existingByEmail.username || null;
    await env.DB.prepare(
      "UPDATE user SET role = 'admin', emailVerified = 1, username = ?, updatedAt = ? WHERE id = ?",
    ).bind(nextUsername, nowMs(), existingByEmail.id).run();
    if (hasPassword) {
      await auth.api.setUserPassword({
        body: { userId: existingByEmail.id, newPassword: password },
        headers: request.headers,
      });
    }
    return json({
      created: false,
      promoted: !wasAdmin,
      alreadyAdmin: wasAdmin,
      id: existingByEmail.id,
      login: displayLogin({ email: existingByEmail.email, username: nextUsername }),
    });
  }

  if (existingByEmail) {
    throw new HttpError(409, username ? 'that username or email is already taken' : 'an account with that email already exists');
  }
  if (usernameOwner) throw new HttpError(409, 'that username is already taken');

  if (!hasPassword) {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO user (id, name, email, emailVerified, image, createdAt, updatedAt, role, banned, banReason, banExpires, username) VALUES (?, ?, ?, 1, NULL, ?, ?, 'admin', NULL, NULL, NULL, ?)",
    ).bind(id, name, email, now, now, username || null).run();
    return json({ created: true, passwordless: true, id, login: displayLogin({ email, username }) }, 201);
  }

  await auth.api.signUpEmail({ body: { email, password, name } });
  const user = await env.DB.prepare(
    'SELECT id FROM user WHERE lower(email) = ? LIMIT 1',
  ).bind(email).first();
  if (!user) throw new HttpError(500, 'admin user could not be created');

  await env.DB.prepare(
    "UPDATE user SET role = 'admin', emailVerified = 1, username = ?, updatedAt = ? WHERE id = ?",
  ).bind(username || null, nowMs(), user.id).run();

  return json({ created: true, id: user.id, login: username ? '@' + username : email }, 201);
}

async function handlePublish(request) {
  const session = await requireAdmin(request);
  const body = await readJson(request);
  const kind = assertKind(body.kind);
  const payload = validateEditPayload(kind, body.payload);
  const text = payloadText(payload);

  const current = await getState();
  if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== current.version) {
    throw new HttpError(409, `version conflict: expected ${body.expectedVersion}, current ${current.version}`);
  }

  const at = nowMs();
  const results = await env.DB.batch([
    env.DB.prepare(`
      INSERT INTO published_edits (kind, payload, published_at, target)
      VALUES (?, ?, ?, ?)
    `).bind(kind, text, at, payloadTarget(kind, payload)),
    env.DB.prepare(`
      UPDATE publish_state
      SET version = version + 1, updated_at = ?
      WHERE id = 1
      RETURNING version
    `).bind(at),
  ]);
  const version = Number(results.at(-1)?.results?.[0]?.version);
  if (!version) throw new HttpError(500, 'publish did not advance the version');
  return json({ version, published_by: session.user.email });
}

function parseIds(value) {
  if (!Array.isArray(value)) throw new HttpError(400, 'ids must be an array');
  const ids = [...new Set(value.map(Number).filter(Number.isInteger))];
  if (!ids.length || ids.length > MAX_BATCH_IDS) {
    throw new HttpError(400, `ids must contain 1-${MAX_BATCH_IDS} integers`);
  }
  return ids;
}

// Approval applies exactly the payload the admin reviewed. Before writing it,
// the revision fingerprint recorded at submission is recomputed from the
// published layer: if the song moved on in the meantime the approval is refused
// (409 with the stale ids) instead of overwriting that change.
async function handleApprove(request) {
  const session = await requireAdmin(request);
  const body = await readJson(request);
  const ids = parseIds(body.ids);
  const placeholders = ids.map(() => '?').join(',');

  const rows = await env.DB.prepare(`
    SELECT id, kind, payload, base_rev, created_at FROM proposals
    WHERE id IN (${placeholders}) AND status = 'pending'
    ORDER BY id ASC
  `).bind(...ids).all();
  const pending = (rows.results || []).map(row => ({
    id: Number(row.id),
    kind: row.kind,
    payloadText: row.payload,
    base_rev: row.base_rev == null ? null : String(row.base_rev),
    created_at: Number(row.created_at) || 0,
    payload: null,
  }));
  if (pending.length !== ids.length) {
    throw new HttpError(409, 'one or more proposals are missing or already reviewed');
  }
  for (const row of pending) {
    try {
      row.payload = JSON.parse(row.payloadText);
      validateEditPayload(row.kind, row.payload);
    } catch (error) {
      if (error instanceof HttpError) throw new HttpError(400, 'proposal ' + row.id + ' has an invalid payload');
      throw error;
    }
  }

  const current = await getState();
  if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== current.version) {
    throw new HttpError(409, `version conflict: expected ${body.expectedVersion}, current ${current.version}`);
  }

  const cache = new Map();
  const rowsFor = async id => {
    if (!cache.has(id)) cache.set(id, await publishedRowsFor(id));
    return cache.get(id);
  };
  const stale = await staleProposals(pending, rowsFor);
  // Legacy rows have no fingerprint, but if anything for their song was
  // published after the submission they would overwrite it, so they are refused
  // the same way. Only rows with nothing published since stay approvable.
  for (const row of pending) {
    if (row.base_rev != null) continue;
    const target = payloadTarget(row.kind, row.payload);
    if (!target) continue;
    if (changedSince(await rowsFor(target), target, row.created_at)) {
      stale.push({ id: row.id, expected: null, current: 'changed since submission' });
    }
  }
  if (stale.length) {
    throw new HttpError(409, 'the song changed after this was submitted; sync and review it again');
  }

  const reviewer = truncate(session.user.name || session.user.email || '', 120);
  const at = nowMs();

  // The version guard is the write lock, and it has to stand alone before any
  // other write: a D1 batch commits every statement that matched, so putting
  // the guard last (as this used to) left the edits published but the version
  // unchanged whenever another approval landed in between — invisible to every
  // device, reported to the admin as a failure.
  const lock = await env.DB.prepare(`
    UPDATE publish_state
    SET version = version + 1, updated_at = ?
    WHERE id = 1 AND version = ?
    RETURNING version
  `).bind(at, current.version).run();
  const version = Number(lock.results?.[0]?.version);
  if (Number(lock.meta?.changes) !== 1 || !version) {
    throw new HttpError(409, 'the published layer changed while approving; refresh and try again');
  }

  // Each insert re-checks that its proposal is still pending inside the same
  // transaction, so a submission rejected or approved from another tab in the
  // meantime cannot land in the published layer unreviewed.
  const statements = pending.map(row => env.DB.prepare(`
    INSERT INTO published_edits (kind, payload, proposal_id, published_at, target)
    SELECT ?, ?, ?, ?, ?
    WHERE EXISTS (SELECT 1 FROM proposals WHERE id = ? AND status = 'pending')
  `).bind(row.kind, row.payloadText, row.id, at, payloadTarget(row.kind, row.payload), row.id));
  statements.push(env.DB.prepare(`
    UPDATE proposals
    SET status = 'approved', reviewed_at = ?, reviewed_by = ?, reviewed_by_name = ?
    WHERE id IN (${placeholders}) AND status = 'pending'
  `).bind(at, session.user.id, reviewer, ...ids));

  const results = await env.DB.batch(statements);
  const decided = Number(results.at(-1)?.meta?.changes) || 0;
  if (decided !== ids.length) {
    // The batch may have committed some of the still-pending proposals before a
    // concurrent reject landed. Read the true outcome instead of claiming that
    // nothing happened.
    const statusRows = await env.DB.prepare(`
      SELECT id, status FROM proposals WHERE id IN (${placeholders})
    `).bind(...ids).all();
    const byId = new Map((statusRows.results || []).map(row => [Number(row.id), String(row.status || '')]));
    const approvedIds = ids.filter(id => byId.get(id) === 'approved');
    const skippedIds = ids.filter(id => byId.get(id) !== 'approved');
    if (approvedIds.length === ids.length) {
      const latest = await getState();
      return json({ version: latest.version, approved: ids.length });
    }
    const message = `Approved ${approvedIds.length} of ${ids.length} proposal(s); ${skippedIds.length} were already reviewed by someone else. Refresh the queue.`;
    return json({ error: message, approved: approvedIds, skipped: skippedIds }, 409);
  }
  return json({ version, approved: pending.length });
}

async function handleReject(request) {
  const session = await requireAdmin(request);
  const body = await readJson(request);
  const ids = parseIds(body.ids);
  const note = truncate(body.note, 300);
  const placeholders = ids.map(() => '?').join(',');
  const reviewer = truncate(session.user.name || session.user.email || '', 120);
  const result = await env.DB.prepare(`
    UPDATE proposals
    SET status = 'rejected', note = ?, reviewed_at = ?, reviewed_by = ?, reviewed_by_name = ?
    WHERE id IN (${placeholders}) AND status = 'pending'
  `).bind(note, nowMs(), session.user.id, reviewer, ...ids).run();
  const rejected = Number(result.meta?.changes) || 0;
  if (rejected !== ids.length) {
    throw new HttpError(409, 'one or more proposals were already reviewed; refresh the queue');
  }
  return json({ rejected });
}

async function handleSetupMigrate(request) {
  await requireSetupToken(request);
  const { toBeCreated, toBeAdded, runMigrations } = await getMigrations(auth.options);
  if (toBeCreated.length || toBeAdded.length) await runMigrations();
  return json({
    created: toBeCreated.map(table => table.table),
    added: toBeAdded.map(table => table.table),
  });
}

async function handleSetupAdmin(request) {
  await requireSetupToken(request);
  const body = await readJson(request);
  const email = String(body.email || '').trim().toLowerCase();
  if (!adminEmails().has(email)) throw new HttpError(403, 'email is not in ADMIN_EMAILS');
  const password = String(body.password || '');
  if (password.length < 12 || password.length > 128) {
    throw new HttpError(400, 'password must be 12-128 characters');
  }
  const name = truncate(body.name || 'Admin', 120) || 'Admin';

  // Bootstrap only. Once any admin exists this door is shut, so a leaked
  // SETUP_TOKEN can no longer mint an account; later admins go through
  // /api/admin/users. Without this the token stayed a permanent admin door.
  const anyAdmin = await env.DB.prepare(
    "SELECT id FROM user WHERE role = 'admin' LIMIT 1",
  ).first();
  if (anyAdmin) throw new HttpError(403, 'setup already completed; manage admins from the app');

  const existing = await env.DB.prepare(
    'SELECT id FROM user WHERE lower(email) = ? LIMIT 1',
  ).bind(email).first();

  let created = false;
  if (!existing) {
    await auth.api.signUpEmail({ body: { email, password, name } });
    created = true;
  }

  const user = await env.DB.prepare(
    'SELECT id FROM user WHERE lower(email) = ? LIMIT 1',
  ).bind(email).first();
  if (!user) throw new HttpError(500, 'admin user could not be provisioned');

  await env.DB.prepare(
    "UPDATE user SET role = 'admin', emailVerified = 1, updatedAt = ? WHERE id = ?",
  ).bind(nowMs(), user.id).run();

  return json({ created, email, id: user.id });
}

async function route(request) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, '') || '/';

  if (request.method === 'OPTIONS') return preflight(request);

  // Cross-site write guard. The session cookie is SameSite=None, so a browser
  // attaches it to a request another page triggers; without this check a form
  // on any site could publish or approve as the signed-in admin. Requests with
  // no Origin (curl, native WebViews, same-origin GETs) are left alone.
  const origin = request.headers.get('Origin');
  if (origin && request.method !== 'GET' && !allowedOrigins().has(origin)) {
    throw new HttpError(403, 'origin not allowed');
  }

  if (path === '/api/health') {
    return json({ ok: true, service: 'labu-api', environment: env.ENVIRONMENT || 'unknown' });
  }

  if (path.startsWith('/api/auth/')) {
    // Public registration is intentionally closed. The setup endpoint provisions
    // the allowlisted admin through Better Auth's server API.
    if (path.startsWith('/api/auth/sign-up')) {
      return json({ error: 'public sign-up is disabled' }, 403);
    }
    // Direct Better Auth sign-in must share the same /64-aware login limiter
    // as /api/login so it cannot be used as an unthrottled side door.
    if (request.method === 'POST' && path.startsWith('/api/auth/sign-in')) {
      await consumeRateLimit('login:' + clientNetwork(request), LOGIN_ATTEMPTS_PER_MINUTE,
        'too many sign-in attempts; try again in a minute');
    }
    return auth.handler(request);
  }

  if (path === '/api/state' && request.method === 'GET') return handleState();
  if (path === '/api/published-edits' && request.method === 'GET') return handlePublishedEdits(request);
  if (path === '/api/proposals' && request.method === 'POST') return handleProposal(request);

  if (path === '/api/account/config' && request.method === 'GET') return handleAccountConfig();
  if (path === '/api/account/sync' && request.method === 'GET') return handleAccountSyncGet(request);
  if (path === '/api/account/sync' && request.method === 'POST') return handleAccountSyncSave(request);

  if (path === '/api/login' && request.method === 'POST') return handleSignIn(request);

  if (path === '/api/admin/me' && request.method === 'GET') return handleAdminMe(request);
  if (path === '/api/admin/users' && request.method === 'GET') return handleAdminUsers(request);
  if (path === '/api/admin/users' && request.method === 'POST') return handleCreateAdmin(request);
  const adminUser = path.match(/^\/api\/admin\/users\/([^/]+)(\/password)?$/);
  if (adminUser && !adminUser[2] && request.method === 'DELETE') return handleRemoveAdmin(request, adminUser[1]);
  if (adminUser && adminUser[2] && request.method === 'POST') return handleSetAdminPassword(request, adminUser[1]);
  if (path === '/api/admin/proposals' && request.method === 'GET') return handleAdminProposals(request);
  if (path === '/api/admin/proposals/counts' && request.method === 'GET') return handleAdminProposalCounts(request);
  const adminProposalPath = path.match(/^\/api\/admin\/proposals\/(\d+)$/);
  if (adminProposalPath && request.method === 'GET') return handleAdminProposal(request, adminProposalPath[1]);
  if (path === '/api/admin/song-revisions' && request.method === 'GET') return handleAdminSongRevisions(request);
  if (path === '/api/admin/publish' && request.method === 'POST') return handlePublish(request);
  if (path === '/api/admin/approve' && request.method === 'POST') return handleApprove(request);
  if (path === '/api/admin/reject' && request.method === 'POST') return handleReject(request);

  if (path === '/api/setup/migrate' && request.method === 'POST') return handleSetupMigrate(request);
  if (path === '/api/setup/admin' && request.method === 'POST') return handleSetupAdmin(request);

  return json({ error: 'not found' }, 404);
}

export default {
  async fetch(request) {
    try {
      return withCors(await route(request), request);
    } catch (error) {
      if (error instanceof HttpError) return withCors(json({ error: error.message }, error.status), request);
      console.error('labu-api error', request.method, new URL(request.url).pathname, error);
      return withCors(json({ error: 'internal server error' }, 500), request);
    }
  },
};
