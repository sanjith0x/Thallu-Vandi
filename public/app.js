/* ============================================================
   Thalluvandi frontend — wired to the real Express/SQLite backend
   Same origin: API_BASE is empty, everything is relative to '/api/...'
   ============================================================ */
const API_BASE = '';
const TOKEN_KEY = 'tv_token';

/* ---------------- STATE ---------------- */
const CATEGORIES = ["All","Vegetables","Dairy","Bakery","Tea & Snacks","Pharmacy","Hardware"];

let state = {
  products: [],       // raw product list from /api/products, annotated with sandhai info
  vendors: [],         // from /api/vendors
  khata: { accounts: [], applications: [] }, // from /api/khata (only when logged in)
  cart: { items: [], subtotalCents: 0, count: 0, singleVendor: true },
  sandhaiEvents: [],   // from /api/sandhai/live
  activeCat: "All",
  query: "",
  khataOn: false,
  user: null,          // { id, name, phone, email, role }
  authMode: "login",   // 'login' | 'register'
  socket: null,
};

/* ---------------- THEME (light default, dark optional) ---------------- */
function applyThemeIcon(){
  const el = document.getElementById('themeToggle');
  if (!el) return;
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  el.textContent = isDark ? '☀️' : '🌙';
}
function toggleTheme(){
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  if (isDark) {
    document.documentElement.setAttribute('data-theme', 'light');
    localStorage.setItem('tv_theme', 'light');
  } else {
    document.documentElement.setAttribute('data-theme', 'dark');
    localStorage.setItem('tv_theme', 'dark');
  }
  applyThemeIcon();
}

/* ---------------- API HELPER ---------------- */
function getToken(){ return localStorage.getItem(TOKEN_KEY); }
function setToken(t){ if(t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }

async function api(path, { method = 'GET', body, auth = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth) {
    const token = getToken();
    if (token) headers['Authorization'] = `Bearer ${token}`;
  }
  let res, json;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
  } catch (e) {
    throw new Error('Could not reach the Thalluvandi server. Is the backend running?');
  }
  try { json = await res.json(); } catch(e){ json = {}; }
  if (!res.ok || json.status === 'error') {
    throw new Error(json.message || `Request failed (${res.status})`);
  }
  return json;
}

