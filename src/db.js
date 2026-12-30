/**
 * Domain layer over src/store.js: settings, activity log, product mapping and
 * first-run seeding. Everything here is async because the Postgres backend is
 * async; the SQLite backend resolves immediately.
 */

import path from 'node:path';
import { all, get, run, insert, countOf, nowIso, initSchema } from './store.js';

export { DATA_DIR, UPLOAD_DIR, getBackend, nowIso } from './store.js';
export { saveImage, readImage, deleteImage, newImageName, mimeFor } from './images.js';

let ready = null;

/** Create tables and seed demo data once per process. */
export function init() {
  if (!ready) ready = bootstrap();
  return ready;
}

async function bootstrap() {
  await initSchema();
  await seedIfEmpty();
  return true;
}

export async function getSetting(key, fallback = '') {
  const row = await get('SELECT value FROM settings WHERE key = ?', [key]);
  return row && row.value !== null && row.value !== undefined ? row.value : fallback;
}

export async function setSetting(key, value) {
  await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
    key,
    String(value),
  ]);
}

export async function allSettings() {
  const rows = await all('SELECT key, value FROM settings', []);
  const out = {};
  for (const r of rows) out[r.key] = r.value;
  return out;
}

export async function logActivity(event, detail = '') {
  await run('INSERT INTO activity (event, detail) VALUES (?, ?)', [event, detail]);
}

export async function listActivity(limit = 15) {
  return all('SELECT * FROM activity ORDER BY id DESC LIMIT ?', [Math.max(1, Math.min(Number(limit) || 15, 100))]);
}

export function mapProduct(row) {
  if (!row) return row;
  return {
    ...row,
    imageUrl: row.image ? `/uploads/${path.basename(String(row.image))}` : '',
  };
}

/* ---------------- products / collections / posts ---------------- */

export async function findProduct(id) {
  return get('SELECT * FROM products WHERE id = ?', [Number(id)]);
}

export async function listProducts(search = '') {
  if (search) {
    const like = `%${search}%`;
    return all(
      'SELECT * FROM products WHERE LOWER(name) LIKE LOWER(?) OR LOWER(details) LIKE LOWER(?) ORDER BY updated_at DESC, id DESC',
      [like, like]
    );
  }
  return all('SELECT * FROM products ORDER BY id DESC', []);
}

export async function createProduct({ name, price, currency, details, image }) {
  return insert('INSERT INTO products (name, price, currency, details, image) VALUES (?, ?, ?, ?, ?)', [
    name,
    price,
    currency,
    details,
    image || '',
  ]);
}

export async function updateProduct(id, { name, price, currency, details, image }) {
  await run('UPDATE products SET name=?, price=?, currency=?, details=?, image=?, updated_at=? WHERE id=?', [
    name,
    price,
    currency,
    details,
    image,
    nowIso(),
    Number(id),
  ]);
  return findProduct(id);
}

export async function deleteProduct(id) {
  await run('DELETE FROM products WHERE id = ?', [Number(id)]);
}

/** Products of a collection, in display order. */
export async function collectionProductRows(collectionId) {
  return all(
    `SELECT p.* FROM collection_products cp
     JOIN products p ON p.id = cp.product_id
     WHERE cp.collection_id = ?
     ORDER BY cp.position, p.id`,
    [Number(collectionId)]
  );
}

export async function findCollection(id) {
  return get('SELECT * FROM collections WHERE id = ?', [Number(id)]);
}

export async function listCollections() {
  return all('SELECT * FROM collections ORDER BY id DESC', []);
}

export async function createCollection({ name, description }) {
  return insert('INSERT INTO collections (name, description) VALUES (?, ?)', [name, description]);
}

export async function updateCollection(id, { name, description }) {
  await run('UPDATE collections SET name=?, description=? WHERE id=?', [
    name,
    description,
    Number(id),
  ]);
  return findCollection(id);
}

export async function deleteCollection(id) {
  await run('DELETE FROM collections WHERE id = ?', [Number(id)]);
}

export async function addProductToCollection(collectionId, productId) {
  const row = await get(
    'SELECT COALESCE(MAX(position), -1) AS m FROM collection_products WHERE collection_id = ?',
    [Number(collectionId)]
  );
  // ON CONFLICT DO NOTHING is the portable form of "INSERT OR IGNORE".
  await run(
    'INSERT INTO collection_products (collection_id, product_id, position) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
    [Number(collectionId), Number(productId), Number(row?.m ?? -1) + 1]
  );
}

export async function removeProductFromCollection(collectionId, productId) {
  await run('DELETE FROM collection_products WHERE collection_id = ? AND product_id = ?', [
    Number(collectionId),
    Number(productId),
  ]);
}

export async function reorderCollection(collectionId, productIds = []) {
  for (const [i, pid] of productIds.entries()) {
    await run('UPDATE collection_products SET position = ? WHERE collection_id = ? AND product_id = ?', [
      i,
      Number(collectionId),
      Number(pid),
    ]);
  }
}

/* ---------------- posts ---------------- */

export async function listPosts(limit = 200) {
  return all('SELECT * FROM posts ORDER BY id DESC LIMIT ?', [Number(limit)]);
}

export async function findPost(id) {
  return get('SELECT * FROM posts WHERE id = ?', [Number(id)]);
}

export async function listPostItems(postId) {
  return all('SELECT * FROM post_items WHERE post_id = ? ORDER BY id', [Number(postId)]);
}

