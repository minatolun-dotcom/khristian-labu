# Khristian Labu API (Cloudflare Worker + D1)

Cloudflare Worker + D1 for the approved-change overlay. The live web app and
release 1.5.63+ use the Worker; APKs 1.5.62 and older still use Supabase during
the compatibility window.

Production:

- Worker: `labu-api`
- URL: `https://api.labu.lengkhawm.online`
- D1: `labu-prod` (`e141007a-d35c-4060-b75a-47cac022f440`, APAC)
- Config: `workers/api/wrangler.prod.jsonc`
- Data: 768 published edits, 6 proposals (5 approved), publish version 780 (checked 2026-12-02)

Staging:

- Worker: `labu-api-staging`
- URL: `https://api-staging.labu.lengkhawm.online`
- Fallback URL: `https://labu-api-staging.minatolun.workers.dev`
- D1: `labu-staging` (`75c4dc65-e770-42d6-8e29-b643907f99f6`, APAC)
- Config: `workers/api/wrangler.jsonc`

Both use Better Auth on native D1 with the `admin` plugin and an HttpOnly session cookie.

## Local

```sh
npm run api:migrate:local
npm run api:dev
npm run test:api
```

`wrangler dev` reads local-only values from `workers/api/.dev.vars` (gitignored).
The seeded staging admin email and password are stored there; do not commit or
paste that file into chat. `SETUP_TOKEN` protects the one-time setup endpoints.

## Staging setup

The app-owned tables are applied with Wrangler. Better Auth owns its tables, so
its schema is generated inside the Worker (D1 is not reachable from the CLI
directly):

```sh
npx wrangler d1 migrations apply labu-staging --remote --config workers/api/wrangler.jsonc

# First deploy, then once:
curl -X POST -H "x-setup-token: $SETUP_TOKEN" \
  https://api-staging.labu.lengkhawm.online/api/setup/migrate

curl -X POST -H "x-setup-token: $SETUP_TOKEN" -H 'Content-Type: application/json' \
  -d '{"email":"minatolun@gmail.com","password":"...","name":"Admin"}' \
  https://api-staging.labu.lengkhawm.online/api/setup/admin
```

`/api/setup/admin` only accepts an email in `ADMIN_EMAILS`, creates the account
through Better Auth (password hashed there), and sets `role = 'admin'`.
Public `/api/auth/sign-up/*` is closed; the setup endpoint bootstraps the first
admin. Only `minatolun@gmail.com` can create more through `/api/admin/users`;
those accounts are also stored with `role = 'admin'`, so no redeploy is needed.
Other admins receive `403` from that endpoint.

An admin can be added by email with no password. That account signs in with
Google using the same email, and Better Auth links the Google login to the
existing user. If the email already belongs to an account (for example a
normal Google user), that account is promoted to admin instead of creating a
duplicate. One person keeps one account and one sync snapshot. The owner can
still add extra password login later from Manage admins.

Deploy and secrets:

```sh
npm run api:deploy
npx wrangler secret put BETTER_AUTH_SECRET --config workers/api/wrangler.jsonc
npx wrangler secret put SETUP_TOKEN --config workers/api/wrangler.jsonc
```

Production uses the same commands with `wrangler.prod.jsonc` and the `labu-prod`
database (`npm run api:deploy:prod`, `npm run api:migrate:prod`). The production
values are also stored as the repository secrets `BETTER_AUTH_SECRET` and
`SETUP_TOKEN` so the restore workflow below can re-apply them; use `--config
workers/api/wrangler.prod.jsonc` for every `secret put`.

## If the Worker disappears

A deleted Worker takes its custom-domain DNS record with it, so admin sign-in
cannot reach the API at all (older builds showed a bare "Failed to fetch"; current
ones say the cloud is unreachable). That happened to both `labu-api` and
`labu-api-staging` on 2026-12-02; the D1 databases, Pages and R2 were untouched.
The full write-up, including the revoked CI token that hid the outage, is the
2026-12-02 entry in `docs/CLOUDFLARE-MIGRATION.md`.

- **Detection:** `.github/workflows/api-health.yml` runs `npm run health:api`
  every hour against the public hostnames and fails the job. Locally:
  `npm run health:api`.
- **Recovery:** `.github/workflows/api-restore.yml` redeploys when that check
  fails, re-sets the two secrets only if the script came back without them, and
  re-runs the health check. It retries the readiness probe because Cloudflare
  rate-limits it (`10429`). By hand:

```sh
npm run api:deploy:prod
npx wrangler secret put BETTER_AUTH_SECRET --config workers/api/wrangler.prod.jsonc
npx wrangler secret put SETUP_TOKEN --config workers/api/wrangler.prod.jsonc
npm run health:api
```