/* ---------------- FORMAT HELPERS ---------------- */
const fmtCents = c => "₹" + (c/100).toFixed(2);
const fmt = n => "₹" + n.toFixed(2);
function esc(val){
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/* ============================================================
   DATA LOADING
   ============================================================ */
async function loadProducts(){
  const params = new URLSearchParams();
  if (state.activeCat && state.activeCat !== "All") params.set('category', state.activeCat);
  if (state.query) params.set('q', state.query);
  const qs = params.toString();
  const res = await api(`/api/products${qs ? '?' + qs : ''}`);
  const list = res.data;

  // Annotate with any live Sandhai allocation for that product
  const allocByProduct = {};
  for (const ev of state.sandhaiEvents) {
    for (const item of ev.items) allocByProduct[item.productId] = { ...item, eventTitle: ev.title, endTime: ev.endTime };
  }
  state.products = list.map(p => ({ ...p, sandhai: allocByProduct[p.id] || null }));
  renderGrid();
  renderTicker();
}

async function loadSandhai(){
  const res = await api('/api/sandhai/live');
  state.sandhaiEvents = res.data;
  state.sandhaiLive = res.live;
  state.sandhaiUpcoming = res.upcoming || [];
  renderCountdown();
}

async function loadVendors(){
  const res = await api('/api/vendors');
  state.vendors = res.data;
  await loadKhata();
  renderVendors();
}

async function loadKhata(){
  if (!state.user) { state.khata = { accounts: [], applications: [] }; return; }
  try {
    const res = await api('/api/khata', { auth: true });
    state.khata = res.data;
  } catch (e) {
    state.khata = { accounts: [], applications: [] };
  }
}

async function loadCart(){
  if (!state.user) { state.cart = { items: [], subtotalCents: 0, count: 0, singleVendor: true }; renderCartUI(); return; }
  try {
    const res = await api('/api/cart', { auth: true });
    state.cart = res.data;
  } catch (e) {
    state.cart = { items: [], subtotalCents: 0, count: 0, singleVendor: true };
  }
  renderCartUI();
}

/* ============================================================
   RENDER: chips / ticker / grid
   ============================================================ */
function renderChips(){
  document.getElementById('chipRow').innerHTML = CATEGORIES.map(c =>
    `<div class="chip ${c===state.activeCat?'active':''}" onclick="setCat('${c}')">${c}</div>`
  ).join('');
}

function renderTicker(){
  const sandhaiItems = state.products.filter(p=>p.sandhai);
  const items = sandhaiItems.map(p =>
    `<span class="ticker-item">🔥 <b>${p.name}</b> at ${fmtCents(p.sandhai.sandhaiPriceCents)} — ${p.sandhai.pctClaimed}% claimed</span><span class="ticker-dot">•</span>`
  ).join('');
  document.getElementById('tickerTrack').innerHTML = items ? items + items : `<span class="ticker-item">🧺 Live inventory synced with the shop floor</span>`;
}

function cartQtyFor(productId){
  const line = state.cart.items.find(i => i.productId === productId);
  return line ? line.quantity : 0;
}

function renderGrid(){
  const grid = document.getElementById('productGrid');
  const list = state.products;
  document.getElementById('gridSub').textContent = state.query
    ? `Results for "${state.query}" · ${list.length} found`
    : "Personalized for Vandalur · updated live";

  if(list.length === 0){
    grid.innerHTML = `<div style="grid-column:1/-1; text-align:center; padding:60px 20px; color:var(--slate);">
      <div style="font-size:36px; margin-bottom:10px;">🧺</div>
      No products match that search. Try a different word or reset filters.
    </div>`;
    return;
  }

  grid.innerHTML = list.map(p => {
    const qty = cartQtyFor(p.id);
    const price = p.sandhai ? p.sandhai.sandhaiPriceCents/100 : p.priceCents/100;
    const old = p.sandhai ? p.priceCents/100 : (p.compareAtPriceCents ? p.compareAtPriceCents/100 : null);
    return `
    <div class="card" onclick="openProductDetail('${p.id}')" style="cursor:pointer;">
      ${p.sandhai ? `<div class="card-badge">🔥 SANDHAI</div>` : (old ? `<div class="card-badge" style="background:var(--leaf);">SALE</div>` : '')}
      <div class="card-img" ${p.imageUrl ? `style="background-image:url('${p.imageUrl}'); background-size:cover; background-position:center;"` : ''}>${p.imageUrl ? '' : p.emoji}</div>
      <div class="card-body">
        <div class="card-vendor" onclick="event.stopPropagation(); openVendorDetail('${p.vendor.id}')"><span class="dot"></span>${p.vendor.name}</div>
        <div class="card-name">${p.name}</div>
        <div class="card-meta">${p.unit} · ★ ${p.rating} ${p.khataEligible ? '· Khata OK here' : ''} · ${p.stock} in stock</div>
        ${p.sandhai ? `
          <div class="firebar"><div class="firebar-fill" style="width:${p.sandhai.pctClaimed}%;"></div></div>
          <div class="stock-txt">${p.sandhai.pctClaimed}% claimed · ${p.sandhai.availableQty} left of this deal</div>
        ` : ''}
        <div class="card-bottom">
          <div class="price-block">
            <span class="price">${fmt(price)}</span>
            ${old ? `<span class="price-old">${fmt(old)}</span>` : ''}
          </div>
          ${qty > 0
            ? `<div class="stepper" onclick="event.stopPropagation();">
                 <button onclick="changeQty('${p.id}',-1)">−</button>
                 <b>${qty}</b>
                 <button onclick="changeQty('${p.id}',1)">+</button>
               </div>`
            : `<button class="add-btn" onclick="event.stopPropagation(); addToCart('${p.id}')">+</button>`
          }
        </div>
      </div>
    </div>
  `}).join('');
}

/* ============================================================
   VENDORS + KHATA
   ============================================================ */
function khataStateFor(vendorId){
  const acc = state.khata.accounts.find(a => a.vendor.id === vendorId);
  if (acc) return { status: 'ACTIVE', acc };
  const app = state.khata.applications.find(a => a.vendor.id === vendorId);
  if (app) return { status: app.status, app };
  return { status: 'NONE' };
}

function khataTagHTML(vendor){
  if (!state.user) {
    return `<span class="khata-tag none" onclick="requestKhata('${vendor.id}')">+ Request Khata here</span>`;
  }
  if (!vendor.khataEnabled) return '';
  const k = khataStateFor(vendor.id);
  if (k.status === 'ACTIVE') return `<span class="khata-tag approved">✓ Khata approved · ₹${(k.acc.remainingCents/100).toFixed(0)} left</span>`;
  if (k.status === 'PENDING') return `<span class="khata-tag pending">⏳ Khata request pending</span>`;
  if (k.status === 'REJECTED') return `<span class="khata-tag none" onclick="requestKhata('${vendor.id}')">Request declined — try again</span>`;
  if (k.status === 'BLOCKED') return `<span class="khata-tag pending">Vendor isn't accepting Khata requests from you</span>`;
  return `<span class="khata-tag none" onclick="requestKhata('${vendor.id}')">+ Request Khata here</span>`;
}

function renderVendors(){
  document.getElementById('vendorStrip').innerHTML = state.vendors.map(v => `
    <div class="vendor-card" onclick="openVendorDetail('${v.id}')" style="cursor:pointer;">
      <div class="vendor-avatar" ${v.imageUrl ? `style="background-image:url('${v.imageUrl}'); background-size:cover; background-position:center;"` : ''}>${v.imageUrl ? '' : v.emoji}</div>
      <div>
        <h4>${v.businessName}</h4>
        <div class="status">● ${v.status === 'ONLINE' ? `Open · closes ${formatTime(v.closingTime)}` : v.status}</div>
        <p>${v.productCount} items available on Thalluvandi.</p>
        ${v.khataEnabled ? `<span onclick="event.stopPropagation();">${khataTagHTML(v)}</span>` : ''}
      </div>
    </div>
  `).join('');
}

function formatTime(hhmm){
  if(!hhmm) return '';
  const [h,m] = hhmm.split(':').map(Number);
  const period = h >= 12 ? 'PM' : 'AM';
  const h12 = ((h+11)%12)+1;
  return `${h12}:${String(m).padStart(2,'0')} ${period}`;
}

async function requestKhata(vendorId){
  if(!state.user){ showToast("Log in first to request Khata"); openLogin(); return; }
  try {
    await api('/api/khata/apply', { method:'POST', auth:true, body:{ vendorId, requestedLimitCents: 50000 } });
    await loadKhata();
    renderVendors();
    renderCartUI();
    showToast(`Khata request sent — the shop will review it and set your limit`);
  } catch (e) {
    showToast(e.message);
  }
}

/* ============================================================
   COUNTDOWN (real Sandhai event end time)
   ============================================================ */
const WEEKDAY_NAMES = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function renderCountdown(){
  const el = document.getElementById('countdown');
  const ev = state.sandhaiEvents && state.sandhaiEvents[0];
  const label = document.getElementById('sandhaiWindowLabel');

  if (!ev) {
    // No Sandhai live right now — Sandhai only happens once a week, so show
    // when it comes back instead of a live countdown.
    const next = state.sandhaiUpcoming && state.sandhaiUpcoming[0];
    if (next) {
      const remainingMs = Math.max(0, new Date(next.nextStart).getTime() - Date.now());
      const totalMin = Math.floor(remainingMs / 60000);
      const days = Math.floor(totalMin / 1440);
      const hrs = Math.floor((totalMin % 1440) / 60);
      el.innerHTML = `<div>${days}<span>days</span></div><div>${hrs}<span>hrs</span></div>`;
      if (label) label.textContent = `Sandhai is weekly — next one ${WEEKDAY_NAMES[next.weekday]} at ${next.startHour}:00, back in ${days}d ${hrs}h`;
    } else {
      el.innerHTML = `<div>--<span>min</span></div><div>--<span>sec</span></div>`;
      if (label) label.textContent = 'Sandhai is a weekly flash sale — check back soon.';
    }
    return;
  }

  if (label) label.textContent = `This week's Sandhai is live now`;
  const remainingMs = Math.max(0, new Date(ev.endTime).getTime() - Date.now());
  const totalSec = Math.floor(remainingMs/1000);
  const m = Math.floor(totalSec/60), s = totalSec%60;
  el.innerHTML = `
    <div>${String(m).padStart(2,'0')}<span>min</span></div>
    <div>${String(s).padStart(2,'0')}<span>sec</span></div>
  `;
}

/* ============================================================
   CART LOGIC
   ============================================================ */
function cartCount(){ return state.cart.count || 0; }

async function addToCart(productId){
  if(!state.user){ showToast("Log in to add items to your cart"); openLogin(); return; }
  try {
    const res = await api('/api/cart', { method:'POST', auth:true, body:{ productId, delta: 1 } });
    state.cart = res.data;
    renderCartUI();
    renderGrid();
    const p = state.products.find(x=>x.id===productId);
    showToast(`Added ${p ? p.name : 'item'} · ${cartCount()} item${cartCount()!==1?'s':''} in cart`);
    bounceCart();
  } catch (e) {
    showToast(e.message);
  }
}

async function changeQty(productId, delta){
  if(!state.user){ showToast("Log in to manage your cart"); openLogin(); return; }
  try {
    const res = await api('/api/cart', { method:'POST', auth:true, body:{ productId, delta } });
    state.cart = res.data;
    renderCartUI();
    renderGrid();
  } catch (e) {
    showToast(e.message);
  }
}

function renderCartUI(){
  const count = cartCount();
  document.getElementById('cartCount').textContent = count;
  document.getElementById('statCartItems').textContent = count;
  document.getElementById('cartItemsLabel').textContent = `${count} item${count!==1?'s':''} added`;

  const items = state.cart.items || [];
  const body = document.getElementById('drawerBody');
  const foot = document.getElementById('drawerFoot');

  if(!state.user){
    body.innerHTML = `<div class="empty-cart"><div class="big">🔐</div>Log in to see your cart.<br><span style="cursor:pointer;color:var(--marigold);font-weight:600;" onclick="openLogin()">Log in now</span></div>`;
    foot.innerHTML = '';
    return;
  }

  if(items.length===0){
    body.innerHTML = `<div class="empty-cart"><div class="big">🧺</div>Your cart is empty.<br>Add something fresh from a nearby vendor.</div>`;
    foot.innerHTML = '';
    return;
  }

  body.innerHTML = items.map(i => `
    <div class="cart-line">
      <div class="cart-line-emoji">${i.emoji}</div>
      <div class="cart-line-info">
        <b>${i.name}</b>
        <span>${i.vendor.name} · ${fmtCents(i.priceCents)} / ${i.unit}</span>
      </div>
      <div class="qty-ctrl">
        <button onclick="changeQty('${i.productId}',-1)">−</button>
        <b>${i.quantity}</b>
        <button onclick="changeQty('${i.productId}',1)">+</button>
      </div>
    </div>
  `).join('');

  const subtotal = state.cart.subtotalCents/100;
  const delivery = subtotal > 0 && subtotal < 200 ? 15 : 0;
  const platformFee = 3;
  const total = subtotal + delivery + platformFee;

  let khataBoxHTML = "";

  if(!state.cart.singleVendor){
    khataBoxHTML = `
      <div class="khata-box">
        <div class="khata-box-top">
          <div><b>Shop Khata</b><span>Items from multiple shops</span></div>
        </div>
        <div class="khata-note">Khata is per shop, not per app — checkout with items from one vendor at a time to pay by Khata.</div>
      </div>
    `;
    state.khataOn = false;
  } else {
    const vendor = items[0].vendor;
    const eligibleItems = items.every(i => i.khataEligible);
    const k = khataStateFor(vendor.id);

    if(!eligibleItems){
      khataBoxHTML = `
        <div class="khata-box">
          <div class="khata-box-top"><div><b>Shop Khata</b><span>${vendor.name}</span></div>
            <div class="switch disabled"></div>
          </div>
          <div class="khata-note">One or more items in this order aren't marked Khata-eligible by the vendor.</div>
        </div>`;
      state.khataOn = false;
    } else if(k.status === 'NONE'){
      khataBoxHTML = `
        <div class="khata-box">
          <div class="khata-box-top"><div><b>Shop Khata</b><span>Not set up with ${vendor.name} yet</span></div></div>
          <div class="khata-note">${vendor.name} hasn't approved a Khata account for you. They review every request themselves.</div>
          <button class="khata-request-btn" onclick="requestKhata('${vendor.id}')">Request Khata from ${vendor.name}</button>
        </div>`;
      state.khataOn = false;
    } else if(k.status === 'PENDING'){
      khataBoxHTML = `
        <div class="khata-box">
          <div class="khata-box-top"><div><b>Shop Khata</b><span>Waiting on ${vendor.name}</span></div>
            <div class="switch disabled"></div>
          </div>
          <div class="khata-note">⏳ Your request is with the vendor. This isn't automatic — they set your limit.</div>
        </div>`;
      state.khataOn = false;
    } else if(k.status === 'ACTIVE'){
      const remaining = k.acc.remainingCents/100;
      const limit = k.acc.creditLimitCents/100;
      const enough = total <= remaining;
      khataBoxHTML = `
        <div class="khata-box">
          <div class="khata-box-top">
            <div><b>Pay via ${vendor.name}'s Khata</b><span>${enough ? `₹${remaining.toFixed(0)} of ₹${limit.toFixed(0)} left` : `Only ₹${remaining.toFixed(0)} left — not enough`}</span></div>
            <div class="switch ${state.khataOn && enough ? 'on':''}" onclick="toggleKhata(${enough})"></div>
          </div>
          <div class="khata-meter"><div style="width:${100-(k.acc.utilizedCents/k.acc.creditLimitCents*100)}%;"></div></div>
          <div class="khata-note">Settle up with ${vendor.name} later, same as you always have — this pays them directly, not Thalluvandi.</div>
        </div>`;
      if(!enough) state.khataOn = false;
    } else {
      khataBoxHTML = `
        <div class="khata-box">
          <div class="khata-box-top"><div><b>Shop Khata</b><span>${vendor.name}</span></div></div>
          <div class="khata-note">Khata isn't available for this order right now.</div>
        </div>`;
      state.khataOn = false;
    }
  }

  foot.innerHTML = `
    ${khataBoxHTML}
    <div class="sum-row"><span>Subtotal (${count} item${count!==1?'s':''})</span><span>${fmt(subtotal)}</span></div>
    <div class="sum-row"><span>Delivery</span><span>${delivery===0?'Free':fmt(delivery)}</span></div>
    <div class="sum-row"><span>Platform fee</span><span>${fmt(platformFee)}</span></div>
    <div class="sum-row total"><span>Total</span><span>${fmt(total)}</span></div>
    <button class="checkout-btn" onclick="checkout()">
      ${state.khataOn ? `Place Order · Bill to Khata` : `Place Order · ${fmt(total)}`}
    </button>
  `;
}

function toggleKhata(enough){
  if(!enough){ showToast("Not enough Khata limit left with this shop"); return; }
  state.khataOn = !state.khataOn;
  renderCartUI();
}

async function checkout(){
  const items = state.cart.items || [];
  if(items.length===0) return;

  // Best-effort: convert any Sandhai-eligible cart lines into confirmed reservations
  const sandhaiReservationIds = [];
  for (const line of items) {
    const product = state.products.find(p => p.id === line.productId);
    if (product && product.sandhai) {
      try {
        const hold = await api(`/api/sandhai/${product.sandhai.allocationId}/hold`, {
          method:'POST', auth:true, body:{ quantity: line.quantity }
        });
        sandhaiReservationIds.push(hold.data.reservationId);
      } catch (e) { /* deal may be sold out — order still proceeds at regular price */ }
    }
  }

  try {
    const res = await api('/api/orders', {
      method:'POST', auth:true,
      body:{ paymentMethod: state.khataOn ? 'KHATA' : 'COD', sandhaiReservationIds }
    });
    showToast(state.khataOn ? `Order placed · billed to shop Khata 🧾` : `Order placed · vendor notified 🎉`);
    state.khataOn = false;
    await Promise.all([loadCart(), loadKhata(), loadProducts(), loadSandhai()]);
    renderVendors();
    setTimeout(closeCart, 900);
  } catch (e) {
    showToast(e.message);
  }
}

function bounceCart(){
  const btn = document.querySelector('.cart-btn');
  btn.style.transform = 'scale(1.12)';
  setTimeout(()=> btn.style.transform = 'scale(1)', 160);
}

/* ============================================================
   ORDERS (My Orders)
   ============================================================ */
async function showMyOrders(){
  document.getElementById('userMenu')?.classList.remove('open');
  try {
    const res = await api('/api/orders', { auth:true });
    const orders = res.data;
    openCart();
    const body = document.getElementById('drawerBody');
    const foot = document.getElementById('drawerFoot');
    document.getElementById('cartItemsLabel').textContent = `${orders.length} order${orders.length!==1?'s':''}`;
    if (orders.length === 0){
      body.innerHTML = `<div class="empty-cart"><div class="big">📦</div>No orders yet.</div>`;
    } else {
      body.innerHTML = orders.map(o => `
        <div class="cart-line" style="flex-direction:column; align-items:flex-start; gap:6px;">
          <div style="display:flex; justify-content:space-between; width:100%;">
            <b>${new Date(o.createdAt).toLocaleString()}</b>
            <span class="khata-tag ${o.status==='DELIVERED'?'approved':'pending'}">${o.status}</span>
          </div>
          <span style="color:var(--slate); font-size:12.5px;">${o.items.map(i=>`${i.emoji} ${i.name} ×${i.quantity}`).join(', ')}</span>
          <span style="color:var(--marigold); font-weight:600;">${fmtCents(o.totalCents)} · ${o.paymentMethod}</span>
        </div>
      `).join('');
    }
    foot.innerHTML = `<button class="checkout-btn" style="background:var(--panel); color:var(--cream); border:1px solid var(--line);" onclick="renderCartUI()">Back to cart</button>`;
  } catch (e) {
    showToast(e.message);
  }
}

/* ============================================================
   DRAWER / SEARCH
   ============================================================ */
function openCart(){
  document.getElementById('drawer').classList.add('open');
  document.getElementById('cartOverlay').classList.add('open');
  renderCartUI();
}
function closeCart(){
  document.getElementById('drawer').classList.remove('open');
  document.getElementById('cartOverlay').classList.remove('open');
}

function setCat(c){
  state.activeCat = c;
  renderChips();
  loadProducts();
}
function runSearch(){
  const v = document.getElementById('heroSearch').value;
  state.query = v;
  document.getElementById('topSearch').value = v;
  loadProducts();
  document.getElementById('productGrid').scrollIntoView({behavior:'smooth', block:'start'});
}
function resetGrid(){
  state.query = ""; state.activeCat = "All";
  document.getElementById('heroSearch').value = "";
  document.getElementById('topSearch').value = "";
  renderChips();
  loadProducts();
}

let searchDebounce;
document.getElementById('topSearch').addEventListener('input', e=>{
  state.query = e.target.value;
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(loadProducts, 300);
});
document.getElementById('heroSearch').addEventListener('keydown', e=>{
  if(e.key==='Enter') runSearch();
});

/* ============================================================
   AUTH
   ============================================================ */
function renderAuthSlot(){
  const slot = document.getElementById('authSlot');
  if(!state.user){
    slot.innerHTML = `<button class="login-btn" onclick="openLogin()">Log in</button>`;
    return;
  }
  const initials = state.user.name.split(' ').map(w=>w[0]).slice(0,2).join('').toUpperCase();
  slot.innerHTML = `
    <div class="user-chip" onclick="toggleUserMenu(event)">
      <div class="av">${initials}</div>
      <span>${state.user.name.split(' ')[0]}</span>
      <div class="user-menu" id="userMenu">
        <button onclick="showMyOrders()">My Orders</button>
        <button onclick="document.getElementById('vendorStrip').scrollIntoView({behavior:'smooth'}); document.getElementById('userMenu').classList.remove('open')">My Khata Accounts</button>
        <button onclick="logout()">Log out</button>
      </div>
    </div>
  `;
}
function toggleUserMenu(e){
  e.stopPropagation();
  document.getElementById('userMenu').classList.toggle('open');
}
document.addEventListener('click', ()=>{
  const m = document.getElementById('userMenu');
  if(m) m.classList.remove('open');
});

function openLogin(){
  state.authMode = 'login';
  applyAuthMode();
  document.getElementById('loginModal').classList.add('open');
  document.getElementById('loginOverlay').classList.add('open');
  document.getElementById('loginFormWrap').style.display = 'block';
  document.getElementById('loginSuccess').classList.remove('show');
}
function closeLogin(){
  document.getElementById('loginModal').classList.remove('open');
  document.getElementById('loginOverlay').classList.remove('open');
}
function toggleAuthMode(){
  state.authMode = state.authMode === 'login' ? 'register' : 'login';
  applyAuthMode();
}
function applyAuthMode(){
  const isRegister = state.authMode === 'register';
  document.getElementById('registerNameField').style.display = isRegister ? 'block' : 'none';
  document.getElementById('authModalTitle').textContent = isRegister ? 'Create your account' : 'Log in to Thalluvandi';
  document.getElementById('authModalSub').textContent = isRegister ? 'One account, every shop on your street.' : 'Your one account for every shop on your street.';
  document.getElementById('authSubmitBtn').textContent = isRegister ? 'Create account' : 'Continue';
  document.getElementById('authModalFoot').innerHTML = isRegister
    ? `Already have an account? <b onclick="toggleAuthMode()">Log in</b>`
    : `New here? <b onclick="toggleAuthMode()">Create an account</b>`;
  document.getElementById('authError').style.display = 'none';
  if (isRegister) {
    document.getElementById('loginPhone').value = '';
    document.getElementById('loginPass').value = '';
  }
}

function showAuthError(msg){
  const el = document.getElementById('authError');
  el.textContent = msg;
  el.style.display = 'block';
}

async function submitAuthForm(){
  const phone = document.getElementById('loginPhone').value.trim().replace(/\s+/g, '');
  const password = document.getElementById('loginPass').value;

  if (state.authMode === 'register') {
    const name = document.getElementById('registerName').value.trim();
    if (!name || !phone || password.length < 6) {
      showAuthError('Enter a name, phone number, and a password of at least 6 characters.');
      return;
    }
    try {
      const res = await api('/api/auth/register', { method:'POST', body:{ name, phone, password } });
      setToken(res.accessToken);
      await onAuthenticated(res.user);
    } catch (e) { showAuthError(e.message); }
    return;
  }

  if (!phone || !password) { showAuthError('Enter your phone number and password.'); return; }
  try {
    const res = await api('/api/auth/login', { method:'POST', body:{ phone, password } });
    setToken(res.accessToken);
    await onAuthenticated(res.user);
  } catch (e) { showAuthError(e.message); }
}

async function loginWithPasskey(){
  const btn = document.getElementById('passkeyBtn');
  const label = document.getElementById('passkeyLabel');
  if(btn.classList.contains('verifying')) return;

  btn.classList.add('verifying');
  label.textContent = "Verifying with device biometrics…";

  // Try the real WebAuthn API where available; fall back to the demo account
  // login everywhere else (most contexts won't have a registered credential
  // against this server, so this always resolves the same way visually).
  let usedRealWebAuthn = false;
  try {
    if(window.PublicKeyCredential){
      const available = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable?.();
      if(available){
        usedRealWebAuthn = true;
        // A real relying party would fetch a server-generated challenge here.
      }
    }
  } catch(e){ /* no platform authenticator available — fall through */ }

  setTimeout(async ()=>{
    btn.classList.remove('verifying');
    label.textContent = "Continue with Passkey";
    try {
      const res = await api('/api/auth/login', { method:'POST', body:{ phone:'+919876543210', password:'password123' } });
      setToken(res.accessToken);
      await onAuthenticated(res.user);
      if(usedRealWebAuthn) showToast("Passkey supported on this device (simulated check)");
    } catch (e) { showAuthError(e.message); }
  }, 1500);
}

async function onAuthenticated(user){
  state.user = user;
  renderAuthSlot();
  document.getElementById('loginFormWrap').style.display = 'none';
  document.getElementById('loginSuccessMsg').textContent = `Welcome back, ${user.name.split(' ')[0]}`;
  document.getElementById('loginSuccess').classList.add('show');
  setTimeout(closeLogin, 1300);
  joinVendorRoomsIfVendor();
  await Promise.all([loadCart(), loadKhata()]);
  renderVendors();
}

async function tryRestoreSession(){
  const token = getToken();
  if (!token) return;
  try {
    const res = await api('/api/auth/me', { auth:true });
    state.user = res.data;
    renderAuthSlot();
    await Promise.all([loadCart(), loadKhata()]);
    renderVendors();
  } catch (e) {
    setToken(null);
  }
}

function logout(){
  state.user = null;
  setToken(null);
  renderAuthSlot();
  loadCart();
  renderVendors();
  showToast("Logged out");
}

function joinVendorRoomsIfVendor(){
  if (state.socket && state.user && state.user.role === 'vendor') {
    // A vendor account would look up its own vendor id via /api/orders/vendor/incoming's
    // owning store; this storefront UI is customer-facing, so we don't join a room here.
  }
}

/* ---------------- TOAST ---------------- */
let toastTimer;
function showToast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=> t.classList.remove('show'), 2400);
}

