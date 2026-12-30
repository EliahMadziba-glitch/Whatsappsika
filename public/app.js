/* Effy — SPA */
const view = document.getElementById('view');
const pageTitle = document.getElementById('pageTitle');
const pageSub = document.getElementById('pageSub');
const topbarActions = document.getElementById('topbarActions');

const state = {
  settings: {},
  connections: {},
  products: [],
  collections: [],
  openCollectionId: null,
  wizard: null,
};
let scheduleTimer = null;

/* ---------------- api ---------------- */
async function api(path, opts = {}) {
  const options = { ...opts };
  if (options.body && !(options.body instanceof FormData)) {
    options.headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    options.body = JSON.stringify(options.body);
  }
  const res = await fetch(path, options);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/* ---------------- helpers ---------------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[c]));

const fmt = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  });
};

const money = (p) => (p.price ? `${p.currency || ''} ${p.price}`.trim() : '');

function toast(message, type = 'success') {
  const root = document.getElementById('toastRoot');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .25s'; }, 3200);
  setTimeout(() => el.remove(), 3500);
}

function openModal({ title, body, submitLabel = 'Save', onSubmit, hideSubmit = false }) {
  const root = document.getElementById('modalRoot');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head">
        <h3>${esc(title)}</h3>
        <button class="modal-x" data-close aria-label="Close">✕</button>
      </div>
      <div class="modal-body">${body}</div>
      ${hideSubmit ? '' : `<div class="modal-foot">
        <button class="btn btn-ghost" data-close>Cancel</button>
        <button class="btn btn-primary" data-submit>${esc(submitLabel)}</button>
      </div>`}
    </div>`;
  root.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay || e.target.closest('[data-close]')) close();
  });
  const submitBtn = overlay.querySelector('[data-submit]');
  if (submitBtn) submitBtn.addEventListener('click', async () => {
    submitBtn.disabled = true;
    try {
      await onSubmit(overlay, close);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      submitBtn.disabled = false;
    }
  });
  return { overlay, close };
}

function confirmDialog(title, message, onConfirm, confirmLabel = 'Delete') {
  openModal({
    title,
    body: `<p style="margin:0;font-size:14px;line-height:1.55;color:var(--muted)">${esc(message)}</p>`,
    submitLabel: confirmLabel,
    onSubmit: async (_el, close) => { await onConfirm(); close(); },
  });
}

/* ---------------- icons ---------------- */
const I = {
  box: '<svg viewBox="0 0 24 24"><path d="M20 7h-4V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2zM10 5h4v2h-4z"/></svg>',
  list: '<svg viewBox="0 0 24 24"><path d="M4 6h16v2H4zm0 5h16v2H4zm0 5h10v2H4z"/></svg>',
  layers: '<svg viewBox="0 0 24 24"><path d="M12 2L2 7.5 12 13l10-5.5zM2 12.5L12 18l10-5.5 2 1.1-12 6.6-12-6.6z"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 10.6l4.2 2.5-.8 1.3L11 13.5V7h2z"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M12 4V1L8 5l4 4V6a6 6 0 1 1-6 6H4a8 8 0 1 0 8-8z"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M18 16a3 3 0 0 0-2.2 1L8.9 13a3.5 3.5 0 0 0 0-2l6.9-4A3 3 0 1 0 15 5a3 3 0 0 0 .1.7L8.2 9.7a3 3 0 1 0 0 4.6l7 4A3 3 0 1 0 18 16z"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="M2 21l21-9L2 3v7l15 2-15 2z"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><path d="M10 2a8 8 0 1 0 4.9 14.3l5 5 1.4-1.4-5-5A8 8 0 0 0 10 2zm0 2a6 6 0 1 1 0 12 6 6 0 0 1 0-12z"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="M3 17.2V21h3.8L17.9 9.9l-3.8-3.8zM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.8 3.8z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M6 7h12l-1 14H7zm3-3h6l1 2h4v2H4V6h4z"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg>',
};

const DEST_META = {
  whatsapp_status: { label: 'WhatsApp Status', icon: I.clock },
  whatsapp_group: { label: 'WhatsApp Group', icon: I.share },
  facebook_story: { label: 'Facebook Story', icon: I.layers },
};

/* ---------------- router ---------------- */
const routes = {
  dashboard: { title: 'Dashboard', sub: 'Your products, organised and ready to post', render: renderDashboard },
  products: { title: 'Products', sub: 'Your catalogue — photos, names, prices and details', render: renderProducts },
  collections: { title: 'Collections', sub: 'Group products for launches, promotions and campaigns', render: renderCollections },
  post: { title: 'New post', sub: 'From product catalogue to batch post', render: renderPost },
  schedule: { title: 'Schedule', sub: 'Scheduled, running and completed posts', render: renderSchedule },
  settings: { title: 'Settings', sub: 'Business profile, rotation and connections', render: renderSettings },
};

function currentRoute() {
  const hash = location.hash.replace(/^#\//, '') || 'dashboard';
  return routes[hash] ? hash : 'dashboard';
}

async function router() {
  if (scheduleTimer) { clearInterval(scheduleTimer); scheduleTimer = null; }
  const key = currentRoute();
  const route = routes[key];
  document.querySelectorAll('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.route === key));
  const mobileNav = document.getElementById('mobileNav');
  if (mobileNav) mobileNav.value = `#/${key}`;
  pageTitle.textContent = route.title;
  pageSub.textContent = route.sub;
  topbarActions.innerHTML = '';
  view.innerHTML = '<div class="empty"><div class="big">Loading…</div></div>';
  try {
    await route.render();
  } catch (err) {
    view.innerHTML = `<div class="empty"><div class="big">Something went wrong</div>${esc(err.message)}</div>`;
  }
}

/* ---------------- dashboard ---------------- */
async function renderDashboard() {
  const [stats, activity] = await Promise.all([api('/api/stats'), api('/api/activity?limit=10')]);
  const s = state.settings;

  view.innerHTML = `
    <section class="hero">
      <span class="eyebrow">WhatsApp Status + Facebook Stories</span>
      <h2>Your products, <em>posted for you</em> — now or every day.</h2>
      <p>${esc(s.business_name || 'Your business')} keeps every product photo, name, price and detail in one place, then posts collections in batches to WhatsApp Status, your groups and your Facebook Page Story.</p>
      <div class="hero-actions">
        <a class="btn btn-bright" href="#/post">${I.send} Create a post</a>
        <a class="btn btn-ghost" href="#/products">${I.plus} Add a product</a>
      </div>
    </section>

    <section class="stats">
      <div class="stat"><span class="chip green">${I.box}</span><div><div class="num">${stats.products}</div><div class="lbl">Products</div></div></div>
      <div class="stat"><span class="chip blue">${I.list}</span><div><div class="num">${stats.collections}</div><div class="lbl">Collections</div></div></div>
      <div class="stat"><span class="chip amber">${I.clock}</span><div><div class="num">${stats.scheduled}</div><div class="lbl">Scheduled posts</div></div></div>
      <div class="stat"><span class="chip green">${I.check}</span><div><div class="num">${stats.posted}</div><div class="lbl">Items posted</div></div></div>
      <div class="stat"><span class="chip red">${I.refresh}</span><div><div class="num">${stats.failed}</div><div class="lbl">Failed</div></div></div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h3>Build once, post repeatedly</h3><p>Four steps from catalogue to daily rotation.</p></div>
      </div>
      <div class="steps">
        <div class="step"><span class="n">1</span><h4>Add your products</h4><p>Save each product's photo, name, price and details in your catalogue.</p></div>
        <div class="step"><span class="n">2</span><h4>Create a collection</h4><p>Group the products that should be promoted together.</p></div>
        <div class="step"><span class="n">3</span><h4>Choose destinations</h4><p>WhatsApp Status, authorised groups, your Facebook Page Story — or any mix.</p></div>
        <div class="step"><span class="n">4</span><h4>Post now, later or daily</h4><p>Publish immediately, auto-post later, or run a daily rotation of products.</p></div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h3>Everything Effy does</h3><p>The full posting workflow, built in.</p></div>
      </div>
      <div class="features">
        <div class="feature"><span class="icon">${I.box}</span><h4>One product catalogue</h4><p>Search, edit and reuse products without rebuilding every post.</p></div>
        <div class="feature"><span class="icon">${I.list}</span><h4>Organised collections</h4><p>Group related products into categories, new arrivals, promotions or campaigns.</p></div>
        <div class="feature"><span class="icon">${I.layers}</span><h4>Batch posting</h4><p>Post an entire collection together instead of publishing every product separately.</p></div>
        <div class="feature"><span class="icon">${I.clock}</span><h4>Auto-post later or daily</h4><p>Choose a destination and a time. Effy can post once later or run a daily schedule.</p></div>
        <div class="feature"><span class="icon">${I.refresh}</span><h4>Smart product rotation</h4><p>A rotation algorithm picks different products each day so your audience sees a changing mix.</p></div>
        <div class="feature"><span class="icon">${I.share}</span><h4>WhatsApp and Facebook together</h4><p>Post to WhatsApp Status, selected groups and your Facebook Page Story in one batch.</p></div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div><h3>Recent activity</h3><p>Latest posting events on this workspace.</p></div>
      </div>
      <div class="card activity">
        ${activity.length === 0 ? '<div class="activity-empty">No activity yet — create your first post.</div>' : ''}
        ${activity.map((a) => `
          <div class="activity-item">
            <span class="ev">${esc(a.event)}</span>
            <span>${esc(a.detail)}</span>
            <span class="t">${fmt(a.created_at)}</span>
          </div>`).join('')}
      </div>
    </section>
  `;
}

/* ---------------- products ---------------- */
async function renderProducts() {
  const q = state.productSearch || '';
  state.products = await api(`/api/products${q ? `?search=${encodeURIComponent(q)}` : ''}`);
  const products = state.products;

  view.innerHTML = `
    <div class="toolbar">
      <div class="search">${I.search}<input id="productSearch" placeholder="Search products…" value="${esc(q)}"></div>
      <span class="count-pill">${products.length} product${products.length === 1 ? '' : 's'}</span>
      <button class="btn btn-primary" id="addProduct">${I.plus} Add product</button>
    </div>
    ${products.length === 0 ? `
      <div class="empty">
        <div class="big">${q ? 'No products match your search' : 'Your catalogue is empty'}</div>
        ${q ? 'Try a different search term.' : 'Add your first product to start building posts.'}
      </div>` : `
      <div class="products-grid">
        ${products.map((p) => `
          <div class="product-card" data-id="${p.id}">
            <div class="product-thumb">
              ${p.imageUrl ? `<img src="${esc(p.imageUrl)}" alt="${esc(p.name)}">` : `<div class="placeholder">${esc((p.name || '?').charAt(0).toUpperCase())}</div>`}
            </div>
            <div class="product-body">
              <div class="product-name">${esc(p.name)}</div>
              ${money(p) ? `<div class="product-price">${esc(money(p))}</div>` : ''}
              ${p.details ? `<div class="product-details">${esc(p.details)}</div>` : ''}
            </div>
            <div class="product-foot">
              <button class="btn btn-ghost btn-sm" data-edit="${p.id}">${I.pencil} Edit</button>
              <button class="btn btn-danger btn-sm" data-del="${p.id}">${I.trash}</button>
            </div>
          </div>`).join('')}
      </div>`}
  `;

  let debounce;
  document.getElementById('productSearch').addEventListener('input', (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => { state.productSearch = e.target.value.trim(); renderProducts(); }, 250);
  });
  document.getElementById('addProduct').addEventListener('click', () => productModal(null));

  view.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => {
    productModal(products.find((p) => p.id === Number(b.dataset.edit)));
  }));
  view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const p = products.find((x) => x.id === Number(b.dataset.del));
    confirmDialog('Delete product?', `"${p.name}" will be removed from your catalogue and all collections.`, async () => {
      await api(`/api/products/${p.id}`, { method: 'DELETE' });
      toast('Product deleted');
      renderProducts();
    });
  }));
}

