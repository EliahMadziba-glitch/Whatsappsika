/**
 * Posting worker.
 *
 * runPost() executes one due post: pick the next slice of the collection with
 * the rotation pointer, create post_items, send each product, record the
 * provider reference, advance the pointer, and schedule the next daily run.
 *
 * tickDuePosts() is the entry point a host calls. Locally it runs on an
 * interval; on Vercel there is no process to keep alive, so it is called by
 * /api/tick (database cron) and opportunistically by ordinary requests.
 * Posts are claimed atomically, so overlapping ticks cannot double-post.
 */

import {
  getSetting, logActivity, collectionProductRows, listProducts, findCollection,
  createPostItem, markItemPosted, markItemFailed, setPostStatus, claimDuePosts, nowIso,
} from './db.js';
import { sendProduct } from './providers.js';

const DEST_LABEL = {
  whatsapp_status: 'WhatsApp Status',
  whatsapp_group: 'WhatsApp Group',
  facebook_story: 'Facebook Story',
};

function toDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Next daily fire time, keeping the configured hour/minute. */
export function nextDailyTime(scheduledAt) {
  const base = toDate(scheduledAt) || new Date();
  const now = new Date();
  const next = new Date(now);
  next.setSeconds(0, 0);
  next.setHours(base.getHours(), base.getMinutes(), 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next;
}

export async function runPost(post) {
  let pool = await collectionProductRows(post.collection_id);
  if (pool.length === 0) {
    // Rotation also draws from the in-app gallery when the collection is empty.
    pool = await listProducts();
    pool = [...pool].reverse(); // listProducts is newest-first; rotate oldest-first
  }
  if (pool.length === 0) {
    await setPostStatus(post.id, { status: 'failed', last_error: 'No products available to post.', next_run_at: null });
    await logActivity('post failed', `#${post.id} — no products available.`);
    return { ok: 0, failed: 0, skipped: true };
  }

  const batchSize = Math.max(1, parseInt(await getSetting('rotation_batch_size', '3'), 10) || 3);
  const start = (Number(post.rotation_index) || 0) % pool.length;
  const chosen = [];
  for (let i = 0; i < Math.min(batchSize, pool.length); i++) {
    chosen.push(pool[(start + i) % pool.length]);
  }

  await setPostStatus(post.id, { status: 'running', last_error: '' });

  let ok = 0;
  let failed = 0;
  for (const product of chosen) {
    const itemId = await createPostItem(post.id, product.id);
    try {
      const ref = await sendProduct({
        destination: post.destination,
        groupId: post.group_id,
        product,
      });
      await markItemPosted(itemId, ref);
      ok++;
    } catch (err) {
      await markItemFailed(itemId, err.message || String(err));
      failed++;
    }
  }

  const newIndex = (start + chosen.length) % pool.length;
  const col = post.collection_id ? await findCollection(post.collection_id) : null;
  const label = DEST_LABEL[post.destination] || post.destination;

  if (post.mode === 'daily') {
    const next = nextDailyTime(post.scheduled_at);
    await setPostStatus(post.id, {
      status: 'pending',
      rotation_index: newIndex,
      next_run_at: next.toISOString(),
      last_error: failed && !ok ? `${failed} item(s) failed` : '',
    });
    await logActivity(
      'daily rotation',
      `#${post.id} ${col?.name || 'Collection'} → ${label}: ${ok} posted, ${failed} failed. Next run ${next.toLocaleString()}.`
    );
  } else {
    await setPostStatus(post.id, {
      status: failed && !ok ? 'failed' : 'posted',
      rotation_index: newIndex,
      next_run_at: null,
      last_error: failed ? `${failed} item(s) failed` : '',
    });
    await logActivity(
      'post completed',
      `#${post.id} ${col?.name || 'Collection'} → ${label}: ${ok} posted, ${failed} failed.`
    );
  }

  return { ok, failed };
}

/**
 * Run everything that is due right now. Returns how many posts were handled.
 * `limit` bounds one invocation so a Vercel function cannot run past its
 * duration limit with a backlog of daily posts.
 */
export async function tickDuePosts({ limit = 3 } = {}) {
  const claimed = await claimDuePosts(limit, nowIso());
  let handled = 0;
  for (const post of claimed) {
    try {
      await runPost(post);
    } catch (err) {
      console.error('scheduler error for post', post.id, err);
      await setPostStatus(post.id, {
        status: 'failed',
        last_error: String(err.message || err).slice(0, 500),
        next_run_at: null,
      }).catch(() => {});
    }
    handled++;
  }
  return { handled, claimed: claimed.length };
}

/** Long-running hosts call this once at boot. */
export function startScheduler(intervalMs = 15000) {
  let running = false;
  const tick = async () => {
    if (running) return; // never overlap ourselves
    running = true;
    try {
      await tickDuePosts({ limit: 3 });
    } catch (err) {
      console.error('scheduler tick failed', err);
    } finally {
      running = false;
    }
  };

  // Run once on boot so anything due while the server was off is handled.
  setTimeout(tick, 500);
  const timer = setInterval(tick, intervalMs);
  if (timer.unref) timer.unref();
  console.log(`[effy] scheduler running every ${intervalMs / 1000}s`);
  return () => clearInterval(timer);
}