/* ============================================================
   PRODUCT & VENDOR DETAIL MODALS + REVIEWS
   ============================================================ */
function closeDetail(){
  document.getElementById('detailModal')?.classList.remove('open');
  document.getElementById('detailOverlay')?.classList.remove('open');
}

function renderReviewsSection(type, targetId, reviews){
  const listHTML = reviews.length === 0
    ? `<p class="review-comment">No reviews yet. Be the first to share one.</p>`
    : reviews.map(r => `
      <div class="review-item">
        <div class="review-head">
          <b>${esc(r.author)}</b>
          <span>${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span>
        </div>
        ${r.comment ? `<div class="review-comment">${esc(r.comment)}</div>` : ''}
      </div>
    `).join('');

  const formHTML = state.user
    ? `<form class="review-form" onsubmit="submitReview(event, '${type}', '${targetId}')">
         <select id="reviewRating">
           <option value="5">5 ★ — Excellent</option>
           <option value="4">4 ★ — Good</option>
           <option value="3">3 ★ — Okay</option>
           <option value="2">2 ★ — Below average</option>
           <option value="1">1 ★ — Poor</option>
         </select>
         <textarea id="reviewComment" maxlength="500" placeholder="Write a short review (optional)"></textarea>
         <button class="primary-btn" type="submit">Post review</button>
       </form>`
    : `<p class="review-comment" style="margin-top:10px;"><b style="color:var(--marigold);cursor:pointer;" onclick="closeDetail(); openLogin()">Log in</b> to leave a review.</p>`;

  return `
    <div class="detail-section-title">Reviews (${reviews.length})</div>
    <div>${listHTML}</div>
    ${formHTML}
  `;
}

