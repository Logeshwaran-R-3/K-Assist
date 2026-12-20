// Seed the Cognito demo users' shops end-to-end through the public API:
// sign in (USER_PASSWORD_AUTH) -> onboard shops -> canonical catalogue
// variants + shop bindings + opening stock -> one procurement request ->
// supplier bid -> select/accept -> dispatch -> receipt -> payment.
//
// Usage (password comes from infra/.env.local key KASSIST_DEMO_PASSWORD;
// this script never hardcodes or prints it):
//   $env:DEMO_PASSWORD = '<from infra/.env.local>'
//   node scripts/seed-demo.mjs
// Optional env overrides:
//   DEMO_API_BASE_URL        default: prod stage root (below)
//   DEMO_API_PREFIX          default: '' (stage-root GW, cf. apps/mobile/public/config.js)
//   DEMO_COGNITO_CLIENT_ID   default: prod Business client (below)
//   DEMO_AWS_REGION          default: ap-south-1
//
// Re-runs are safe: existing shops/variants are discovered and reused,
// stock is topped up (never duplicated), and every mutation carries a
// stable Idempotency-Key. Prints only non-secret ids/counts.
//
// GSTINs are the public TEST registry values the API accepts in
// dev/demo (services/api/src/verification.mjs TEST_GSTIN_REGISTRY) —
// never real GSTINs.
import { randomUUID } from 'node:crypto';

const BASE = (process.env.DEMO_API_BASE_URL || 'https://0ridh27fo9.execute-api.ap-south-1.amazonaws.com/prod').replace(/\/+$/, '');
const PREFIX_RAW = process.env.DEMO_API_PREFIX ?? '';
const PREFIX = PREFIX_RAW ? `/${PREFIX_RAW.replace(/^\/+|\/+$/g, '')}` : '';
const REGION = process.env.DEMO_AWS_REGION || 'ap-south-1';
const CLIENT_ID = process.env.DEMO_COGNITO_CLIENT_ID || '23548narruoojs8hj8cp5e307m';
const PASSWORD = process.env.DEMO_PASSWORD || '';

const POINT = { lat: 9.9252, lng: 78.1198 }; // Madurai (app fallback point)
const USERS = {
  retailer: { phone: '+919000000001', role: 'Retailer', shopName: 'Meenakshi Stores', gstin: '33ABCDE1234F1Z5', address: '14, East Masi Street, Madurai 625001' },
  supplier: { phone: '+919000000002', role: 'Supplier', shopName: 'Sri Lakshmi Traders', gstin: '33AAKCS9999F1Z5', address: 'Madurai, Tamil Nadu' },
  staff: { phone: '+919000000003', role: 'Staff' },
};
// Grocery subset of apps/mobile/public/data.js KASSIST_SEED variants
// (name without pack suffix, as POST /catalogue/products expects).
const SEED_ITEMS = [
  { key: 'atta500', name: 'Aashirvaad Atta', brand: 'Aashirvaad', packSize: 500, packUnit: 'g', pricePaise: 2750, threshold: 10, retailerQty: 42, supplierQty: 100 },
  { key: 'atta1k', name: 'Aashirvaad Atta', brand: 'Aashirvaad', packSize: 1, packUnit: 'kg', pricePaise: 5400, threshold: 10, retailerQty: 4, supplierQty: 200 },
  { key: 'toor', name: 'Toor Dal', brand: 'Unbranded', packSize: 1, packUnit: 'kg', pricePaise: 14500, threshold: 5, retailerQty: 0, supplierQty: 50 },
  { key: 'oil', name: 'Sunflower Oil', brand: 'Sunlite', packSize: 1, packUnit: 'litre', pricePaise: 13200, threshold: 6, retailerQty: 3, supplierQty: 100 },
  { key: 'rice', name: 'Ponni Rice', brand: 'Unbranded', packSize: 5, packUnit: 'kg', pricePaise: 34000, threshold: 15, retailerQty: 60, supplierQty: 100 },
];
const RICE = SEED_ITEMS.find((i) => i.key === 'rice');
const REQUEST_QTY = 10;
const BID_UNIT_PAISE = 30000; // below retailer selling price (34000) — margin positive
const REQUEST_TITLE = `Seed demo: Ponni Rice 5 kg x${REQUEST_QTY}`;

const summary = { apiBaseUrl: `${BASE}${PREFIX}`, users: {}, catalogue: {}, stockTopUps: [] };
let step = 'init';

