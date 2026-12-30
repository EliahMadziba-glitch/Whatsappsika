import express from 'express';
import multer from 'multer';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  db, UPLOAD_DIR, getSetting, setSetting, allSettings, logActivity, mapProduct, seedIfEmpty,
} from './src/db.js';
import { getConnections, sendProduct, DESTINATIONS } from './src/providers.js';
import { startScheduler } from './src/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

seedIfEmpty();

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const MIME_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/jpg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'image/avif': '.avif', 'image/svg+xml': '.svg' };
    let ext = path.extname(file.originalname || '').toLowerCase().replace(/[^.\w]/g, '');
    // Some clients submit a Blob with no filename; fall back to the declared mime type
    // so the stored file is always servable with the right content-type.
    if (!ext) ext = MIME_EXT[String(file.mimetype).toLowerCase()] || '';
    cb(null, `prod-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) cb(null, true);
    else cb(new Error('Only image files are allowed.'));
  },
});

const app = express();
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));

// ---------- helpers ----------

function removeImageFile(imagePath) {
  if (!imagePath) return;
  const full = path.join(UPLOAD_DIR, path.basename(imagePath));
  fs.promises.unlink(full).catch(() => {});
}

function productPayload(req, existing = null) {
  const { name, price, currency, details } = req.body;
  const pick = (key, value) => {
    // A field that is absent from the request keeps its stored value (PATCH-like PUT).
    if (value === undefined && existing) return String(existing[key] ?? '');
    return value === undefined ? '' : String(value);
  };
  const finalName = pick('name', name).trim();
  if (!finalName) throw httpError(400, 'Product name is required.');
  return {
    name: finalName,
    price: pick('price', price).trim(),
    currency: (pick('currency', currency).trim() || getSetting('currency', 'ZMW')),
    details: pick('details', details).trim(),
  };
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

function computeNextRun(mode, scheduledAt) {
  const now = new Date();
  if (mode === 'now') return now.toISOString();
  if (mode === 'later') {
    if (!scheduledAt) throw httpError(400, 'Pick a date and time for the post.');
    const d = new Date(scheduledAt);
    if (Number.isNaN(d.getTime())) throw httpError(400, 'Invalid schedule date.');
    return d.toISOString();
  }
  if (mode === 'daily') {
    const base = scheduledAt ? new Date(scheduledAt) : now;
    const next = new Date(now);
    next.setHours(base.getHours(), base.getMinutes(), 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    return next.toISOString();
  }
  throw httpError(400, 'Unknown posting mode.');
}

const DEST_SET = new Set(DESTINATIONS.map((d) => d.id));

// ---------- stats / meta ----------

app.get('/api/stats', (req, res) => {
  const products = db.prepare('SELECT COUNT(*) c FROM products').get().c;
  const collections = db.prepare('SELECT COUNT(*) c FROM collections').get().c;
  const scheduled = db.prepare("SELECT COUNT(*) c FROM posts WHERE status IN ('pending','running')").get().c;
  const posted = db.prepare("SELECT COUNT(*) c FROM post_items WHERE status='posted'").get().c;
  const failed = db.prepare("SELECT COUNT(*) c FROM post_items WHERE status='failed'").get().c;
  res.json({ products, collections, scheduled, posted, failed });
});

app.get('/api/connections', (req, res) => res.json(getConnections()));

app.get('/api/settings', (req, res) => {
  res.json({
    business_name: getSetting('business_name', 'My Business'),
    currency: getSetting('currency', 'ZMW'),
    rotation_batch_size: getSetting('rotation_batch_size', '3'),
    group_id: getSetting('group_id', ''),
    ...allSettings(),
  });
});

app.post('/api/settings', (req, res) => {
  const allowed = ['business_name', 'currency', 'rotation_batch_size', 'group_id'];
  for (const key of allowed) {
    if (req.body[key] !== undefined) setSetting(key, String(req.body[key]).trim());
  }
  logActivity('settings updated', Object.keys(req.body).filter((k) => allowed.includes(k)).join(', '));
  res.json({ ok: true });
});

app.get('/api/activity', (req, res) => {
  const limit = Math.min(parseInt(req.query.limit || '15', 10) || 15, 100);
  const rows = db.prepare('SELECT * FROM activity ORDER BY id DESC LIMIT ?').all(limit);
  res.json(rows);
});

// ---------- products ----------

app.get('/api/products', (req, res) => {
  const search = String(req.query.search || '').trim();
  let rows;
  if (search) {
    rows = db.prepare(
      'SELECT * FROM products WHERE name LIKE ? OR details LIKE ? ORDER BY updated_at DESC, id DESC'
    ).all(`%${search}%`, `%${search}%`);
  } else {
    rows = db.prepare('SELECT * FROM products ORDER BY id DESC').all();
  }
  res.json(rows.map(mapProduct));
});

app.get('/api/products/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Product not found.' });
  res.json(mapProduct(row));
});

app.post('/api/products', upload.single('image'), (req, res) => {
  let data;
  try {
    data = productPayload(req);
  } catch (err) {
    removeImageFile(req.file && req.file.filename);
    throw err;
  }
  if (req.file) data.image = req.file.filename;
  const info = db.prepare(
    'INSERT INTO products (name, price, currency, details, image) VALUES (?, ?, ?, ?, ?)'
  ).run(data.name, data.price, data.currency, data.details, data.image || '');
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(info.lastInsertRowid));
  logActivity('product added', data.name);
  res.status(201).json(mapProduct(row));
});

app.put('/api/products/:id', upload.single('image'), (req, res) => {
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!existing) {
    removeImageFile(req.file && req.file.filename);
    throw httpError(404, 'Product not found.');
  }
  let data;
  try {
    data = productPayload(req, existing);
  } catch (err) {
    removeImageFile(req.file && req.file.filename);
    throw err;
  }
  if (req.file) {
    removeImageFile(existing.image);
    data.image = req.file.filename;
  } else {
    data.image = existing.image;
  }
  db.prepare(
    "UPDATE products SET name=?, price=?, currency=?, details=?, image=?, updated_at=datetime('now') WHERE id=?"
  ).run(data.name, data.price, data.currency, data.details, data.image, existing.id);
  const row = db.prepare('SELECT * FROM products WHERE id = ?').get(existing.id);
  logActivity('product updated', data.name);
  res.json(mapProduct(row));
});

app.delete('/api/products/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!existing) throw httpError(404, 'Product not found.');
  db.prepare('DELETE FROM products WHERE id = ?').run(existing.id);
  removeImageFile(existing.image);
  logActivity('product deleted', existing.name);
  res.json({ ok: true });
});

// ---------- collections ----------

function collectionWithProducts(row) {
  const products = db.prepare(`
    SELECT p.* FROM collection_products cp
    JOIN products p ON p.id = cp.product_id
    WHERE cp.collection_id = ?
    ORDER BY cp.position, p.id
  `).all(row.id).map(mapProduct);
  return { ...row, products, count: products.length };
}

app.get('/api/collections', (req, res) => {
  const rows = db.prepare('SELECT * FROM collections ORDER BY id DESC').all();
  res.json(rows.map(collectionWithProducts));
});

app.post('/api/collections', (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) throw httpError(400, 'Collection name is required.');
  const description = String(req.body.description || '').trim();
  const info = db.prepare('INSERT INTO collections (name, description) VALUES (?, ?)').run(name, description);
  const row = db.prepare('SELECT * FROM collections WHERE id = ?').get(Number(info.lastInsertRowid));
  logActivity('collection created', name);
  res.status(201).json(collectionWithProducts(row));
});

app.put('/api/collections/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM collections WHERE id = ?').get(Number(req.params.id));
  if (!existing) throw httpError(404, 'Collection not found.');
  const name = String(req.body.name || '').trim();
  if (!name) throw httpError(400, 'Collection name is required.');
  db.prepare('UPDATE collections SET name=?, description=? WHERE id=?')
    .run(name, String(req.body.description || '').trim(), existing.id);
  const row = db.prepare('SELECT * FROM collections WHERE id = ?').get(existing.id);
  logActivity('collection updated', name);
  res.json(collectionWithProducts(row));
});

app.delete('/api/collections/:id', (req, res) => {
  const existing = db.prepare('SELECT * FROM collections WHERE id = ?').get(Number(req.params.id));
  if (!existing) throw httpError(404, 'Collection not found.');
  db.prepare('DELETE FROM collections WHERE id = ?').run(existing.id);
  logActivity('collection deleted', existing.name);
  res.json({ ok: true });
});

app.post('/api/collections/:id/products', (req, res) => {
  const colId = Number(req.params.id);
  const col = db.prepare('SELECT * FROM collections WHERE id = ?').get(colId);
  if (!col) throw httpError(404, 'Collection not found.');
  const productId = Number(req.body.productId);
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(productId);
  if (!product) throw httpError(404, 'Product not found.');
  const maxPos = db.prepare('SELECT COALESCE(MAX(position), -1) m FROM collection_products WHERE collection_id = ?').get(colId).m;
  db.prepare('INSERT OR IGNORE INTO collection_products (collection_id, product_id, position) VALUES (?, ?, ?)')
    .run(colId, productId, maxPos + 1);
  logActivity('product added to collection', `${product.name} → ${col.name}`);
  res.json(collectionWithProducts(col));
});

app.delete('/api/collections/:id/products/:productId', (req, res) => {
  const colId = Number(req.params.id);
  const productId = Number(req.params.productId);
  db.prepare('DELETE FROM collection_products WHERE collection_id=? AND product_id=?').run(colId, productId);
  const col = db.prepare('SELECT * FROM collections WHERE id = ?').get(colId);
  res.json(collectionWithProducts(col));
});

app.post('/api/collections/:id/reorder', (req, res) => {
  const colId = Number(req.params.id);
  const ids = Array.isArray(req.body.productIds) ? req.body.productIds.map(Number) : [];
  const stmt = db.prepare('UPDATE collection_products SET position=? WHERE collection_id=? AND product_id=?');
  ids.forEach((pid, i) => stmt.run(i, colId, pid));
  const col = db.prepare('SELECT * FROM collections WHERE id = ?').get(colId);
  res.json(collectionWithProducts(col));
});

// ---------- posts ----------

function postWithMeta(row) {
  const col = row.collection_id
    ? db.prepare('SELECT id, name FROM collections WHERE id = ?').get(row.collection_id)
    : null;
  const items = db.prepare('SELECT * FROM post_items WHERE post_id = ? ORDER BY id').all(row.id);
  return {
    ...row,
    collection: col,
    destinationLabel: DESTINATIONS.find((d) => d.id === row.destination)?.label || row.destination,
    items,
    postedCount: items.filter((i) => i.status === 'posted').length,
    failedCount: items.filter((i) => i.status === 'failed').length,
  };
}

app.get('/api/posts', (req, res) => {
  const rows = db.prepare('SELECT * FROM posts ORDER BY id DESC LIMIT 200').all();
  res.json(rows.map(postWithMeta));
});

app.post('/api/posts', (req, res) => {
  const collectionId = Number(req.body.collectionId);
  const col = db.prepare('SELECT * FROM collections WHERE id = ?').get(collectionId);
  if (!col) throw httpError(404, 'Choose a collection first.');

  const destinations = Array.isArray(req.body.destinations) ? req.body.destinations : [];
  const valid = destinations.filter((d) => DEST_SET.has(d.destination));
  if (valid.length === 0) throw httpError(400, 'Choose at least one destination.');

  const mode = ['now', 'later', 'daily'].includes(req.body.mode) ? req.body.mode : 'now';
  const scheduledAt = req.body.scheduledAt || null;
  const nextRun = computeNextRun(mode, scheduledAt);

  const created = [];
  for (const dest of valid) {
    const info = db.prepare(`
      INSERT INTO posts (collection_id, destination, group_id, mode, scheduled_at, next_run_at, status)
      VALUES (?, ?, ?, ?, ?, ?, 'pending')
    `).run(
      collectionId,
      dest.destination,
      String(dest.groupId || getSetting('group_id', '') || ''),
      mode,
      scheduledAt,
      nextRun
    );
    const row = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(info.lastInsertRowid));
    created.push(postWithMeta(row));
  }
  logActivity(
    'post scheduled',
    `${col.name} → ${created.map((c) => c.destinationLabel).join(', ')} (${mode})`
  );
  res.status(201).json(created);
});

app.post('/api/posts/:id/cancel', (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(req.params.id));
  if (!post) throw httpError(404, 'Post not found.');
  db.prepare("UPDATE posts SET status='cancelled', next_run_at=NULL WHERE id=?").run(post.id);
  logActivity('post cancelled', `#${post.id}`);
  res.json({ ok: true });
});

