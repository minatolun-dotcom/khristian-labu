// Is the public API actually reachable, or only "deployed"? A deleted Worker takes
// its custom-domain DNS record with it, and the app then says it cannot reach the
// cloud (the raw browser reason, "Failed to fetch", is hidden from the user).
// This walks the path the app walks — public
// DNS, the health route, the publish layer, the CORS preflight and the sign-in
// endpoint — so a missing Worker is named at the layer that broke.
//
// Usage: node scripts/check_api_health.mjs [baseUrl] [appOrigin] [minEdits]
// Exits 1 if anything fails, so a scheduled CI run turns the outage into a red job.
const BASE = (process.argv[2] || 'https://api.labu.lengkhawm.online').replace(/\/+$/, '');
const ORIGIN = process.argv[3] || 'https://labu.lengkhawm.online';
const MIN_EDITS = Number(process.argv[4] || 1);
const HOST = new URL(BASE).hostname;
const failures = [];

function pass(name, detail) {
  console.log('PASS  ' + name + (detail ? ' — ' + detail : ''));
}
function fail(name, detail) {
  failures.push(name);
  console.log('FAIL  ' + name + (detail ? ' — ' + detail : ''));
}
async function check(name, fn) {
  try {
    pass(name, await fn());
  } catch (e) {
    fail(name, e && e.message ? e.message : String(e));
  }
}

// Ask a public resolver rather than this machine's cache: negative answers are
// cached for the zone's SOA minimum, so a stale local NXDOMAIN can outlive the fix.
async function publicIpv4(host) {
  const url = 'https://cloudflare-dns.com/dns-query?name=' + encodeURIComponent(host) + '&type=A&cd=1';
  const r = await fetch(url, {
    headers: { accept: 'application/dns-json' },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error('DNS lookup itself failed: HTTP ' + r.status);
  const data = await r.json();
  const ips = (data.Answer || []).filter(a => a.type === 1).map(a => a.data);
  if (data.Status === 3 || !ips.length) {
    throw new Error('NXDOMAIN — no public DNS record for ' + host
      + ' (deleting a Worker removes its custom domain with it)');
  }
  return ips.join(', ');
}

async function req(path, init) {
  const opts = Object.assign({ signal: AbortSignal.timeout(15000) }, init || {});
  let r;
  try {
    r = await fetch(BASE + path, opts);
  } catch (e) {
    // "fetch failed" hides the reason, which is the whole point of this check.
    const cause = e && e.cause ? (e.cause.code || e.cause.message) : '';
    throw new Error('network error' + (cause ? ' (' + cause + ')' : '') + ' — ' + (e && e.message ? e.message : e));
  }
  const text = await r.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) {}
  return { r, text, json };
}

await check('DNS record for ' + HOST, () => publicIpv4(HOST));

await check('/api/health answers', async () => {
  const { r, json } = await req('/api/health');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (!json || json.ok !== true || json.service !== 'labu-api') {
    throw new Error('unexpected body: ' + JSON.stringify(json).slice(0, 120));
  }
  return 'HTTP 200 · environment ' + (json.environment || 'unknown');
});

await check('/api/state reports a publish version', async () => {
  const { r, json } = await req('/api/state');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const version = Number(json && json.version);
  if (!Number.isFinite(version) || version < 1) {
    throw new Error('no usable version in ' + JSON.stringify(json).slice(0, 120));
  }
  return 'version ' + version;
});

await check('CORS preflight from ' + ORIGIN, async () => {
  const { r } = await req('/api/login', {
    method: 'OPTIONS',
    headers: {
      Origin: ORIGIN,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  if (r.status !== 204) throw new Error('HTTP ' + r.status);
  const acao = r.headers.get('access-control-allow-origin');
  if (acao !== ORIGIN) throw new Error('allow-origin was ' + (acao || '(missing)'));
  return 'HTTP 204 · allow-origin ' + acao;
});

await check('/api/published-edits serves the overlay', async () => {
  const { r, json } = await req('/api/published-edits');
  if (!r.ok) throw new Error('HTTP ' + r.status);
  if (!Array.isArray(json)) throw new Error('expected an array, got ' + typeof json);
  if (json.length < MIN_EDITS) throw new Error('only ' + json.length + ' rows (expected at least ' + MIN_EDITS + ')');
  return json.length + ' rows';
});

// The exact path the admin login takes. Bad credentials must produce a JSON 401
// carrying CORS headers — a thrown network error here is a request that never
// reached the API (which the app reports as unreachable), and a 5xx means Better
// Auth or the D1 binding is broken.
await check('/api/login rejects bad credentials with JSON + CORS', async () => {
  const { r, json } = await req('/api/login', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ login: 'health-check@example.invalid', password: 'health-check-not-a-password' }),
  });
  if (r.status !== 401) throw new Error('HTTP ' + r.status + ' ' + JSON.stringify(json).slice(0, 120));
  if (r.headers.get('access-control-allow-origin') !== ORIGIN) throw new Error('401 lost its CORS headers');
  return 'HTTP 401 ' + ((json && json.code) || '');
});

if (failures.length) {
  console.error('\n' + failures.length + ' check(s) failed against ' + BASE);
  console.error('Hint: `npx wrangler deployments list --config workers/api/wrangler.prod.jsonc` —');
  console.error('"This Worker does not exist" means the script was deleted; redeploy with');
  console.error('`npm run api:deploy:prod`, then re-set BETTER_AUTH_SECRET and SETUP_TOKEN.');
  process.exit(1);
}
console.log('\nAPI healthy: ' + BASE);
