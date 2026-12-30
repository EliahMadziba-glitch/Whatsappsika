/**
 * Vercel entry point.
 *
 * Vercel runs one request at a time in a short-lived function, so there is no
 * process to hold a polling scheduler or a writable disk. This module hands the
 * whole Express app to Vercel as the request handler; storage goes to Postgres
 * (DATABASE_URL) and posting is woken by /api/tick + request-time ticking.
 */

import { createApp } from '../server.js';

const app = createApp();

export default async function handler(req, res) {
  // Vercel forwards the original path when it rewrites to a function, but if a
  // deployment ever hands us the rewritten target instead, restore it so the
  // app's absolute routes (/api/*, /uploads/*) keep matching.
  const original = req.headers['x-original-url'] || req.headers['x-forwarded-uri'] || '';
  if (original && !String(req.url).startsWith('/api') && String(original).startsWith('/api')) {
    req.url = original;
  }
  return app(req, res);
}
