/**
 * Product photo storage.
 *
 * SQLite backend  -> files under ./uploads (served by express.static)
 * Postgres backend -> images table as bytea, served by GET /uploads/:name,
 *                     because a serverless filesystem is read-only.
 *
 * The products.image column always holds just the storage name, so the same
 * rows work whichever backend is configured.
 */

import path from 'node:path';
import fs from 'node:fs';
import { all, get, run, insert, getBackend, imageDir } from './store.js';

const MIME_EXT = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
};

const EXT_MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

/**
 * Storage name for an upload. Some clients submit a Blob with no filename, so
 * the declared mime type is the fallback — without it the stored object would
 * have no extension and could not be served with a usable content-type.
 */
export function newImageName(originalName = '', mimetype = '') {
  let ext = path.extname(String(originalName || '')).toLowerCase().replace(/[^.\w]/g, '');
  if (!ext) ext = MIME_EXT[String(mimetype).toLowerCase()] || '';
  return `prod-${Date.now()}-${Math.round(Math.random() * 1e9)}${ext}`;
}

export function mimeFor(name) {
  return EXT_MIME[path.extname(String(name || '')).toLowerCase()] || 'application/octet-stream';
}

export async function saveImage(name, mimetype, data) {
  if (getBackend() === 'postgres') {
    await run('DELETE FROM images WHERE name = ?', [name]);
    await run('INSERT INTO images (name, mime, bytes) VALUES (?, ?, ?)', [
      name,
      String(mimetype || mimeFor(name)),
      Buffer.from(data),
    ]);
    return name;
  }
  fs.writeFileSync(path.join(imageDir(), path.basename(name)), Buffer.from(data));
  return name;
}

export async function readImage(name) {
  const safe = path.basename(String(name || ''));
  if (!safe) return null;
  if (getBackend() === 'postgres') {
    const row = await get('SELECT mime, bytes FROM images WHERE name = ?', [safe]);
    if (!row) return null;
    return { mime: row.mime, bytes: toBuffer(row.bytes) };
  }
  const full = path.join(imageDir(), safe);
  if (!fs.existsSync(full)) return null;
  return { mime: mimeFor(safe), bytes: fs.readFileSync(full) };
}

export async function deleteImage(name) {
  const safe = path.basename(String(name || ''));
  if (!safe) return;
  if (getBackend() === 'postgres') {
    await run('DELETE FROM images WHERE name = ?', [safe]);
    // Images referenced by a product that was replaced are unreferenced now;
    // drop any leftovers so the table does not grow without bound.
    const orphans = await all(
      `SELECT name FROM images
       WHERE name NOT IN (SELECT image FROM products WHERE image <> '')
       AND created_at < now() - interval '1 hour'`,
      []
    ).catch(() => []);
    for (const row of orphans) await run('DELETE FROM images WHERE name = ?', [row.name]).catch(() => {});
    return;
  }
  fs.promises.unlink(path.join(imageDir(), safe)).catch(() => {});
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Uint8Array) return Buffer.from(value);
  if (typeof value === 'string') {
    // Postgres hex format (\x89504e47…) or base64, depending on the driver.
    if (value.startsWith('\\x')) return Buffer.from(value.slice(2), 'hex');
    return Buffer.from(value, 'base64');
  }
  return Buffer.from([]);
}