function productModal(product) {
  const isEdit = Boolean(product);
  const currency = state.settings.currency || 'ZMW';
  const body = `
    <form id="productForm">
      <div class="field">
        <label for="pfName">Product name *</label>
        <input id="pfName" required maxlength="120" value="${esc(product?.name || '')}" placeholder="e.g. Copperbelt Honey 1L">
      </div>
      <div class="field-row">
        <div class="field">
          <label for="pfPrice">Price</label>
          <input id="pfPrice" value="${esc(product?.price || '')}" placeholder="65">
        </div>
        <div class="field">
          <label for="pfCurrency">Currency</label>
          <input id="pfCurrency" value="${esc(product?.currency || currency)}" maxlength="8">
        </div>
      </div>
      <div class="field">
        <label for="pfDetails">Details</label>
        <textarea id="pfDetails" maxlength="500" placeholder="Short description shown on the post">${esc(product?.details || '')}</textarea>
      </div>
      <div class="field">
        <label>Photo</label>
        <div class="image-drop" id="pfDrop">
          ${product?.imageUrl
            ? `<div class="image-preview"><img src="${esc(product.imageUrl)}" id="pfPreview"></div>`
            : '<span>Click to choose an image</span><span class="hint">PNG or JPG, up to 8 MB</span>'}
        </div>
        <input type="file" id="pfFile" accept="image/*" hidden>
      </div>
    </form>
  `;
  const { overlay } = openModal({
    title: isEdit ? 'Edit product' : 'Add product',
    body,
    submitLabel: isEdit ? 'Save changes' : 'Add product',
    onSubmit: async (el, close) => {
      const name = el.querySelector('#pfName').value.trim();
      if (!name) throw new Error('Product name is required.');
      const fd = new FormData();
      fd.append('name', name);
      fd.append('price', el.querySelector('#pfPrice').value.trim());
      fd.append('currency', el.querySelector('#pfCurrency').value.trim() || currency);
      fd.append('details', el.querySelector('#pfDetails').value.trim());
      const file = el.querySelector('#pfFile').files[0];
      if (file) fd.append('image', file);
      if (isEdit) await api(`/api/products/${product.id}`, { method: 'PUT', body: fd });
      else await api('/api/products', { method: 'POST', body: fd });
      toast(isEdit ? 'Product updated' : 'Product added');
      close();
      renderProducts();
    },
  });
  const drop = overlay.querySelector('#pfDrop');
  const file = overlay.querySelector('#pfFile');
  drop.addEventListener('click', () => file.click());
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (!f) return;
    drop.innerHTML = `<div class="image-preview"><img src="${URL.createObjectURL(f)}" alt="Preview"></div>`;
  });
}