app.delete('/api/posts/:id', (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(Number(req.params.id));
  if (!post) throw httpError(404, 'Post not found.');
  db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
  res.json({ ok: true });
});

app.post('/api/test-post', async (req, res) => {
  const destination = String(req.body.destination || 'whatsapp_status');
  if (!DEST_SET.has(destination)) throw httpError(400, 'Unknown destination.');
  const product = mapProduct(db.prepare('SELECT * FROM products ORDER BY id LIMIT 1').get());
  try {
    const ref = await sendProduct({ destination, groupId: req.body.groupId || getSetting('group_id', ''), product });
    logActivity('test post', `${destination} → ${ref}`);
    res.json({ ok: true, ref });
  } catch (err) {
    res.status(502).json({ ok: false, error: String(err.message || err) });
  }
});

// ---------- static ----------

// Any unmatched /api/* path answers as JSON, never as the SPA shell.
app.use('/api', (req, res) => res.status(404).json({ error: `No such endpoint: ${req.method} ${req.originalUrl}` }));

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.use(express.static(PUBLIC_DIR));

app.get(/^\/(?!api|uploads).*/, (req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ---------- errors ----------

app.use((err, req, res, next) => {
  // A client that hangs up mid-upload aborts the multipart stream; that is not a server fault.
  const aborted = /request aborted|aborted/i.test(String(err && err.message));
  if (aborted) {
    removeImageFile(req.file && req.file.filename);
    return res.status(400).json({ error: 'Upload was interrupted.' });
  }
  const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || 'Something went wrong.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[effy] server listening on http://0.0.0.0:${PORT}`);
  startScheduler(15000);
});
