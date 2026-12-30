import { getSetting } from './db.js';

/**
 * Posting providers.
 *
 * Effy ships with a fully working "demo" provider so the whole workflow
 * (catalogue -> collection -> batch -> schedule -> rotation) can be used
 * end-to-end without credentials.
 *
 * To post for real, set the environment variables below and the adapters
 * will call the official APIs:
 *
 *   WhatsApp Business Cloud API (groups + text/image messages):
 *     WA_CLOUD_TOKEN       - System User access token
 *     WA_PHONE_NUMBER_ID   - WhatsApp Business phone number ID
 *
 *   Facebook Page Stories:
 *     FB_PAGE_TOKEN        - Page access token with pages_manage_posts
 *     FB_PAGE_ID           - Facebook Page ID
 *
 * Note: WhatsApp does not expose Status posting through the Cloud API.
 * Status updates require a linked-device (WhatsApp Web) connection, the
 * same technology Sika uses. The demo provider simulates it; plug a
 * linked-device client into sendProduct() to go live.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function getConnections() {
  const whatsapp = {
    configured: Boolean(process.env.WA_CLOUD_TOKEN && process.env.WA_PHONE_NUMBER_ID),
    token: Boolean(process.env.WA_CLOUD_TOKEN),
    phoneNumberId: Boolean(process.env.WA_PHONE_NUMBER_ID),
    statusSupport: false,
    note: 'Cloud API sends messages to groups. WhatsApp Status needs a linked-device connection.',
  };
  const facebook = {
    configured: Boolean(process.env.FB_PAGE_TOKEN && process.env.FB_PAGE_ID),
    token: Boolean(process.env.FB_PAGE_TOKEN),
    pageId: Boolean(process.env.FB_PAGE_ID),
    note: 'Publishes product photos to your Facebook Page Story via the Graph API.',
  };
  const demo = !whatsapp.configured && !facebook.configured;
  return { mode: demo ? 'demo' : 'live', demo, whatsapp, facebook };
}

/**
 * Live providers need an absolute image URL; products store a relative
 * /uploads/... path. VERCEL_URL (or PUBLIC_URL) supplies the origin in deploy.
 */
export function absoluteUrl(maybeRelative) {
  const value = String(maybeRelative || '');
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  const base = process.env.PUBLIC_URL
    || (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : '');
  if (!base) return value; // local dev: relative is fine
  return `${base.replace(/\/$/, '')}${value.startsWith('/') ? '' : '/'}${value}`;
}

async function captionFor(product) {
  const biz = await getSetting('business_name', 'My Business');
  const price = product.price ? ` — ${product.currency || ''} ${product.price}` : '';
  return `${product.name}${price}\n\n${product.details || ''}\n\n— ${biz}`;
}

async function sendWhatsAppCloud({ destination, groupId, product }) {
  const token = process.env.WA_CLOUD_TOKEN;
  const phoneId = process.env.WA_PHONE_NUMBER_ID;
  const url = `https://graph.facebook.com/v21.0/${phoneId}/messages`;
  const to = destination === 'whatsapp_group' ? groupId : null;
  if (!to) throw new Error('No WhatsApp recipient set. Add a group ID in Settings or use Status demo mode.');
  const caption = await captionFor(product);
  const link = absoluteUrl(product.imageUrl);

  const payload = link
    ? { messaging_product: 'whatsapp', to, type: 'image', image: { link, caption } }
    : { messaging_product: 'whatsapp', to, type: 'text', text: { body: caption } };

  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `WhatsApp API error ${res.status}`);
  return data?.messages?.[0]?.id || 'wa-msg';
}

async function sendFacebookStory({ product }) {
  const token = process.env.FB_PAGE_TOKEN;
  const pageId = process.env.FB_PAGE_ID;
  const url = `https://graph.facebook.com/v21.0/${pageId}/stories`;
  const link = absoluteUrl(product.imageUrl);
  if (!link.startsWith('http')) {
    throw new Error('Facebook Story posting needs a publicly reachable product image. Set PUBLIC_URL (or deploy to Vercel) and re-upload the photo.');
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      access_token: token,
      url: link,
      caption: await captionFor(product),
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error?.message || `Facebook API error ${res.status}`);
  return data?.id || 'fb-story';
}

/**
 * Send one product to a destination.
 * Returns a provider reference string.
 */
export async function sendProduct({ destination, groupId, product }) {
  const conn = getConnections();

  if (destination === 'whatsapp_status') {
    if (conn.demo) {
      await sleep(150);
      return `demo-status-${Date.now()}-${Math.round(Math.random() * 1e6)}`;
    }
    throw new Error('WhatsApp Status posting is not available via the Cloud API. Connect a linked-device client or use demo mode.');
  }

  if (destination === 'whatsapp_group') {
    if (conn.whatsapp.configured) return sendWhatsAppCloud({ destination, groupId, product });
    await sleep(120);
    return `demo-group-${groupId || 'default'}-${Date.now()}`;
  }

  if (destination === 'facebook_story') {
    if (conn.facebook.configured) return sendFacebookStory({ product });
    await sleep(120);
    return `demo-story-${Date.now()}`;
  }

  throw new Error(`Unknown destination: ${destination}`);
}

export const DESTINATIONS = [
  { id: 'whatsapp_status', label: 'WhatsApp Status', hint: 'Your Status, visible to contacts for 24h' },
  { id: 'whatsapp_group', label: 'WhatsApp Group', hint: 'Send to groups you are authorised to contact' },
  { id: 'facebook_story', label: 'Facebook Page Story', hint: 'Publish to your Page Story' },
];