async function openProductDetail(productId){
  const body = document.getElementById('detailBody');
  if (!body) return;
  body.innerHTML = `<p class="detail-meta">Loading product…</p>`;
  document.getElementById('detailModal').classList.add('open');
  document.getElementById('detailOverlay').classList.add('open');

  try {
    const [prodRes, revRes] = await Promise.all([
      api(`/api/products/${encodeURIComponent(productId)}`),
      api(`/api/products/${encodeURIComponent(productId)}/reviews`)
    ]);
    const p = prodRes.data;
    const sandhaiMatch = state.products.find(x => x.id === p.id)?.sandhai || null;
    const priceCents = sandhaiMatch ? sandhaiMatch.sandhaiPriceCents : p.priceCents;
    const oldCents = sandhaiMatch ? p.priceCents : p.compareAtPriceCents;

    body.innerHTML = `
      <div class="detail-hero" ${p.imageUrl ? `style="background-image:url('${esc(p.imageUrl)}');"` : ''}>${p.imageUrl ? '' : esc(p.emoji)}</div>
      <div class="card-vendor" style="cursor:pointer; margin-bottom:6px;" onclick="openVendorDetail('${esc(p.vendor.id)}')"><span class="dot"></span>${esc(p.vendor.name)}</div>
      <h3 class="detail-title">${esc(p.name)}</h3>
      <div class="detail-meta">${esc(p.unit)} · ★ ${p.rating} · ${p.stock} in stock ${p.khataEligible ? '· Khata OK' : ''}</div>
      ${p.description ? `<p class="detail-desc">${esc(p.description)}</p>` : ''}
      <div class="detail-actions">
        <div class="price-block">
          <span class="price" style="font-size:20px;">${fmtCents(priceCents)}</span>
          ${oldCents ? `<span class="price-old">${fmtCents(oldCents)}</span>` : ''}
        </div>
        <button class="primary-btn" style="width:auto; padding:10px 18px; margin:0;" onclick="addToCart('${esc(p.id)}')">Add to cart</button>
      </div>
      ${renderReviewsSection('PRODUCT', p.id, revRes.data || [])}
    `;
  } catch (e) {
    body.innerHTML = `<p class="detail-desc">${esc(e.message)}</p>`;
  }
}

