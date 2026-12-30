import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DATA_DIR = path.join(__dirname, '..', 'data');
export const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'effy.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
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
`);

export function getSetting(key, fallback = '') {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function setSetting(key, value) {
  db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `).run(key, String(value));
}

export function logActivity(event, detail = '') {
  db.prepare('INSERT INTO activity (event, detail) VALUES (?, ?)').run(event, detail);
}

export function allSettings() {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export function mapProduct(row) {
  if (!row) return row;
  return {
    ...row,
    imageUrl: row.image ? `/uploads/${path.basename(row.image)}` : '',
  };
}

export function seedIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (count > 0) return;

  const demo = [
    { name: 'Copperbelt Honey 1L', price: '65', currency: 'ZMW', details: 'Pure forest honey, naturally filtered. Straight from the Copperbelt.' },
    { name: 'Handwoven Tonga Basket', price: '140', currency: 'ZMW', details: 'Medium storage basket, handwoven reed. Each piece is unique.' },
    { name: 'Chitenge Wrap Dress', price: '220', currency: 'ZMW', details: 'Vibrant 6-yard chitenge dress, tailored to size on order.' },
    { name: 'Roasted Bamba Snack 250g', price: '35', currency: 'ZMW', details: 'Crunchy spiced bamba, perfect for school boxes and offices.' },
    { name: 'Kitwe Sunrise Coffee 500g', price: '95', currency: 'ZMW', details: 'Single-origin Copperbelt roast, medium grind, whole bean available.' },
    { name: 'Beeswax Candle Set (3)', price: '110', currency: 'ZMW', details: 'Hand-poured pure beeswax candles with cotton wicks.' },
  ];
  const insert = db.prepare('INSERT INTO products (name, price, currency, details) VALUES (?, ?, ?, ?)');
  const ids = [];
  for (const p of demo) {
    const info = insert.run(p.name, p.price, p.currency, p.details);
    ids.push(Number(info.lastInsertRowid));
  }
  db.prepare('INSERT INTO collections (name, description) VALUES (?, ?)')
    .run('New Arrivals', 'Fresh stock to rotate through WhatsApp Status and Facebook Stories.');
  const colId = Number(db.prepare('SELECT last_insert_rowid() AS id').get().id);
  const link = db.prepare('INSERT INTO collection_products (collection_id, product_id, position) VALUES (?, ?, ?)');
  ids.forEach((pid, i) => link.run(colId, pid, i));

  setSetting('business_name', 'My Business');
  setSetting('currency', 'ZMW');
  setSetting('rotation_batch_size', '3');
  logActivity('setup', 'Effy started with sample products and a starter collection.');
}
