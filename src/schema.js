/**
 * Schema per backend. Same columns, same names, same defaults in meaning —
 * only the dialect differs (identity columns, timestamp types).
 *
 * `images` is only used by the Postgres backend: serverless filesystems are
 * read-only, so uploaded product photos live in the database and are served by
 * GET /uploads/:name. SQLite keeps them on disk in ./uploads.
 */

const SHARED = {
  sqlite: `
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  price TEXT DEFAULT '',
  currency TEXT DEFAULT 'ZMW',
  details TEXT DEFAULT '',
  image TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  updated_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS collection_products (
  collection_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  position INTEGER DEFAULT 0,
  PRIMARY KEY (collection_id, product_id),
  FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  collection_id INTEGER,
  destination TEXT NOT NULL,
  group_id TEXT DEFAULT '',
  mode TEXT NOT NULL,
  scheduled_at TEXT,
  next_run_at TEXT,
  status TEXT DEFAULT 'pending',
  rotation_index INTEGER DEFAULT 0,
  last_error TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY (collection_id) REFERENCES collections(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS post_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL,
  product_id INTEGER NOT NULL,
  status TEXT DEFAULT 'pending',
  provider_ref TEXT DEFAULT '',
  error TEXT DEFAULT '',
  posted_at TEXT,
  FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event TEXT NOT NULL,
  detail TEXT DEFAULT '',
  created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS posts_due_idx ON posts (status, next_run_at);
`,

  postgres: `
CREATE TABLE IF NOT EXISTS products (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  price text DEFAULT '',
  currency text DEFAULT 'ZMW',
  details text DEFAULT '',
  image text DEFAULT '',
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collections (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name text NOT NULL,
  description text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS collection_products (
  collection_id int NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  position int DEFAULT 0,
  PRIMARY KEY (collection_id, product_id)
);

CREATE TABLE IF NOT EXISTS posts (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  collection_id int REFERENCES collections(id) ON DELETE SET NULL,
  destination text NOT NULL,
  group_id text DEFAULT '',
  mode text NOT NULL,
  scheduled_at timestamptz,
  next_run_at timestamptz,
  status text DEFAULT 'pending',
  rotation_index int DEFAULT 0,
  last_error text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS post_items (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  post_id int NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  product_id int NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  status text DEFAULT 'pending',
  provider_ref text DEFAULT '',
  error text DEFAULT '',
  posted_at timestamptz
);

CREATE TABLE IF NOT EXISTS settings (
  key text PRIMARY KEY,
  value text
);

CREATE TABLE IF NOT EXISTS activity (
  id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event text NOT NULL,
  detail text DEFAULT '',
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS images (
  name text PRIMARY KEY,
  mime text NOT NULL,
  bytes bytea NOT NULL,
  created_at timestamptz DEFAULT now()
);

CREATE INDEX IF NOT EXISTS posts_due_idx ON posts (status, next_run_at);
`,
};

export function ddl(backend) {
  return SHARED[backend] ?? SHARED.sqlite;
}

/** Postgres-only: let the database wake Effy's scheduler every minute. */
export const schedulerExtensions = `
CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;
`;