/* ---------------- collections ---------------- */
async function renderCollections() {
  state.collections = await api('/api/collections');
  const open = state.collections.find((c) => c.id === state.openCollectionId);

  if (open) return renderCollectionDetail(open);

  view.innerHTML = `
    <div class="toolbar">
      <span class="count-pill">${state.collections.length} collection${state.collections.length === 1 ? '' : 's'}</span>
      <button class="btn btn-primary" id="newCollection">${I.plus} New collection</button>
    </div>
    ${state.collections.length === 0 ? `
      <div class="empty">
        <div class="big">No collections yet</div>
        Group products into a collection to post them as a batch.
      </div>` : `
      <div class="pick-grid">
        ${state.collections.map((c) => `
          <div class="card collection-card">
            <h4>${esc(c.name)}</h4>
            ${c.description ? `<p class="desc">${esc(c.description)}</p>` : ''}
            <div class="meta">${I.box} ${c.count} product${c.count === 1 ? '' : 's'}</div>
            <div class="actions">
              <button class="btn btn-primary btn-sm" data-open="${c.id}">Open</button>
              <button class="btn btn-danger btn-sm" data-del="${c.id}">${I.trash}</button>
            </div>
          </div>`).join('')}
      </div>`}
  `;

  document.getElementById('newCollection').addEventListener('click', collectionModal);
  view.querySelectorAll('[data-open]').forEach((b) => b.addEventListener('click', () => {
    state.openCollectionId = Number(b.dataset.open);
    renderCollections();
  }));
  view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    const c = state.collections.find((x) => x.id === Number(b.dataset.del));
    confirmDialog('Delete collection?', `"${c.name}" will be removed. Products themselves stay in your catalogue.`, async () => {
      await api(`/api/collections/${c.id}`, { method: 'DELETE' });
      toast('Collection deleted');
      renderCollections();
    });
  }));
}