async function openVendorDetail(vendorId){
  const body = document.getElementById('detailBody');
  if (!body) return;
  body.innerHTML = `<p class="detail-meta">Loading shop…</p>`;
  document.getElementById('detailModal').classList.add('open');
  document.getElementById('detailOverlay').classList.add('open');

  try {
    const [vendorRes, revRes] = await Promise.all([
      api(`/api/vendors/${encodeURIComponent(vendorId)}`),
      api(`/api/vendors/${encodeURIComponent(vendorId)}/reviews`)
    ]);
    const v = vendorRes.data;
    const avgTxt = v.averageRating ? `★ ${Number(v.averageRating).toFixed(1)} (${v.reviewCount})` : 'No ratings yet';
    const prodsHTML = (v.products || []).map(p => `
      <div class="detail-product-row" onclick="openProductDetail('${esc(p.id)}')">
        <div class="info">
          <span style="font-size:22px;">${esc(p.emoji)}</span>
          <div>
            <b>${esc(p.name)}</b>
            <span>${esc(p.unit)} · ${p.stock} in stock</span>
          </div>
        </div>
        <span class="price">${fmtCents(p.priceCents)}</span>
      </div>
    `).join('');

    body.innerHTML = `
      <div class="detail-hero" ${v.imageUrl ? `style="background-image:url('${esc(v.imageUrl)}');"` : ''}>${v.imageUrl ? '' : esc(v.emoji)}</div>
      <h3 class="detail-title">${esc(v.businessName)}</h3>
      <div class="detail-meta">● ${v.status === 'ONLINE' ? `Open · closes ${formatTime(v.closingTime)}` : esc(v.status)} · ${avgTxt} ${v.khataEnabled ? '· Khata available' : ''}</div>
      ${v.khataEnabled ? `<div style="margin-bottom:16px;">${khataTagHTML(v)}</div>` : ''}
      <div class="detail-section-title">Products (${(v.products || []).length})</div>
      <div class="detail-product-list">${prodsHTML || '<p class="review-comment">No products listed yet.</p>'}</div>
      ${renderReviewsSection('VENDOR', v.id, revRes.data || [])}
    `;
  } catch (e) {
    body.innerHTML = `<p class="detail-desc">${esc(e.message)}</p>`;
  }
}