- **What the CI token needs:** Workers Scripts:Edit, Cloudflare Pages set to
  **Edit** (a Read grant passes `pages project list` and then fails every deploy
  on the upload-token route), D1:Edit (the nightly export cannot run on D1:Read),
  Workers R2 Storage:Edit, Account
  Settings:Read, and Zone Workers Routes:Edit on `lengkhawm.online`. A revoked
  token answers
  `Invalid access token [code: 9109]` on every call; the restore workflow checks
  it first and names the fix. Store it as the repository secret
  `CLOUDFLARE_API_TOKEN`.
- **Who did it:** Cloudflare deletes a script's request metrics with the script,
  so analytics cannot date the deletion and local wrangler logs only show deploys.
  The audit trail is Dashboard → Manage Account → Audit Log, filtered on
  `workers.script.delete`; it records the actor, the token and the IP.

## Endpoints

| Method | Path | Access |
|---|---|---|
| GET | `/api/health` | public |
| GET | `/api/state` | public; `{version, updated_at}` |
| GET | `/api/published-edits[?since=seq]` | public; array ordered by `seq` |
| POST | `/api/proposals` | public, D1 rate-limited (20/min/IP), deduplicated |
| GET | `/api/admin/me` | admin cookie |
| POST | `/api/admin/users` | owner only; add an admin `{name?, username?, email?, password?}`. Password is optional; email is required when password is blank. An existing email is promoted to admin. `201` created, `200` promoted/already admin |
| GET | `/api/admin/proposals[?status=pending\|approved\|rejected\|all&song=id&limit=n]` | admin; default is the pending queue (array, so older clients keep working) |
| GET | `/api/admin/proposals/counts` | admin; `{pending, approved, rejected}` |
| GET | `/api/admin/proposals/:id` | admin; one submission with its patch, fingerprint and decision |
| GET | `/api/admin/song-revisions?id=songId` | admin; published revisions + reviewed decisions (incl. rejection reasons) for one song |
| POST | `/api/admin/publish` | admin; `{kind, payload, expectedVersion?}` |
| POST | `/api/admin/approve` | admin; `{ids, expectedVersion?}`; refuses stale submissions (409) |
| POST | `/api/admin/reject` | admin; `{ids, note?}`; 409 if already decided |
| * | `/api/auth/*` | Better Auth |

Admin sessions use the HttpOnly Better Auth session cookie. The client never
receives or stores a bearer token; after a reload the cookie restores the session.
Production CORS is exact-origin for
`https://labu.lengkhawm.online`, `https://localhost`, and `capacitor://localhost`;
staging adds local dev origins. The debug APK uses `https://localhost` inside Capacitor.

## Reviewing a submission

A proposal is a patch and always carries the complete proposed song (or chord
chart). To judge it, the review page needs the other side — the song as it is
published right now — and a rule for detecting that the song moved on while the
proposal waited.

- **Original** is replayed from `published_edits` for that song id
  (`workers/api/src/revisions.mjs`); the reader itself renders the published
  corpus it already has.
- **Proposed** is the proposal payload, rendered by the same reader functions
  (`reviewSongHTML`/`chordSheetHTML`), never by a second renderer.
- `GET /api/admin/proposals/:id` returns the proposal plus `published`
  (`{rev, song, cat, deleted, chart}`, replayed from the same rows), so the page
  renders "Original" from the server rather than from a device that may not have
  synced. It also returns `legacy` and `stale`, so a conflict is visible before
  the reviewer taps anything.
- **`base_rev`** is a SHA-256 fingerprint of the published revision a proposal
  was written against, computed at submission and stored on the row
  (`proposals.base_rev`, migration `0003_review.sql`). An approval recomputes it:
  if it differs, the request fails with `409 the song changed after this was
  submitted` and nothing is written.
- **Proposals written before migration `0003` (`base_rev = NULL`)** have no
  fingerprint, so the approval falls back to the publish clock: `published_edits`
  records `published_at`, and if any row for that song landed after the
  submission the approval is refused with the same `409`. If nothing for that
  song was published since, the row is still approvable (backward compatible);
  the page labels it "pre-tracking" and asks for confirmation first.

To exercise the legacy path locally, create a proposal, clear its fingerprint in
D1, then publish an edit for the same song — the detail reports `stale: true` and
the approval returns 409:

```sh
npx wrangler d1 execute labu-staging --local --config workers/api/wrangler.jsonc \
  --command "UPDATE proposals SET base_rev = NULL WHERE id = <id>"
```
- Approval writes the reviewed payload into `published_edits`, marks the
  proposal approved, and bumps `publish_state.version` in one `env.DB.batch`
  (atomic). The version bump is guarded by `WHERE version = <read version>`, so a
  concurrent approval invalidates the batch instead of interleaving with it.
- Decisions are recorded with `reviewed_by`, `reviewed_by_name` (snapshot, so a
  deleted admin still reads correctly) and `reviewed_at`; rejections keep the
  optional reason in `note`.

No Turnstile/WAF change was needed: proposal submits are already IP rate-limited
(20/min) and payload-capped, and every moderation route requires the admin
session checked on the Worker.

