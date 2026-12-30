/**
 * Effy — HTTP API + SPA host.
 *
 * The Express app is exported as a factory so two entry points can share it:
 *   server.js   -> listens (local dev, self-hosting, polling scheduler)
 *   api/index.js -> one exported handler (Vercel / serverless)
 *
 * Storage is chosen by environment: DATABASE_URL switches SQLite (local files)
 * to Postgres (Supabase), which is what a read-only serverless filesystem needs.
 */

import express from 'express';
import multer from 'multer';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  init, getBackend, nowIso, stats, getSetting, setSetting, allSettings, logActivity, listActivity,
  mapProduct, listProducts, findProduct, createProduct, updateProduct, deleteProduct,
  listCollections, findCollection, createCollection, updateCollection, deleteCollection,
  collectionProductRows, addProductToCollection, removeProductFromCollection, reorderCollection,
  listPosts, findPost, listPostItems, createPost, setPostStatus, deletePost,
  saveImage, readImage, deleteImage, newImageName,
} from './src/db.js';
import { getConnections, sendProduct, DESTINATIONS } from './src/providers.js';
import { startScheduler, tickDuePosts } from './src/scheduler.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');

// Vercel rejects request bodies over ~4.5MB, so 4MB is the honest ceiling here.
const MAX_UPLOAD = Number(process.env.MAX_UPLOAD_BYTES || 4 * 1024 * 1024);
const DEST_SET = new Set(DESTINATIONS.map((d) => d.id));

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

async function productPayload(req, existing = null) {
  const { name, price, currency, details } = req.body || {};
  const pick = async (key, value) => {
    // A field absent from the request keeps its stored value (PATCH-like PUT).
    if (value !== undefined) return String(value);
    if (existing) return String(existing[key] ?? '');
    return key === 'currency' ? String(await getSetting('currency', 'ZMW')) : '';
  };
  const finalName = (await pick('name', name)).trim();
  if (!finalName) throw httpError(400, 'Product name is required.');
  return {
    name: finalName,
    price: (await pick('price', price)).trim(),
    currency: (await pick('currency', currency)).trim() || (await getSetting('currency', 'ZMW')),
    details: (await pick('details', details)).trim(),
  };
}

function collectionWithProducts(row, productRows) {
  const products = productRows.map(mapProduct);
  return { ...row, products, count: products.length };
}

