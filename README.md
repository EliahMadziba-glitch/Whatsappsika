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

Node.js · Express 5 · SQLite (`node:sqlite`) · vanilla JS SPA · Multer uploads

## Structure

```
server.js            Express app, REST API, static hosting
src/db.js            SQLite schema, settings, activity log, seed data
src/scheduler.js     Due-post worker + rotation algorithm
src/providers.js     Demo / WhatsApp Cloud / Facebook Graph posting adapters
public/              Single-page app (dashboard, products, collections,
                     post wizard, schedule, settings)
```