function collectionModal() {
  openModal({
    title: 'New collection',
    body: `
      <form id="collectionForm">
        <div class="field">
          <label for="cfName">Name *</label>
          <input id="cfName" required maxlength="80" placeholder="e.g. New Arrivals">
        </div>
        <div class="field">
          <label for="cfDesc">Description</label>
          <textarea id="cfDesc" maxlength="240" placeholder="What is this collection for?"></textarea>
        </div>
      </form>
    `,
    submitLabel: 'Create collection',
    onSubmit: async (el, close) => {
      const name = el.querySelector('#cfName').value.trim();
      if (!name) throw new Error('Collection name is required.');
      const desc = el.querySelector('#cfDesc').value.trim();
      const col = await api('/api/collections', { method: 'POST', body: { name, description: desc } });
      toast('Collection created');
      state.openCollectionId = col.id;
      close();
      renderCollections();
    },
  });
}

async function renderCollectionDetail(col) {
  const all = await api('/api/products');
  const inCol = new Set(col.products.map((p) => p.id));
  const available = all.filter((p) => !inCol.has(p.id));

  view.innerHTML = `
    <div class="toolbar">
      <button class="btn btn-ghost btn-sm" id="backToCols">← All collections</button>
      <span class="count-pill">${col.count} product${col.count === 1 ? '' : 's'}</span>
      <button class="btn btn-primary btn-sm" id="postThisCol">${I.send} Post this collection</button>
    </div>
    <div class="card" style="padding:20px;margin-bottom:16px">
      <h3 style="margin:0 0 4px">${esc(col.name)}</h3>
      ${col.description ? `<p style="margin:0;font-size:13.5px;color:var(--muted)">${esc(col.description)}</p>` : ''}
    </div>
    <div class="toolbar">
      <select id="addProductSelect" style="flex:1;min-width:220px;border:1px solid var(--line);border-radius:10px;padding:10px 12px;font-size:14px;font-family:inherit;background:#fff">
        <option value="">Choose a product to add…</option>
        ${available.map((p) => `<option value="${p.id}">${esc(p.name)}${money(p) ? ` — ${esc(money(p))}` : ''}</option>`).join('')}
      </select>
      <button class="btn btn-ghost" id="addProductBtn" disabled>${I.plus} Add</button>
    </div>
    <div class="collection-products">
      ${col.products.length === 0 ? '<div class="empty"><div class="big">No products in this collection yet</div>Add products from your catalogue above.</div>' : ''}
      ${col.products.map((p, idx) => `
        <div class="cp-row" data-id="${p.id}">
          ${p.imageUrl ? `<img class="thumb" src="${esc(p.imageUrl)}" alt="">` : `<div class="thumb-ph">${esc((p.name || '?').charAt(0).toUpperCase())}</div>`}
          <div class="info">
            <div class="n">${esc(p.name)}</div>
            ${money(p) ? `<div class="p">${esc(money(p))}</div>` : ''}
          </div>
          <div class="order">
            <button data-up="${p.id}" title="Move up" ${idx === 0 ? 'disabled' : ''}>▲</button>
            <button data-down="${p.id}" title="Move down" ${idx === col.products.length - 1 ? 'disabled' : ''}>▼</button>
          </div>
          <button class="btn btn-danger btn-sm" data-remove="${p.id}">Remove</button>
        </div>`).join('')}
    </div>
  `;

  document.getElementById('backToCols').addEventListener('click', () => {
    state.openCollectionId = null;
    renderCollections();
  });
  document.getElementById('postThisCol').addEventListener('click', () => {
    state.wizard = null;
    location.hash = '#/post';
  });
  const select = document.getElementById('addProductSelect');
  const addBtn = document.getElementById('addProductBtn');
  select.addEventListener('change', () => { addBtn.disabled = !select.value; });
  addBtn.addEventListener('click', async () => {
    if (!select.value) return;
    const updated = await api(`/api/collections/${col.id}/products`, { method: 'POST', body: { productId: Number(select.value) } });
    toast('Product added to collection');
    state.openCollectionId = updated.id;
    renderCollectionDetail(updated);
  });

  async function move(id, dir) {
    const ids = col.products.map((p) => p.id);
    const i = ids.indexOf(id);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    const updated = await api(`/api/collections/${col.id}/reorder`, { method: 'POST', body: { productIds: ids } });
    renderCollectionDetail(updated);
  }
  view.querySelectorAll('[data-up]').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.up), -1)));
  view.querySelectorAll('[data-down]').forEach((b) => b.addEventListener('click', () => move(Number(b.dataset.down), 1)));
  view.querySelectorAll('[data-remove]').forEach((b) => b.addEventListener('click', async () => {
    const updated = await api(`/api/collections/${col.id}/products/${b.dataset.remove}`, { method: 'DELETE' });
    toast('Removed from collection');
    renderCollectionDetail(updated);
  }));
}