if (!PASSWORD) {
  console.error('seed-demo: DEMO_PASSWORD is required (set it from infra/.env.local KASSIST_DEMO_PASSWORD; never commit it).');
  process.exit(2);
}
try { new URL(BASE); } catch {
  console.error(`seed-demo: DEMO_API_BASE_URL is not a valid URL: ${BASE}`);
  process.exit(2);
}

function fail(message) {
  throw new Error(message);
}

// --- Cognito (raw JSON API, same shape as apps/mobile/public/api.js) ---
async function cognito(op, params) {
  const res = await fetch(`https://cognito-idp.${REGION}.amazonaws.com/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': `AWSCognitoIdentityProviderService.${op}` },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = String(data.__type || '').split(/[.#]/).filter(Boolean).pop() || `HTTP_${res.status}`;
    fail(`Cognito ${op} failed (${res.status} ${code}): ${data.message || code}`);
  }
  return data;
}

function decodeIdToken(idToken) {
  try {
    const payload = idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(Buffer.from(payload, 'base64').toString('utf8'));
  } catch { return {}; }
}

async function signIn(phone) {
  const first = await cognito('InitiateAuth', {
    ClientId: CLIENT_ID,
    AuthFlow: 'USER_PASSWORD_AUTH',
    AuthParameters: { USERNAME: phone, PASSWORD },
  });
  let result = first;
  if (first.ChallengeName === 'FORCE_CHANGE_PASSWORD') {
    result = await cognito('RespondToAuthChallenge', {
      ClientId: CLIENT_ID,
      ChallengeName: 'FORCE_CHANGE_PASSWORD',
      ChallengeResponses: { USERNAME: phone, NEW_PASSWORD: PASSWORD },
      Session: first.Session,
    });
  } else if (first.ChallengeName) {
    fail(`sign-in for ${phone} returned unsupported challenge ${first.ChallengeName}`);
  }
  const auth = result.AuthenticationResult || {};
  if (!auth.IdToken) fail(`sign-in for ${phone} returned no IdToken`);
  const claims = decodeIdToken(auth.IdToken);
  return {
    phone,
    idToken: auth.IdToken,
    roleClaim: claims['custom:account_type'] || null,
    hasPrimaryShopClaim: Boolean(claims['custom:primary_shop_id']),
  };
}

// --- Public API (Authorization: Bearer <IdToken>, per apps/mobile/public/api.js) ---
async function api(session, method, path, { body, idem } = {}) {
  const headers = { 'content-type': 'application/json', Authorization: `Bearer ${session.idToken}` };
  if (idem) headers['Idempotency-Key'] = idem;
  const res = await fetch(`${BASE}${PREFIX}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error || {};
    const e = new Error(`API ${method} ${path} -> ${res.status} ${err.code || ''}: ${err.message || res.statusText}`.trim());
    e.status = res.status;
    e.code = err.code || null;
    throw e;
  }
  return data;
}
const post = (session, path, body, idem) => api(session, 'POST', path, { body, idem: idem || `seed-demo:${randomUUID()}` });
const isConflict = (e) => e.status === 409;

// Shop discovery/onboarding: reuse the token's shop scope when present
// (custom:primary_shop_id claim and/or active memberships, resolved
// server-side per request in lambda.mjs); otherwise verify a new shop
// with a TEST GSTIN. The verification route creates the owner
// membership, so the *next* /me already carries the new shopId.
async function ensureShop(session, user) {
  const me = await api(session, 'GET', '/me');
  if (me.shopIds?.length) return me.shopIds[0];
  const verified = await post(session, '/shops/verification', {
    gstin: user.gstin, shopName: user.shopName, address: user.address,
    category: 'Grocery', photoAttached: true, lat: POINT.lat, lng: POINT.lng,
  }, `seed-demo:verify:${user.phone}`);
  if (verified.status !== 'Verified') {
    fail(`shop verification for ${user.phone} not Verified: ${(verified.reasons || []).join(', ') || verified.status}`);
  }
  const after = await api(session, 'GET', '/me');
  const shopId = after.shopIds?.[0] || null;
  if (!shopId) {
    fail(`shop created for ${user.phone} (shopId ${verified.shopId}) but the token still carries no shop scope — the demo user needs a custom:primary_shop_id claim or membership resolution server-side`);
  }
  return shopId;
}

async function listShopVariants(session, shopId) {
  const res = await api(session, 'GET', `/shops/${encodeURIComponent(shopId)}/variants`);
  return res.variants ?? [];
}