## Data and backups

```sh
node scripts/export_supabase.mjs   # full payload export + checksums
node scripts/import_d1.mjs         # idempotent SQL, preserves ids/seq
```

The 2026-11-23 staging exports are in gitignored `backups/` and in the private
`labu-backups` R2 bucket under `supabase/2026-11-23/` and `d1/2026-11-23/`.
The production export is under `supabase/2026-11-23-prod/` and
`d1/2026-11-23-prod/` (D1 baseline plus `import.sql`). The D1 export contains
Better Auth password hashes and must stay private.

```sh
npx wrangler d1 export labu-prod --remote --config workers/api/wrangler.prod.jsonc \
  --output backups/d1/2026-11-23-prod/labu-prod.sql
```

`.github/workflows/d1-backup.yml` repeats that export every night at 03:17 UTC,
gzips it, uploads it to `labu-backups/d1/labu-prod-<UTC stamp>.sql.gz`, and then
downloads it again to prove the archive is intact. The export endpoint needs
**D1:Edit** on `CLOUDFLARE_API_TOKEN`: a D1:Read token can query but answers
`Authentication error [code: 10000]` here.

Restore into a fresh database instead of overwriting a live one:

```sh
npx wrangler r2 object get "labu-backups/d1/labu-prod-<stamp>.sql.gz" \
  --file restore.sql.gz --remote
gunzip restore.sql.gz
npx wrangler d1 create labu-prod-restore
npx wrangler d1 execute labu-prod-restore --remote --file restore.sql
```

Check it with `select count(*) from published_edits` (768 at the last audit)
before pointing `workers/api/wrangler.prod.jsonc` at the new `database_id`.

Nightly dumps self-expire: the R2 lifecycle rule `d1-nightly-90d` deletes
`d1/labu-prod-*` objects after 90 days. The `2026-11-23` baseline lives under
different prefixes and is deliberately left alone.

`.github/workflows/d1-restore-drill.yml` proves the path monthly (03:43 UTC on
the 1st, or on demand): it imports the newest dump into a throwaway
`labu-restore-drill` database, compares the restored row counts with the INSERT
statements in the dump, and deletes the database in an `always()` step.

If either job fails, `scripts/notify_failure.sh` opens a GitHub issue assigned
to the repository owner (or comments on the open one), because the workflow
failure email is not timely. Labels: `backup-failure` and
`restore-drill-failure`; close the issue when a run is green again.

## Google sign-in and user sync (website and Android app)

The website account menu and the Android app's account sheet show **Sign in with
Google** when the cloud API is on. The website uses the Better Auth redirect flow;
the Android app gets a Google ID token from native Credential Manager and sends it
to `POST /api/auth/sign-in/social` with `{ provider: "google", idToken: { token } }`.
Both flows end with the same HttpOnly session cookie, and sync one private snapshot
per user across devices: favourites, recents, open/search history, playlists,
hidden songbooks, theme, font, accent, local song edits and chord charts.

Routes:

- `GET /api/account/config` → `{ google, sync, googleClientId }` (`googleClientId` is
  the web client ID used as the native server client ID when Google is enabled)
- `GET /api/account/sync` → `{ version, data, updatedAt }` (session required)
- `POST /api/account/sync` with `{ data, baseVersion }` → `{ version, updatedAt }`;
  returns `409` with the latest snapshot when the version moved

Run the app-owned migration before deploying:

```sh
npx wrangler d1 migrations apply labu-staging --remote --config workers/api/wrangler.jsonc
# production
npx wrangler d1 migrations apply labu-prod --remote --config workers/api/wrangler.prod.jsonc
```

No Google OAuth client credentials are present in this repository or `.env`.
The Worker enables the Google provider when both secrets are supplied:

```sh
npx wrangler secret put GOOGLE_CLIENT_IDS --config workers/api/wrangler.jsonc
npx wrangler secret put GOOGLE_CLIENT_SECRET --config workers/api/wrangler.jsonc
```

`GOOGLE_CLIENT_IDS` is a comma-separated list with the website client first
(the first ID is the website button and the native app's server client ID).
Register both callback URLs —
`https://api.labu.lengkhawm.online/api/auth/callback/google` and
`https://api-staging.labu.lengkhawm.online/api/auth/callback/google` — as web
redirect URIs. For the Android app, also create an Android OAuth client in the
same Google Cloud project with package `org.khristianlabu.app` and the release
signing SHA-1 (add the Play App Signing SHA-1 if distributed by Play). Also set
the website origins in `CORS_ORIGINS` (already includes `https://labu.lengkhawm.online`,
`https://staging.labu.lengkhawm.online`, and `https://localhost` for the
Capacitor WebView). Until the secrets are set, the account menu shows that Google
sign-in is not configured and the allowlisted admin still uses the email/password
break-glass path. Login is live only after deploying the Worker and site with
these secrets.