/* ---------------- post wizard ---------------- */
function newWizard() {
  return {
    step: 1,
    collectionId: null,
    destinations: [],
    groupId: state.settings.group_id || '',
    mode: 'now',
    scheduledAt: '',
    time: '',
    batchSize: state.settings.rotation_batch_size || '3',
  };
}

async function renderPost() {
  if (!state.wizard) state.wizard = newWizard();
  const w = state.wizard;
  if (state.collections.length === 0) state.collections = await api('/api/collections');

  const steps = ['Collection', 'Destinations', 'Schedule'];
  const stepHtml = steps.map((label, i) => {
    const n = i + 1;
    const cls = n === w.step ? 'active' : (n < w.step ? 'done' : '');
    return `<span class="wstep ${cls}"><span class="n">${n}</span> ${label}</span>`;
  }).join('');

  let body = '';
  if (w.step === 1) {
    if (state.collections.length === 0) {
      body = `<div class="empty"><div class="big">Create a collection first</div>
        <p style="margin:0 0 14px">Posts are built from collections of products.</p>
        <a class="btn btn-primary" href="#/collections">Go to collections</a></div>`;
    } else {
      body = `<div class="pick-grid">
        ${state.collections.map((c) => `
          <button class="pick ${w.collectionId === c.id ? 'selected' : ''}" data-col="${c.id}">
            <span class="check">${w.collectionId === c.id ? '✓' : ''}</span>
            <h4>${esc(c.name)}</h4>
            <p>${c.count} product${c.count === 1 ? '' : 's'}${c.description ? ' · ' + esc(c.description) : ''}</p>
          </button>`).join('')}
      </div>`;
    }
  } else if (w.step === 2) {
    body = `
      <div class="pick-grid" style="grid-template-columns:repeat(3,1fr)">
        ${Object.entries(DEST_META).map(([id, meta]) => `
          <button class="pick ${w.destinations.includes(id) ? 'selected' : ''}" data-dest="${id}">
            <span class="check">${w.destinations.includes(id) ? '✓' : ''}</span>
            <h4>${meta.label}</h4>
            <p>${id === 'whatsapp_status' ? 'Your Status, visible to contacts for 24h' : id === 'whatsapp_group' ? 'Send to groups you are authorised to contact' : 'Publish to your Facebook Page Story'}</p>
          </button>`).join('')}
      </div>
      ${w.destinations.includes('whatsapp_group') ? `
        <div class="field" style="margin-top:16px;max-width:420px">
          <label for="wGroup">WhatsApp group ID</label>
          <input id="wGroup" value="${esc(w.groupId)}" placeholder="e.g. 120363023456789123">
          <span class="hint">Found in the group invite link. Defaults to the group set in Settings.</span>
        </div>` : ''}
      <div class="modal-foot" style="padding:0;margin-top:20px">
        <button class="btn btn-ghost" id="wBack1">Back</button>
        <button class="btn btn-primary" id="wNext2" ${w.destinations.length ? '' : 'disabled'}>Continue</button>
      </div>`;
  } else {
    const col = state.collections.find((c) => c.id === w.collectionId);
    const destLabels = w.destinations.map((d) => DEST_META[d].label).join(', ');
    const whenLabel = w.mode === 'now' ? 'Immediately'
      : w.mode === 'later' ? fmt(w.scheduledAt)
      : `Every day at ${w.time || '—'}`;
    body = `
      <div class="mode-cards">
        <button class="mode-card ${w.mode === 'now' ? 'selected' : ''}" data-mode="now">
          <h4>Post now</h4><p>Send the batch as soon as you start it.</p>
        </button>
        <button class="mode-card ${w.mode === 'later' ? 'selected' : ''}" data-mode="later">
          <h4>Auto-post later</h4><p>One batch at a date and time you choose.</p>
        </button>
        <button class="mode-card ${w.mode === 'daily' ? 'selected' : ''}" data-mode="daily">
          <h4>Daily rotation</h4><p>Post a changing mix of products every day.</p>
        </button>
      </div>
      ${w.mode === 'later' ? `
        <div class="field" style="margin-top:16px;max-width:320px">
          <label for="wWhen">Date & time</label>
          <input type="datetime-local" id="wWhen" value="${esc(w.scheduledAt)}">
        </div>` : ''}
      ${w.mode === 'daily' ? `
        <div class="field-row" style="margin-top:16px;max-width:480px">
          <div class="field">
            <label for="wTime">Time of day</label>
            <input type="time" id="wTime" value="${esc(w.time || '09:00')}">
          </div>
          <div class="field">
            <label for="wBatch">Products per day</label>
            <input type="number" id="wBatch" min="1" max="20" value="${esc(w.batchSize)}">
          </div>
        </div>
        <p style="font-size:13px;color:var(--muted);margin:0">Effy's rotation algorithm cycles through the collection so the same products are not repeated every day.</p>` : ''}
      <div class="summary" style="margin-top:20px">
        <h4>Summary</h4>
        <dl>
          <dt>Collection</dt><dd>${esc(col?.name || '—')}</dd>
          <dt>Destinations</dt><dd>${esc(destLabels)}</dd>
          <dt>When</dt><dd>${esc(whenLabel)}</dd>
          ${w.mode === 'daily' ? `<dt>Rotation</dt><dd>${esc(w.batchSize)} product(s) per day</dd>` : ''}
        </dl>
      </div>
      <div class="modal-foot" style="padding:0;margin-top:20px">
        <button class="btn btn-ghost" id="wBack2">Back</button>
        <button class="btn btn-bright" id="wStart">${I.send} Start posting</button>
      </div>`;
  }

  view.innerHTML = `
    <div class="wizard-steps">${stepHtml}</div>
    ${body}
  `;

  view.querySelectorAll('[data-col]').forEach((b) => b.addEventListener('click', () => {
    w.collectionId = Number(b.dataset.col);
    w.step = 2;
    renderPost();
  }));
  view.querySelectorAll('[data-dest]').forEach((b) => b.addEventListener('click', () => {
    const id = b.dataset.dest;
    w.destinations = w.destinations.includes(id)
      ? w.destinations.filter((d) => d !== id)
      : [...w.destinations, id];
    renderPost();
  }));
  const next2 = document.getElementById('wNext2');
  if (next2) next2.addEventListener('click', () => { w.step = 3; renderPost(); });
  const back1 = document.getElementById('wBack1');
  if (back1) back1.addEventListener('click', () => { w.step = 1; renderPost(); });
  const groupInput = document.getElementById('wGroup');
  if (groupInput) groupInput.addEventListener('input', () => { w.groupId = groupInput.value.trim(); });
  view.querySelectorAll('[data-mode]').forEach((b) => b.addEventListener('click', () => {
    w.mode = b.dataset.mode;
    renderPost();
  }));
  const when = document.getElementById('wWhen');
  if (when) when.addEventListener('change', () => { w.scheduledAt = when.value; renderPost(); });
  const time = document.getElementById('wTime');
  if (time) time.addEventListener('change', () => { w.time = time.value; renderPost(); });
  const batch = document.getElementById('wBatch');
  if (batch) batch.addEventListener('change', () => { w.batchSize = batch.value; renderPost(); });
  const back2 = document.getElementById('wBack2');
  if (back2) back2.addEventListener('click', () => { w.step = 2; renderPost(); });
  const start = document.getElementById('wStart');
  if (start) start.addEventListener('click', async () => {
    start.disabled = true;
    try {
      const payload = {
        collectionId: w.collectionId,
        destinations: w.destinations.map((d) => ({ destination: d, groupId: w.groupId })),
        mode: w.mode,
        scheduledAt: null,
      };
      if (w.mode === 'later') {
        if (!w.scheduledAt) throw new Error('Choose a date and time for the post.');
        payload.scheduledAt = new Date(w.scheduledAt).toISOString();
      } else if (w.mode === 'daily') {
        const d = new Date();
        const [h, m] = (w.time || '09:00').split(':').map(Number);
        d.setHours(h, m, 0, 0);
        payload.scheduledAt = d.toISOString();
      }
      const created = await api('/api/posts', { method: 'POST', body: payload });
      if (w.mode === 'daily') {
        await api('/api/settings', { method: 'POST', body: { rotation_batch_size: String(w.batchSize) } });
      }
      state.wizard = null;
      toast(created.length > 1 ? `${created.length} posts scheduled` : 'Post scheduled');
      location.hash = '#/schedule';
    } catch (err) {
      toast(err.message, 'error');
      start.disabled = false;
    }
  });
}

/* ---------------- schedule ---------------- */
async function renderSchedule() {
  const posts = await api('/api/posts');
  view.innerHTML = `
    <div class="toolbar">
      <span class="count-pill">${posts.length} post${posts.length === 1 ? '' : 's'}</span>
      <a class="btn btn-primary btn-sm" href="#/post">${I.plus} New post</a>
    </div>
    ${posts.length === 0 ? `
      <div class="empty">
        <div class="big">Nothing scheduled yet</div>
        Create a batch post to see it here.
      </div>` : `
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>#</th><th>Collection</th><th>Destination</th><th>Mode</th><th>Next run</th><th>Status</th><th>Items</th><th></th></tr>
          </thead>
          <tbody>
            ${posts.map((p) => `
              <tr>
                <td>${p.id}</td>
                <td>${esc(p.collection?.name || '—')}</td>
                <td>${esc(p.destinationLabel)}${p.destination === 'whatsapp_group' && p.group_id ? `<span style="color:var(--muted)"> · ${esc(p.group_id)}</span>` : ''}</td>
                <td>${p.mode}</td>
                <td>${p.status === 'pending' ? fmt(p.next_run_at) : '—'}</td>
                <td><span class="badge ${esc(p.status)}">${esc(p.status)}</span></td>
                <td><span style="color:var(--green-dark);font-weight:700">${p.postedCount}</span> / <span style="color:${p.failedCount ? 'var(--red)' : 'var(--muted)'}">${p.failedCount}</span></td>
                <td><div class="row-actions">
                  ${p.status === 'pending' || p.status === 'running' ? `<button class="btn btn-ghost btn-sm" data-cancel="${p.id}">Cancel</button>` : ''}
                  <button class="btn btn-danger btn-sm" data-del="${p.id}">${I.trash}</button>
                </div></td>
              </tr>`).join('')}
          </tbody>
        </table>
      </div>`}
  `;

  view.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', async () => {
    await api(`/api/posts/${b.dataset.cancel}/cancel`, { method: 'POST' });
    toast('Post cancelled');
    renderSchedule();
  }));
  view.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => {
    confirmDialog('Delete post?', 'This removes the post and its history.', async () => {
      await api(`/api/posts/${b.dataset.del}`, { method: 'DELETE' });
      toast('Post deleted');
      renderSchedule();
    });
  }));

  if (scheduleTimer) clearInterval(scheduleTimer);
  scheduleTimer = setInterval(() => {
    if (currentRoute() === 'schedule') renderSchedule().catch(() => {});
  }, 10000);
}

/* ---------------- settings ---------------- */
async function renderSettings() {
  const s = state.settings;
  const c = state.connections;
  view.innerHTML = `
    <div class="settings-grid">
      <div class="card" style="padding:22px">
        <h3 style="margin:0 0 16px;font-size:16px">Business profile</h3>
        <div class="field">
          <label for="sBiz">Business name</label>
          <input id="sBiz" value="${esc(s.business_name || '')}" maxlength="80">
        </div>
        <div class="field-row">
          <div class="field">
            <label for="sCur">Currency</label>
            <input id="sCur" value="${esc(s.currency || 'ZMW')}" maxlength="8">
          </div>
          <div class="field">
            <label for="sGroup">Default WhatsApp group ID</label>
            <input id="sGroup" value="${esc(s.group_id || '')}" placeholder="120363023456789123">
          </div>
        </div>
        <div class="field">
          <label for="sBatch">Products per daily rotation</label>
          <input id="sBatch" type="number" min="1" max="20" value="${esc(s.rotation_batch_size || '3')}">
          <span class="hint">How many products the rotation algorithm posts each day.</span>
        </div>
        <button class="btn btn-primary" id="saveSettings">Save settings</button>
      </div>

      <div>
        <div class="card conn-card" style="margin-bottom:16px">
          <h4>Connections</h4>
          <p class="sub">Effy runs in <strong>${c.demo ? 'demo mode' : 'live mode'}</strong>. Demo mode simulates posting so you can try the whole workflow — set the API credentials in your environment to post for real.</p>
          <div class="conn-row">
            <div><span class="name">WhatsApp</span><span class="note">${c.whatsapp.note}</span></div>
            <span class="pill ${c.whatsapp.configured ? 'on' : 'off'}">${c.whatsapp.configured ? 'Configured' : 'Not set'}</span>
          </div>
          <div class="conn-row">
            <div><span class="name">Facebook Page</span><span class="note">${c.facebook.note}</span></div>
            <span class="pill ${c.facebook.configured ? 'on' : 'off'}">${c.facebook.configured ? 'Configured' : 'Not set'}</span>
          </div>
        </div>

        <div class="card conn-card">
          <h4>Send a test post</h4>
          <p class="sub">Try each destination with your first product.</p>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${Object.entries(DEST_META).map(([id, meta]) => `
              <button class="btn btn-ghost btn-sm" data-test="${id}" style="justify-content:flex-start">
                ${meta.icon} ${meta.label}
              </button>`).join('')}
          </div>
        </div>
      </div>
    </div>
  `;

  document.getElementById('saveSettings').addEventListener('click', async () => {
    await api('/api/settings', {
      method: 'POST',
      body: {
        business_name: document.getElementById('sBiz').value.trim(),
        currency: document.getElementById('sCur').value.trim(),
        group_id: document.getElementById('sGroup').value.trim(),
        rotation_batch_size: document.getElementById('sBatch').value,
      },
    });
    state.settings = await api('/api/settings');
    toast('Settings saved');
  });

  view.querySelectorAll('[data-test]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      const res = await api('/api/test-post', { method: 'POST', body: { destination: b.dataset.test } });
      toast(`Test sent · ref ${res.ref}`);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      b.disabled = false;
    }
  }));
}

/* ---------------- boot ---------------- */
function updateConnBadge() {
  const badge = document.getElementById('connBadge');
  const text = document.getElementById('connText');
  const demo = state.connections.demo;
  badge.classList.toggle('live', !demo);
  text.textContent = demo ? 'Demo mode' : 'Live connections';
}

async function init() {
  try {
    const [settings, connections] = await Promise.all([api('/api/settings'), api('/api/connections')]);
    state.settings = settings;
    state.connections = connections;
    updateConnBadge();
  } catch (err) {
    toast('Could not reach the server: ' + err.message, 'error');
  }
  router();
}

document.getElementById('mobileNav').addEventListener('change', (e) => {
  if (e.target.value !== location.hash) location.hash = e.target.value;
  else router();
});
window.addEventListener('hashchange', router);
init();
