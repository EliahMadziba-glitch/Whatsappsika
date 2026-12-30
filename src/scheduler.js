import { db, getSetting, logActivity } from './db.js';
import { sendProduct } from './providers.js';

const DEST_LABEL = {
  whatsapp_status: 'WhatsApp Status',
  whatsapp_group: 'WhatsApp Group',
  facebook_story: 'Facebook Story',
};

function nextDailyTime(scheduledAt) {
  const base = scheduledAt ? new Date(scheduledAt) : new Date();
  const [h, m] = (base.getHours() + ':' + base.getMinutes()).split(':').map(Number);
  const now = new Date();
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setHours(h || 9, m || 0, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}

export async function runPost(post) {
  const items = db.prepare(`
    SELECT p.* FROM collection_products cp
    JOIN products p ON p.id = cp.product_id
    WHERE cp.collection_id = ?
    ORDER BY cp.position, p.id
  `).all(post.collection_id);

  let pool = items;
  if (pool.length === 0) {
    // Rotation also draws from the in-app gallery when the collection is empty.
    pool = db.prepare('SELECT * FROM products ORDER BY id').all();
  }
  if (pool.length === 0) {
    db.prepare("UPDATE posts SET status='failed', last_error=? WHERE id=?")
      .run('No products available to post.', post.id);
    logActivity('post failed', `#${post.id} — no products available.`);
    return;
  }

  const batchSize = Math.max(1, parseInt(getSetting('rotation_batch_size', '3'), 10) || 3);
  const start = (post.rotation_index || 0) % pool.length;
  const chosen = [];
  for (let i = 0; i < Math.min(batchSize, pool.length); i++) {
    chosen.push(pool[(start + i) % pool.length]);
  }

  db.prepare("UPDATE posts SET status='running', last_error='' WHERE id=?").run(post.id);

  let ok = 0;
  let failed = 0;
  for (const product of chosen) {
    const info = db.prepare('INSERT INTO post_items (post_id, product_id) VALUES (?, ?)')
      .run(post.id, product.id);
    const itemId = Number(info.lastInsertRowid);
    try {
      const ref = await sendProduct({
        destination: post.destination,
        groupId: post.group_id,
        product,
      });
      db.prepare("UPDATE post_items SET status='posted', provider_ref=?, posted_at=datetime('now') WHERE id=?")
        .run(ref, itemId);
      ok++;
    } catch (err) {
      db.prepare("UPDATE post_items SET status='failed', error=? WHERE id=?")
        .run(String(err.message || err), itemId);
      failed++;
    }
  }

  const newIndex = (start + chosen.length) % pool.length;
  const col = post.collection_id
    ? db.prepare('SELECT name FROM collections WHERE id = ?').get(post.collection_id)
    : null;

  if (post.mode === 'daily') {
    const next = nextDailyTime(post.scheduled_at);
    db.prepare("UPDATE posts SET status='pending', rotation_index=?, next_run_at=? WHERE id=?")
      .run(newIndex, next.toISOString(), post.id);
    logActivity(
      'daily rotation',
      `#${post.id} ${col?.name || 'Collection'} → ${DEST_LABEL[post.destination] || post.destination}: ` +
      `${ok} posted, ${failed} failed. Next run ${next.toLocaleString()}.`
    );
  } else {
    db.prepare("UPDATE posts SET status='posted', rotation_index=?, next_run_at=NULL WHERE id=?")
      .run(newIndex, post.id);
    logActivity(
      'post completed',
      `#${post.id} ${col?.name || 'Collection'} → ${DEST_LABEL[post.destination] || post.destination}: ` +
      `${ok} posted, ${failed} failed.`
    );
  }
}

export function startScheduler(intervalMs = 15000) {
  const tick = async () => {
    const now = new Date().toISOString();
    const due = db.prepare(`
      SELECT * FROM posts
      WHERE status = 'pending' AND (next_run_at IS NULL OR next_run_at <= ?)
      ORDER BY id
    `).all(now);
    for (const post of due) {
      try {
        await runPost(post);
      } catch (err) {
        console.error('scheduler error for post', post.id, err);
        db.prepare("UPDATE posts SET status='failed', last_error=? WHERE id=?")
          .run(String(err.message || err), post.id);
      }
    }
  };

  // Run once on boot so anything due while the server was off is handled.
  tick().catch(console.error);
  setInterval(() => tick().catch(console.error), intervalMs);
  console.log(`[effy] scheduler running every ${intervalMs / 1000}s`);
}