const normText = (v) => String(v ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
function itemRowMatches(row, item) {
  const display = normText(row.name);
  const pack = { size: String(item.packSize), unit: item.packUnit.toLowerCase() };
  const candidates = [
    `${item.name} ${pack.size} ${pack.unit}`,
    `${item.name} ${pack.size} ${pack.unit === 'litre' ? 'l' : pack.unit}`,
  ].map(normText);
  return candidates.includes(display);
}

async function resolveVariantId(session, item) {
  const res = await api(session, 'POST', '/catalogue/resolve', {
    body: { text: item.name, hints: { brand: item.brand, packSize: item.packSize, packUnit: item.packUnit } },
  });
  const found = [res.variant, ...(res.candidates ?? [])].filter(Boolean)
    .find((c) => String(c.packSize) === String(item.packSize)
      && normText(c.packUnit) === normText(item.packUnit)
      && (!item.brand || normText(c.brand) === normText(item.brand)));
  return found?.variantId ?? null;
}

// Create missing canonical products/variants; reuse whatever the shop
// variant list already exposes (it unions every Active catalogue
// variant, bound or not — services/api/src/index.mjs). The fix in
// catalogue.mjs also makes retailer Add-Item proposals for these items
// map onto the same canonical ids instead of provisional duplicates.
async function ensureCatalogue(retailerSession, retailerShopId) {
  const byKey = {};
  let rows = await listShopVariants(retailerSession, retailerShopId);
  for (const item of SEED_ITEMS) {
    let row = rows.find((r) => itemRowMatches(r, item));
    if (row) { byKey[item.key] = row.variantId; continue; }
    let productId = null;
    try {
      const product = await post(retailerSession, '/catalogue/products',
        { name: item.name, brand: item.brand, category: 'Grocery' }, `seed-demo:product:${item.key}`);
      productId = product.id;
    } catch (e) {
      if (!isConflict(e)) throw e;
      const existing = await resolveVariantId(retailerSession, item);
      if (existing) { byKey[item.key] = existing; continue; }
      // Product exists but this pack is missing (partial state). Recover
      // the productId from a sibling variant row (same product name+brand)
      // and create just the missing variant via the public API.
      const sibling = rows.find((r) => r.productId
        && normText(r.brand) === normText(item.brand)
        && normText(r.name).startsWith(normText(item.name)));
      if (!sibling?.productId) fail(`product ${item.name}/${item.brand} exists but variant ${item.key} could not be discovered — create it manually via POST /catalogue/variants`);
      try {
        const variant = await post(retailerSession, '/catalogue/variants',
          { productId: sibling.productId, packSize: item.packSize, packUnit: item.packUnit }, `seed-demo:variant:${item.key}`);
        byKey[item.key] = variant.id;
      } catch (e2) {
        if (!isConflict(e2)) throw e2;
        const retry = await resolveVariantId(retailerSession, item);
        if (!retry) throw e2;
        byKey[item.key] = retry;
      }
      rows = await listShopVariants(retailerSession, retailerShopId);
      continue;
    }
    try {
      const variant = await post(retailerSession, '/catalogue/variants',
        { productId, packSize: item.packSize, packUnit: item.packUnit }, `seed-demo:variant:${item.key}`);
      byKey[item.key] = variant.id;
    } catch (e) {
      if (!isConflict(e)) throw e;
      const existing = await resolveVariantId(retailerSession, item);
      if (!existing) throw e;
      byKey[item.key] = existing;
    }
    rows = await listShopVariants(retailerSession, retailerShopId);
  }
  return byKey;
}

// Bind every seed variant to a shop and top its stock up to the seed
// target (Opening movements; delta derived from the live projection so
// re-runs never double-count). Idempotency keys embed the delta.
async function bindAndStock(session, shopId, qtyField, shopTag, byKey) {
  const rows = await listShopVariants(session, shopId);
  const qtyByVariant = new Map(rows.map((r) => [r.variantId, Number(r.qty ?? 0)]));
  for (const item of SEED_ITEMS) {
    const variantId = byKey[item.key];
    await post(session, '/shop-variants',
      { shopId, variantId, pricePaise: item.pricePaise, threshold: item.threshold },
      `seed-demo:bind:${shopTag}:${item.key}`);
    const target = item[qtyField];
    const delta = target - (qtyByVariant.get(variantId) ?? 0);
    if (delta > 0) {
      await post(session, '/inventory/movements',
        { shopId, variantId, delta, type: 'Opening' },
        `seed-demo:opening:${shopTag}:${item.key}:${delta}`);
      summary.stockTopUps.push({ shop: shopTag, item: item.key, delta });
    }
  }
}

// Voice aliases so spoken Tamil/romanised names resolve server-side
// (e.g. 'rendu thuvaram paruppu' -> Toor Dal). Idempotent: skip when the
// alias already resolves to the same variant.
const SEED_ALIASES = [
  ['toor', 'thuvaram paruppu'],
  ['oil', 'sunflower oil'],
  ['rice', 'ponni arisi'],
];
async function ensureAliases(session, byKey) {
  summary.aliases = [];
  for (const [key, alias] of SEED_ALIASES) {
    const variantId = byKey[key];
    if (!variantId) continue;
    const res = await api(session, 'POST', '/catalogue/resolve', { body: { text: alias } });
    if (res.variant?.variantId === variantId) { summary.aliases.push({ key, alias, status: 'exists' }); continue; }
    await post(session, '/catalogue/aliases', { variantId, alias, language: 'en' }, `seed-demo:alias:${key}:${alias.replace(/\s+/g, '-')}`);
    summary.aliases.push({ key, alias, status: 'created' });
  }
}

async function seedSupplierPresence(supplierSession, supplierShopId, byKey) {
  // Stable idempotency key: exact re-runs replay instead of stacking areas.
  await post(supplierSession, '/supplier/service-area',
    { lat: POINT.lat, lng: POINT.lng, radiusKm: 12, label: 'Madurai (seed demo)' },
    'seed-demo:supplier-area');
  for (const item of SEED_ITEMS) {
    await post(supplierSession, '/supplier/availability',
      { variantId: byKey[item.key], typicalQty: item.supplierQty },
      `seed-demo:availability:${item.key}`);
  }
  void supplierShopId;
}

async function listOrders(session) {
  const res = await api(session, 'GET', '/orders');
  return res.orders ?? [];
}

async function ensureBid(retailerSession, supplierSession, request, supplierShopId, riceVariantId) {
  const cards = await api(retailerSession, 'GET', `/bid-cards?requestId=${encodeURIComponent(request.id)}`);
  const mine = (cards.cards ?? []).find((c) => c.supplierShopId === supplierShopId && ['Current', 'Selected'].includes(c.bidStatus));
  if (mine) return mine.bidId;
  const bid = await post(supplierSession, '/bids', {
    requestId: request.id,
    items: [{ variantId: riceVariantId, availQty: REQUEST_QTY, unitPaise: BID_UNIT_PAISE }],
    deliveryEstimateAt: new Date(Date.now() + 6 * 3600e3).toISOString(),
  }, 'seed-demo:bid:create');
  return bid.id;
}

// One full procurement cycle on the rice variant. Every stage is
// resumable: existing request/bid/order state is discovered via the
// party-scoped list reads and only missing transitions are applied.
async function runProcurement({ retailerSession, supplierSession, retailerShopId, supplierShopId, byKey }) {
  const riceVariantId = byKey[RICE.key];
  const reqs = (await api(retailerSession, 'GET', '/requests')).requests ?? [];
  let request = reqs.filter((r) => r.title === REQUEST_TITLE).at(-1) ?? null;
  if (!request) {
    request = await post(retailerSession, '/requests', {
      title: REQUEST_TITLE,
      items: [{ variantId: riceVariantId, qty: REQUEST_QTY }],
      deliveryPoint: POINT,
      preciseLocation: POINT,
      closesAt: new Date(Date.now() + 24 * 3600e3).toISOString(),
      acceptByAt: new Date(Date.now() + 48 * 3600e3).toISOString(),
    }, 'seed-demo:request:create');
  }
  summary.requestId = request.id;
  summary.requestStatus = request.status;

  if (request.status === 'Draft') {
    request = await post(retailerSession, '/requests/publish', { requestId: request.id }, 'seed-demo:request:publish');
    summary.requestStatus = request.status;
  }
  if (request.status === 'Open') {
    const bidId = await ensureBid(retailerSession, supplierSession, request, supplierShopId, riceVariantId);
    summary.bidId = bidId;
    request = await post(retailerSession, '/requests/close', { requestId: request.id }, 'seed-demo:request:close');
    summary.requestStatus = request.status;
  }

  let order = (await listOrders(retailerSession)).find((o) => o.requestId === request.id) ?? null;
  if (!order) {
    const bidId = summary.bidId || await ensureBid(retailerSession, supplierSession, request, supplierShopId, riceVariantId);
    summary.bidId = bidId;
    order = await post(retailerSession, '/requests/select',
      { requestId: request.id, bidId, mode: 'full' }, 'seed-demo:order:select');
  }
  summary.orderId = order.id;
  summary.bidId = summary.bidId || order.bidId || null;

  if (order.status === 'Pending Supplier Acceptance') {
    order = await post(supplierSession, '/orders/respond', { orderId: order.id, action: 'accept' }, 'seed-demo:order:accept');
  }
  if (order.status === 'Accepted') {
    // markDispatch returns { orderId, status, dispatch } — no `id` field.
    const dispatched = await post(supplierSession, '/orders/dispatch',
      { orderId: order.id, loads: [{ variantId: riceVariantId, qty: REQUEST_QTY }] }, 'seed-demo:order:dispatch');
    order = { ...order, status: dispatched.status, id: dispatched.orderId ?? order.id };
  }
  if (['Dispatched', 'PartiallyDispatched'].includes(order.status)) {
    await post(retailerSession, '/orders/receipt',
      { orderId: order.id, lines: [{ variantId: riceVariantId, receivedQty: REQUEST_QTY }] }, 'seed-demo:order:receipt');
    order = (await listOrders(retailerSession)).find((o) => o.id === order.id) ?? order;
  }
  summary.orderStatus = order.status;

  // Payment: record the outstanding payable retailer -> supplier, then
  // the supplier acknowledges (only acknowledged payments settle, BR-06).
  try {
    const payable = await api(retailerSession, 'GET', `/orders/payable?orderId=${encodeURIComponent(order.id)}`);
    if (payable.outstandingPaise > 0) {
      const payment = await post(retailerSession, '/payments', {
        orderId: order.id, fromShopId: retailerShopId, toShopId: supplierShopId,
        amountPaise: payable.outstandingPaise, method: 'UPI', note: 'seed demo payment',
      }, 'seed-demo:payment:record');
      summary.paymentId = payment.id;
      await post(supplierSession, '/payments/acknowledge', { paymentId: payment.id }, 'seed-demo:payment:ack');
      summary.paymentStatus = 'Acknowledged';
    } else {
      summary.paymentStatus = 'Already settled';
    }
  } catch (e) {
    summary.paymentStatus = `skipped: ${e.message}`;
  }
}

async function main() {
  step = 'sign-in retailer';
  const retailerSession = await signIn(USERS.retailer.phone);
  step = 'sign-in supplier';
  const supplierSession = await signIn(USERS.supplier.phone);
  step = 'sign-in staff';
  const staffSession = await signIn(USERS.staff.phone);
  summary.users.retailer = { phone: USERS.retailer.phone, roleClaim: retailerSession.roleClaim, hasPrimaryShopClaim: retailerSession.hasPrimaryShopClaim };
  summary.users.supplier = { phone: USERS.supplier.phone, roleClaim: supplierSession.roleClaim, hasPrimaryShopClaim: supplierSession.hasPrimaryShopClaim };
  summary.users.staff = { phone: USERS.staff.phone, roleClaim: staffSession.roleClaim, hasPrimaryShopClaim: staffSession.hasPrimaryShopClaim };

  step = 'onboard retailer shop';
  const retailerShopId = await ensureShop(retailerSession, USERS.retailer);
  step = 'onboard supplier shop';
  const supplierShopId = await ensureShop(supplierSession, USERS.supplier);
  step = 'discover staff shops';
  const staffMe = await api(staffSession, 'GET', '/me').catch(() => ({ shopIds: [] }));
  summary.users.retailer.shopId = retailerShopId;
  summary.users.supplier.shopId = supplierShopId;
  summary.users.staff.shopIds = staffMe.shopIds ?? [];

  step = 'ensure catalogue variants';
  const byKey = await ensureCatalogue(retailerSession, retailerShopId);
  summary.catalogue.variants = Object.fromEntries(SEED_ITEMS.map((i) => [i.key, byKey[i.key]]));
  summary.catalogue.variantCount = Object.keys(byKey).length;

  step = 'ensure voice aliases';
  await ensureAliases(retailerSession, byKey);

  step = 'bind + stock retailer shop';
  await bindAndStock(retailerSession, retailerShopId, 'retailerQty', 'retailer', byKey);
  step = 'bind + stock supplier shop';
  await bindAndStock(supplierSession, supplierShopId, 'supplierQty', 'supplier', byKey);
  step = 'seed supplier presence';
  await seedSupplierPresence(supplierSession, supplierShopId, byKey);

  step = 'procurement flow';
  await runProcurement({ retailerSession, supplierSession, retailerShopId, supplierShopId, byKey });

  console.log('seed-demo summary:');
  console.log(JSON.stringify(summary, null, 2));
}

try {
  await main();
} catch (e) {
  console.error(`seed-demo: FAILED during "${step}": ${e.message}`);
  console.error('seed-demo partial summary (non-secret):');
  console.error(JSON.stringify(summary, null, 2));
  process.exit(1);
}
