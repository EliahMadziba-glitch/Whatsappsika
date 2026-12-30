# Effy

**WhatsApp Status + Facebook Stories, posted for you.**

Effy is a web app that gives small businesses one central place for product photos, names, prices and details — then posts collections in batches to WhatsApp Status, WhatsApp groups and Facebook Page Stories, now, later, or on a daily rotation.

## Features

- **Product catalogue** — add, edit, search and delete products with photos, prices, currencies and details.
- **Collections** — group products for launches, promotions, categories or seasonal stock; reorder with one click.
- **Batch posting** — post a whole collection to any mix of WhatsApp Status, WhatsApp groups and your Facebook Page Story.
- **Schedule** — post now, auto-post at a chosen date/time, or run a daily schedule.
- **Smart rotation** — the daily rotation algorithm cycles through the collection (falling back to the full gallery) so the audience sees a changing mix of products.
- **Live scheduler** — a background worker checks for due posts every 15 seconds and advances the rotation pointer after each run.

## Run it

```bash
npm install
npm start
# open http://localhost:3000
```

## Going live (real posting)

Effy ships with a **demo provider** that simulates every destination so the full workflow works with zero credentials.

To post for real, set environment variables before starting the server:

| Variable | Purpose |
| --- | --- |
| `WA_CLOUD_TOKEN` | WhatsApp Business Cloud API System User token |
| `WA_PHONE_NUMBER_ID` | WhatsApp Business phone number ID (groups + messages) |
| `FB_PAGE_TOKEN` | Facebook Page access token (`pages_manage_posts`) |
| `FB_PAGE_ID` | Facebook Page ID for Story publishing |

> WhatsApp does not expose Status posting through the Cloud API. Status updates require a linked-device (WhatsApp Web) connection — the same technology Sika uses. Plug a linked-device client into `sendProduct()` in `src/providers.js` to go live; the demo provider simulates it until then.

## Stack

Node.js · Express 5 · SQLite (`node:sqlite`) or Postgres (Supabase) · vanilla JS SPA · Multer uploads

## Deployment (Vercel + Supabase)

The Vercel deployment runs this same code on a serverless runtime, where two
assumptions of local hosting do not hold:

| Local | Deployed |
| --- | --- |
| SQLite file in `./data` | Supabase Postgres (`DATABASE_URL`), schema in `src/schema.js` |
| Photos in `./uploads` | `images` table (bytea), served by `GET /uploads/:name` |
| 15s polling loop in-process | `/api/tick` + a request-time wake, driven by **`pg_cron`** every minute |
| Multer writes to disk | Multer memory storage → image store |

`src/store.js` keeps one dialect: portable SQL with `?` placeholders, ISO strings
instead of `datetime('now')`, `ON CONFLICT` instead of `INSERT OR IGNORE`,
`LOWER(x) LIKE LOWER(?)` for search, and `store.insert()` for ids. Which backend
is active is reported by `GET /api/health`.

**Why not Vercel Cron for scheduling:** Hobby accounts may only schedule a cron
job once per day, and an expression that fires more often fails the deployment.
So the minute-level tick comes from `pg_cron` + `pg_net` inside Postgres:

```sql
SELECT cron.schedule('effy-tick', '* * * * *', $$
  SELECT net.http_post(
    url     := 'https://<app>/api/tick',
    headers := '{"x-effy-tick":"<TICK_SECRET>","Content-Type":"application/json"}'::jsonb,
    body    := '{"limit":3}'::jsonb
  )$$);
```

A `vercel.json` daily cron remains as a backstop. Because several ticks can
overlap (cron, a visitor, a retried run), due posts are **claimed** —
`UPDATE … WHERE id = ? AND status = 'pending' RETURNING *` — so an overlapping
tick loses the row instead of posting the same batch twice.

### Deploy it yourself

```bash
vercel env add DATABASE_URL production      # postgres://…@aws-0-eu-west-1.pooler.supabase.com:6543/postgres
vercel env add TICK_SECRET production       # guards POST /api/tick
vercel deploy --prod
```

Env vars: `DATABASE_URL` (switches to Postgres), `TICK_SECRET`, `PUBLIC_URL`
(absolute image URLs for live providers), `MAX_UPLOAD_BYTES` (default 4 MB —
Vercel rejects bodies above ~4.5 MB), `WA_*` / `FB_*` for real posting.


## Structure

```
server.js            Express app, REST API, static hosting
src/db.js            SQLite schema, settings, activity log, seed data
src/scheduler.js     Due-post worker + rotation algorithm
src/providers.js     Demo / WhatsApp Cloud / Facebook Graph posting adapters
public/              Single-page app (dashboard, products, collections,
                     post wizard, schedule, settings)
```