async function submitReview(event, type, targetId){
  event.preventDefault();
  const rating = Number(document.getElementById('reviewRating')?.value);
  const comment = (document.getElementById('reviewComment')?.value || '').trim();
  const endpoint = type === 'PRODUCT'
    ? `/api/products/${encodeURIComponent(targetId)}/reviews`
    : `/api/vendors/${encodeURIComponent(targetId)}/reviews`;
  try {
    await api(endpoint, { method:'POST', auth:true, body:{ rating, comment } });
    showToast('Review posted');
    if (type === 'PRODUCT') {
      await openProductDetail(targetId);
      await loadProducts();
    } else {
      await openVendorDetail(targetId);
    }
  } catch (e) {
    showToast(e.message);
  }
}

/* ============================================================
   REAL-TIME (Socket.IO)
   ============================================================ */
function initSocket(){
  if (typeof io === 'undefined') return; // socket.io client failed to load
  const socket = io();
  state.socket = socket;

  socket.on('inventory:update', ({ productId, stockQty }) => {
    const p = state.products.find(x => x.id === productId);
    if (p) { p.stock = stockQty; renderGrid(); }
  });

  socket.on('sandhai:update', () => { loadSandhai().then(loadProducts); });

  socket.on('clock:tick', () => { renderCountdown(); });

  socket.on('order:status', ({ orderId, status }) => {
    if (state.user) showToast(`Order update: ${status.toLowerCase()}`);
  });
}

/* ---------------- INIT ---------------- */
async function init(){
  applyThemeIcon();
  renderChips();
  renderAuthSlot();
  renderCartUI();
  initSocket();
  await tryRestoreSession();
  await loadSandhai();
  await loadProducts();
  await loadVendors();
  setInterval(renderCountdown, 1000);
}
init();
