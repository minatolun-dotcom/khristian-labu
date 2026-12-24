-- Private per-user snapshots for website account sync (favourites, playlists,
-- settings and local edits). One row per Better Auth user; only the signed-in
-- user can read or write their own row.
CREATE TABLE IF NOT EXISTS user_sync (
  user_id    TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  version    INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL
);