function postWithMeta(row, col, items) {
  return {
    ...row,
    collection: col ? { id: col.id, name: col.name } : null,
    destinationLabel: DESTINATIONS.find((d) => d.id === row.destination)?.label || row.destination,
    items,
    postedCount: items.filter((i) => i.status === 'posted').length,
    failedCount: items.filter((i) => i.status === 'failed').length,
  };
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '2mb' }));
  app.use(express.urlencoded({ extended: true }));

  // Memory storage: on serverless the disk is read-only, so multer never writes
  // a file and the bytes go to the image store instead.
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD },
    fileFilter: (req, file, cb) => {
      if (/^image\//.test(file.mimetype)) cb(null, true);
      else cb(httpError(400, 'Only image files are allowed.'));
    },
  });

  // ---------- boot gate ----------
  // A cold serverless invocation must not serve a query before the schema exists.
  let bootError = null;
  const booted = init().catch((err) => {
    bootError = err;
    console.error('[effy] boot failed', err);
  });

  app.use('/api', async (req, res, next) => {
    if (req.path === '/health') return next(); // health must answer even when boot failed
    await booted;
    if (bootError) return next(httpError(503, `Effy could not start: ${bootError.message}`));
    next();
  });

  // ---------- opportunistic ticking ----------
  // A deployed Effy has no process polling on its own. Database cron hits
  // /api/tick, but a visitor arriving between ticks should still see posts go
  // out on time, so each request may wake the worker (throttled per instance).
  let lastTick = 0;
  const TICK_THROTTLE_MS = Number(process.env.TICK_THROTTLE_MS || 10_000);
  const wakeScheduler = () => {
    const now = Date.now();
    if (now - lastTick < TICK_THROTTLE_MS) return;
    lastTick = now;
    booted.then(() => tickDuePosts({ limit: 2 })).catch(() => {});
  };
  app.use('/api', (req, res, next) => {
    if (req.method === 'GET') wakeScheduler();
    next();
  });

  // ---------- meta ----------

  app.get('/api/health', async (req, res) => {
    await booted;
    try {
      if (bootError) throw bootError;
      res.set('Cache-Control', 'no-store');
      res.json({
        ok: true,
        backend: getBackend(),
        boot: 'complete',
        demo: getConnections().demo,
        stats: await stats(),
        maxUpload: MAX_UPLOAD,
        runtime: process.env.VERCEL ? 'vercel' : 'node',
      });
    } catch (err) {
      res.status(503).json({ ok: false, backend: getBackend(), error: String(err.message || err) });
    }
  });

  app.get('/api/stats', async (req, res) => res.json(await stats()));
  app.get('/api/connections', (req, res) => res.json(getConnections()));

  app.get('/api/settings', async (req, res) => {
    const stored = await allSettings();
    res.json({
      business_name: await getSetting('business_name', 'My Business'),
      currency: await getSetting('currency', 'ZMW'),
      rotation_batch_size: await getSetting('rotation_batch_size', '3'),
      group_id: await getSetting('group_id', ''),
      ...stored,
    });
  });

  app.post('/api/settings', async (req, res) => {
    const allowed = ['business_name', 'currency', 'rotation_batch_size', 'group_id'];
    const changed = allowed.filter((k) => req.body?.[k] !== undefined);
    for (const key of changed) await setSetting(key, String(req.body[key]).trim());
    await logActivity('settings updated', changed.join(', '));
    res.json({ ok: true });
  });

  app.get('/api/activity', async (req, res) => {
    res.json(await listActivity(req.query.limit || 15));
  });

  // ---------- products ----------

  app.get('/api/products', async (req, res) => {
    const rows = await listProducts(String(req.query.search || '').trim());
    res.json(rows.map(mapProduct));
  });

  app.get('/api/products/:id', async (req, res) => {
    const row = await findProduct(req.params.id);
    if (!row) throw httpError(404, 'Product not found.');
    res.json(mapProduct(row));
  });

  app.post('/api/products', upload.single('image'), async (req, res) => {
    // productPayload throws before anything is stored, so a rejected upload leaves no trace.
    const data = await productPayload(req);
    if (req.file) data.image = await storeUpload(req.file);
    const id = await createProduct(data);
    const row = await findProduct(id);
    await logActivity('product added', data.name);
    res.status(201).json(mapProduct(row));
  });

  app.put('/api/products/:id', upload.single('image'), async (req, res) => {
    const existing = await findProduct(req.params.id);
    if (!existing) throw httpError(404, 'Product not found.');
    const data = await productPayload(req, existing);
    if (req.file) {
      await deleteImage(existing.image);
      data.image = await storeUpload(req.file);
    } else {
      data.image = existing.image;
    }
    const row = await updateProduct(existing.id, data);
    await logActivity('product updated', data.name);
    res.json(mapProduct(row));
  });

  app.delete('/api/products/:id', async (req, res) => {
    const existing = await findProduct(req.params.id);
    if (!existing) throw httpError(404, 'Product not found.');
    await deleteProduct(existing.id);
    await deleteImage(existing.image);
    await logActivity('product deleted', existing.name);
    res.json({ ok: true });
  });

  // ---------- collections ----------

  app.get('/api/collections', async (req, res) => {
    const rows = await listCollections();
    const out = [];
    for (const row of rows) out.push(collectionWithProducts(row, await collectionProductRows(row.id)));
    res.json(out);
  });

  app.post('/api/collections', async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name) throw httpError(400, 'Collection name is required.');
    const description = String(req.body?.description || '').trim();
    const id = await createCollection({ name, description });
    const row = await findCollection(id);
    await logActivity('collection created', name);
    res.status(201).json(collectionWithProducts(row, await collectionProductRows(row.id)));
  });

  app.put('/api/collections/:id', async (req, res) => {
    const existing = await findCollection(req.params.id);
    if (!existing) throw httpError(404, 'Collection not found.');
    const name = String(req.body?.name || '').trim();
    if (!name) throw httpError(400, 'Collection name is required.');
    const row = await updateCollection(existing.id, { name, description: String(req.body?.description || '').trim() });
    await logActivity('collection updated', name);
    res.json(collectionWithProducts(row, await collectionProductRows(row.id)));
  });

  app.delete('/api/collections/:id', async (req, res) => {
    const existing = await findCollection(req.params.id);
    if (!existing) throw httpError(404, 'Collection not found.');
    await deleteCollection(existing.id);
    await logActivity('collection deleted', existing.name);
    res.json({ ok: true });
  });

  app.post('/api/collections/:id/products', async (req, res) => {
    const colId = Number(req.params.id);
    const col = await findCollection(colId);
    if (!col) throw httpError(404, 'Collection not found.');
    const product = await findProduct(req.body?.productId);
    if (!product) throw httpError(404, 'Product not found.');
    await addProductToCollection(colId, product.id);
    await logActivity('product added to collection', `${product.name} → ${col.name}`);
    res.json(collectionWithProducts(col, await collectionProductRows(colId)));
  });

  app.delete('/api/collections/:id/products/:productId', async (req, res) => {
    const colId = Number(req.params.id);
    await removeProductFromCollection(colId, req.params.productId);
    const col = await findCollection(colId);
    if (!col) throw httpError(404, 'Collection not found.');
    res.json(collectionWithProducts(col, await collectionProductRows(colId)));
  });

  app.post('/api/collections/:id/reorder', async (req, res) => {
    const colId = Number(req.params.id);
    const ids = Array.isArray(req.body?.productIds) ? req.body.productIds.map(Number) : [];
    await reorderCollection(colId, ids);
    const col = await findCollection(colId);
    if (!col) throw httpError(404, 'Collection not found.');
    res.json(collectionWithProducts(col, await collectionProductRows(colId)));
  });

  // ---------- posts ----------

  async function decorate(rows) {
    const out = [];
    for (const row of rows) {
      const col = row.collection_id ? await findCollection(row.collection_id) : null;
      out.push(postWithMeta(row, col, await listPostItems(row.id)));
    }
    return out;
  }

  app.get('/api/posts', async (req, res) => {
    res.json(await decorate(await listPosts(200)));
  });

  app.post('/api/posts', async (req, res) => {
    const collectionId = Number(req.body?.collectionId);
    const col = await findCollection(collectionId);
    if (!col) throw httpError(404, 'Choose a collection first.');

    const destinations = Array.isArray(req.body?.destinations) ? req.body.destinations : [];
    const valid = destinations.filter((d) => DEST_SET.has(d.destination));
    if (valid.length === 0) throw httpError(400, 'Choose at least one destination.');

    const mode = ['now', 'later', 'daily'].includes(req.body.mode) ? req.body.mode : 'now';
    const scheduledAt = req.body.scheduledAt || null;
    const nextRun = computeNextRun(mode, scheduledAt);
    const defaultGroup = await getSetting('group_id', '');

    const ids = [];
    for (const dest of valid) {
      ids.push(await createPost({
        collectionId,
        destination: dest.destination,
        groupId: String(dest.groupId || defaultGroup || ''),
        mode,
        scheduledAt,
        nextRunAt: nextRun,
      }));
    }
    await logActivity('post scheduled', `${col.name} → ${valid.map((d) => d.destination).join(', ')} (${mode})`);

    // "Post now" should feel now, even between scheduler ticks.
    if (mode === 'now') {
      lastTick = 0;
      await tickDuePosts({ limit: Math.max(2, ids.length) });
    }
    const rows = [];
    for (const id of ids) rows.push(await findPost(id));
    res.status(201).json(await decorate(rows));
  });

  app.post('/api/posts/:id/cancel', async (req, res) => {
    const post = await findPost(req.params.id);
    if (!post) throw httpError(404, 'Post not found.');
    await setPostStatus(post.id, { status: 'cancelled', next_run_at: null });
    await logActivity('post cancelled', `#${post.id}`);
    res.json({ ok: true });
  });

  app.delete('/api/posts/:id', async (req, res) => {
    const post = await findPost(req.params.id);
    if (!post) throw httpError(404, 'Post not found.');
    await deletePost(post.id);
    res.json({ ok: true });
  });

  app.post('/api/test-post', async (req, res) => {
    const destination = String(req.body?.destination || 'whatsapp_status');
    if (!DEST_SET.has(destination)) throw httpError(400, 'Unknown destination.');
    const rows = await listProducts();
    const product = mapProduct(rows[rows.length - 1]);
    if (!product) throw httpError(400, 'Add a product first.');
    try {
      const ref = await sendProduct({
        destination,
        groupId: req.body?.groupId || (await getSetting('group_id', '')),
        product,
      });
      await logActivity('test post', `${destination} → ${ref}`);
      res.json({ ok: true, ref });
    } catch (err) {
      res.status(502).json({ ok: false, error: String(err.message || err) });
    }
  });

  // ---------- scheduler endpoint ----------
  // Called by database cron (and by hand). Guarded by a shared secret.
  app.post('/api/tick', async (req, res) => {
    const secret = process.env.TICK_SECRET;
    const bearer = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    const supplied = String(req.get('x-effy-tick') || req.query.key || req.body?.key || bearer || '');
    // Without a configured secret the endpoint stays open (local dev); a
    // deployment must set one, since it triggers real posting work.
    if (secret && supplied !== secret) throw httpError(401, 'Bad tick secret.');
    lastTick = Date.now();
    const result = await tickDuePosts({ limit: Number(req.body?.limit || 3) });
    res.json({ ok: true, ...result, at: nowIso() });
  });
  app.get('/api/tick', (req, res) => res.status(405).json({ error: 'Use POST for /api/tick' }));

  // ---------- static ----------

  app.use('/api', (req, res) => res.status(404).json({ error: `No such endpoint: ${req.method} ${req.path}` }));

  // SQLite keeps photos on disk (cheap, cacheable); Postgres serves them from
  // the images table, so the route below is the only source there.
  if (getBackend() === 'sqlite') {
    app.use('/uploads', express.static(path.join(__dirname, 'uploads'), { maxAge: '7d' }));
  }
  app.get('/uploads/:name', async (req, res) => {
    const found = await readImage(req.params.name);
    if (!found) throw httpError(404, 'Image not found.');
    res.set('Content-Type', found.mime);
    res.set('Cache-Control', 'public, max-age=604800, immutable');
    res.send(found.bytes);
  });

  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: getBackend() === 'sqlite' ? 0 : '1h' }));

  // SPA fallback — any non-API, non-asset path serves the shell.
  app.get(/^(?!\/api|\/uploads).*/, (req, res, nextAttempt) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'), (err) => {
      if (err) nextAttempt(err);
    });
  });

  // ---------- errors ----------

  app.use((err, req, res, nextHandler) => {
    const aborted = /request aborted|aborted|multipart/i.test(String(err && err.message));
    if (aborted) return res.status(400).json({ error: 'Upload was interrupted.' });
    const status = err.status || (err instanceof multer.MulterError ? 400 : 500);
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: `Images must be under ${Math.round(MAX_UPLOAD / 1024 / 1024)}MB.` });
    }
    if (status >= 500) console.error(err);
    if (res.headersSent) return nextHandler(err);
    res.status(status).json({ error: err.message || 'Something went wrong.' });
  });

  return app;
}

async function storeUpload(file) {
  const name = newImageName(file.originalname, file.mimetype);
  await saveImage(name, file.mimetype, file.buffer);
  return name;
}

/* ---------------- local entry point ---------------- */

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  const PORT = process.env.PORT || 3000;
  const app = createApp();
  init()
    .then(() => {
      app.listen(PORT, '0.0.0.0', () => {
        console.log(`[effy] server listening on http://0.0.0.0:${PORT}`);
        console.log(`[effy] storage backend: ${getBackend()}`);
        if (getBackend() === 'sqlite') startScheduler(15000);
      });
    })
    .catch((err) => {
      console.error('[effy] failed to start', err);
      process.exit(1);
    });
}