export async function createPost({ collectionId, destination, groupId, mode, scheduledAt, nextRunAt }) {
  return insert(
    `INSERT INTO posts (collection_id, destination, group_id, mode, scheduled_at, next_run_at, status)
     VALUES (?, ?, ?, ?, ?, ?, 'pending')`,
    [Number(collectionId), destination, groupId, mode, scheduledAt || null, nextRunAt]
  );
}

export async function setPostStatus(id, patch) {
  const sets = ['status = ?'];
  const params = [patch.status];
  for (const key of ['rotation_index', 'next_run_at', 'last_error']) {
    if (patch[key] !== undefined) {
      sets.push(`${key} = ?`);
      params.push(patch[key]);
    }
  }
  params.push(Number(id));
  await run(`UPDATE posts SET ${sets.join(', ')} WHERE id = ?`, params);
}

export async function deletePost(id) {
  await run('DELETE FROM posts WHERE id = ?', [Number(id)]);
}

/**
 * Claim the posts that are due, atomically.
 *
 * A serverless deployment can tick from several places at once (a visitor's
 * request, a database cron, a retried invocation), and the same scheduled run
 * can even be delivered twice. Flipping pending -> running inside a single
 * RETURNING statement means whichever caller wins the row is the only one that
 * posts it, so a batch is never sent twice.
 */
export async function claimDuePosts(limit = 3, at = nowIso()) {
  const candidates = await all(
    `SELECT id FROM posts
     WHERE status = 'pending' AND (next_run_at IS NULL OR next_run_at <= ?)
     ORDER BY id
     LIMIT ?`,
    [at, Math.max(1, Math.min(Number(limit) || 3, 10))]
  );

  const claimed = [];
  for (const { id } of candidates) {
    // The status guard is what makes this a claim rather than an update: under a
    // concurrent tick Postgres re-checks it after taking the row lock and the
    // loser gets no row back. FOR UPDATE SKIP LOCKED would say the same thing,
    // but SQLite has no equivalent, and this SQL has to run on both.
    const won = await all(
      `UPDATE posts SET status = 'running', last_error = ''
       WHERE id = ? AND status = 'pending'
       RETURNING *`,
      [Number(id)]
    );
    if (won[0]) claimed.push(won[0]);
  }
  return claimed;
}

/* ---------------- aggregate counts ---------------- */

export async function stats() {
  const [products, collections, scheduled, posted, failed] = await Promise.all([
    countOf('SELECT COUNT(*) AS c FROM products', []),
    countOf('SELECT COUNT(*) AS c FROM collections', []),
    countOf("SELECT COUNT(*) AS c FROM posts WHERE status IN ('pending','running')", []),
    countOf("SELECT COUNT(*) AS c FROM post_items WHERE status = 'posted'", []),
    countOf("SELECT COUNT(*) AS c FROM post_items WHERE status = 'failed'", []),
  ]);
  return { products, collections, scheduled, posted, failed };
}

export async function markItemPosted(itemId, ref) {
  await run("UPDATE post_items SET status = 'posted', provider_ref = ?, posted_at = ? WHERE id = ?", [
    ref,
    nowIso(),
    Number(itemId),
  ]);
}

export async function markItemFailed(itemId, error) {
  await run("UPDATE post_items SET status = 'failed', error = ? WHERE id = ?", [
    String(error),
    Number(itemId),
  ]);
}

export async function createPostItem(postId, productId) {
  return insert('INSERT INTO post_items (post_id, product_id) VALUES (?, ?)', [
    Number(postId),
    Number(productId),
  ]);
}

/* ---------------- first run ---------------- */

export async function seedIfEmpty() {
  const existing = await countOf('SELECT COUNT(*) AS c FROM products', []);
  if (existing > 0) return false;

  const demo = [
    { name: 'Copperbelt Honey 1L', price: '65', currency: 'ZMW', details: 'Pure forest honey, naturally filtered. Straight from the Copperbelt.' },
    { name: 'Handwoven Tonga Basket', price: '140', currency: 'ZMW', details: 'Medium storage basket, handwoven reed. Each piece is unique.' },
    { name: 'Chitenge Wrap Dress', price: '220', currency: 'ZMW', details: 'Vibrant 6-yard chitenge dress, tailored to size on order.' },
    { name: 'Roasted Bamba Snack 250g', price: '35', currency: 'ZMW', details: 'Crunchy spiced bamba, perfect for school boxes and offices.' },
    { name: 'Kitwe Sunrise Coffee 500g', price: '95', currency: 'ZMW', details: 'Single-origin Copperbelt roast, medium grind, whole bean available.' },
    { name: 'Beeswax Candle Set (3)', price: '110', currency: 'ZMW', details: 'Hand-poured pure beeswax candles with cotton wicks.' },
  ];

  const ids = [];
  for (const p of demo) {
    ids.push(await createProduct({ ...p, image: '' }));
  }
  const colId = await createCollection({
    name: 'New Arrivals',
    description: 'Fresh stock to rotate through WhatsApp Status and Facebook Stories.',
  });
  for (const [i, pid] of ids.entries()) await addProductToCollection(colId, pid);

  await setSetting('business_name', 'My Business');
  await setSetting('currency', 'ZMW');
  await setSetting('rotation_batch_size', '3');
  await logActivity('setup', 'Effy started with sample products and a starter collection.');
  return true;
}
