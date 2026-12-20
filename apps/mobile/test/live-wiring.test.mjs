// Session B items 3-8 client wiring: api.js voice/OCR/push providers against
// stubbed fetch, plus app.js needle checks for the live commit adapter,
// multi-item request builder, bid filter, supplier search, live reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const API_SRC = read('apps/mobile/public/api.js');
const APP_SRC = read('apps/mobile/public/app.js');
const DATA_SRC = read('apps/mobile/public/data.js');

const LIVE_CFG = {
  apiBaseUrl: 'https://api.example.test',
  region: 'ap-south-1',
  cognito: { businessPoolId: 'ap-south-1_pool123', businessClientId: 'client123' },
};
const DEMO_CFG = { apiBaseUrl: '', region: 'ap-south-1', cognito: { businessPoolId: '', businessClientId: '' } };

function jsonRes(status, data) {
  return { ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error', json: async () => data };
}

function loadApi({ config = LIVE_CFG, fetchImpl } = {}) {
  const store = new Map();
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: fetchImpl || (async () => jsonRes(500, {})),
    crypto: globalThis.crypto,
  };
  sandbox.window = { KASSIST_CONFIG: config, crypto: globalThis.crypto };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(API_SRC, sandbox, { filename: 'api.js' });
  return { API: sandbox.window.KASSIST_API, store };
}

test('voice.draft: live maps Session A lines to client shape; demo returns null', async () => {
  const calls = [];
  const { API } = loadApi({
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return jsonRes(200, {
        lines: [
          { rawText: 'two atta', qty: 2, unit: 'packet', resolution: 'Resolved', variantId: 'v-atta1k', candidates: [] },
          { rawText: 'oil', qty: 1, unit: 'litre', resolution: 'Ambiguous', variantId: null, candidates: ['v-oil', 'v-oil2'] },
        ],
      });
    },
  });
  const lines = await API.voice.draft('two atta, oil');
  assert.equal(calls[0].url, 'https://api.example.test/api/v1/voice/draft');
  assert.deepEqual(calls[0].body, { text: 'two atta, oil' });
  assert.equal(lines[0].spoken, 'two atta');
  assert.equal(lines[0].variantId, 'v-atta1k');
  assert.equal(lines[0].confidence, 0.93);
  assert.equal(lines[1].status, 'Ambiguous');
  assert.equal(lines[1].confidence, 0.52);
  assert.deepEqual(lines[1].candidates, ['v-oil', 'v-oil2']);

  const demo = loadApi({ config: DEMO_CFG, fetchImpl: async () => { throw new Error('must not fetch'); } });
  assert.equal(await demo.API.voice.draft('two atta'), null, 'demo draft falls back to local parser');
});

test('voice STT: uploadAudio parked until presign route lands; Sell wires device STT -> draft -> form', async () => {
  const { API } = loadApi({});
  assert.equal((await API.voice.uploadAudio(new Blob(['x']), { draftId: 'd1' })).skipped, true);
  for (const needle of ['SpeechRecognition', 'webkitSpeechRecognition', 'ta-IN', "'en-IN'", 'MediaRecorder', 'getUserMedia', 'API.voice.draft', 'normalizeTamilNumbers', 'parseVoiceLocal', 'data-voice-line', 'rec.onresult', 'rec.onerror', 'x_listening'])
    assert.ok(APP_SRC.includes(needle), `missing STT wiring: ${needle}`);
  // Tamil-script number words normalize before the server draft parse.
  assert.ok(APP_SRC.includes("['இரண்டு', '2']") && APP_SRC.includes("['கிலோ', 'kg']"), 'Tamil number/unit normalization missing');
});

test('ocr.extractBatch: demo mock contract; live 404 falls back to mock', async () => {
  const demo = loadApi({ config: DEMO_CFG });
  const d = await demo.API.ocr.extractBatch({ purpose: 'Purchase' });
  assert.equal(d.mock, true);
  assert.equal(d.status, 'NeedsReview');
  assert.equal(d.lines.length, 3);
  assert.ok(d.lines.some((l) => l.variantId === 'v-atta1k' && l.confidence === 0.94));
  assert.ok(d.lines.some((l) => l.confidence < 0.8), 'one uncertain line stays unconfirmed-safe');

  const live = loadApi({
    fetchImpl: async () => jsonRes(404, { error: { code: 'NOT_FOUND', message: 'No route' } }),
  });
  const l = await live.API.ocr.extractBatch({ purpose: 'Purchase' });
  assert.equal(l.mock, true, 'unpublished /ocr/batches falls back to mock provider');
  assert.equal(l.lines.length, 3);
});

test('push.registerToken: live posts token; demo skips without network', async () => {
  const calls = [];
  const { API } = loadApi({
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), body: JSON.parse(init.body) });
      return jsonRes(201, { ok: true });
    },
  });
  await API.push.registerToken('fcm-token-123');
  assert.equal(calls[0].url, 'https://api.example.test/api/v1/devices/push-tokens');
  assert.deepEqual(calls[0].body, { token: 'fcm-token-123', platform: 'android' });

  let fetched = false;
  const demo = loadApi({ config: DEMO_CFG, fetchImpl: async () => { fetched = true; return jsonRes(200, {}); } });
  const out = await demo.API.push.registerToken('fcm-token-123');
  assert.equal(out.skipped, true);
  assert.equal(fetched, false);
});

test('app.js: live commit adapter maps every type to a Session A route', () => {
  const routes = [
    '/inventory/movements', '/inventory/reverse', '/inventory/reconciliation',
    '/shop-variants', '/shelf-locations', '/catalogue/proposals',
    '/requests', '/requests/publish', '/requests/follow-up', '/requests/select',
    '/requests/rebid', '/requests/close', '/requests/cancel',
    '/bids', '/bids/edit', '/bids/withdraw',
    '/orders/respond', '/orders/cancel', '/orders/dispatch', '/orders/receipt',
    '/discrepancies', '/discrepancies/respond', '/discrepancies/resolve',
    '/payments', '/payments/acknowledge', '/payments/dispute',
    '/reviews', '/staff/invite', '/supplier/service-area', '/supplier/availability',
    '/commits/demo',
  ];
  for (const r of routes) assert.ok(APP_SRC.includes(`'${r}'`), `live adapter missing route ${r}`);
  assert.ok(APP_SRC.includes('function liveCommit'), 'liveCommit adapter missing');
  assert.ok(APP_SRC.includes("case 'request.followup'"), 'demo followup commit missing');
  for (const stale of ['/inventory/manual-purchase', '/voice/drafts/confirm', '/deliveries/receipts', '/orders/payments']) {
    assert.ok(!APP_SRC.includes(stale), `stale SDD-only path remains: ${stale}`);
  }
});

test('app.js: live reads + provider wiring present', () => {
  for (const needle of [
    'refreshLowStockLive', '/inventory/low-stock?shopId=',
    'refreshNotificationsLive', '/notifications?shopId=', "'/notifications/read'",
    "'/staff/search'", "'/location-consent'",
    'API.ocr.extractBatch', 'API.push.registerToken',
    'ensureShopId', "API.get('/me')",
    'refreshBidCardsLive', '/bid-cards?requestId=',
    'refreshOrdersLive', "API.get('/orders')",
    'refreshRetailerRequestsLive', "API.get('/requests')",
  ]) assert.ok(APP_SRC.includes(needle), `missing wiring: ${needle}`);
});

test('app.js: multi-item builder, bid filter, supplier search, geolocation', () => {
  for (const needle of [
    'reqline-add', 'reqline-remove', 'rlVariant', 'syncReqLinesFromDOM',
    'bid-filter', 'bidFullOnly', 'Full quantity only',
    'supplier-search', 'supplierQuery', 'nearbySuppliers',
    'onb-geolocate', 'Use my current location',
  ]) assert.ok(APP_SRC.includes(needle) || DATA_SRC.includes(needle), `missing UI wiring: ${needle}`);
  assert.ok(APP_SRC.includes("commit('request.followup'"), 'follow-up action must use followup commit');
  assert.ok(APP_SRC.includes("commit('request.publish', { items,"), 'publish must send items[]');
});

test('app.js: variant hydration hooked on every picker surface; liveCommit bridges seed slugs to server UUIDs', () => {
  for (const fn of ['renderHome', 'renderSell', 'renderStaff', 'renderInventory', 'renderProcure']) {
    assert.match(APP_SRC, new RegExp(`function ${fn}\\([^)]*\\) \\{[\\s\\S]{0,200}refreshVariantsLive\\(`), `${fn} must hydrate the live catalogue`);
  }
  assert.ok(APP_SRC.includes('resolveLiveVariantId'), 'liveCommit must bridge seed slug ids to server UUIDs before posting');
  assert.ok(APP_SRC.includes('refreshVariantsLive(true)'), 'bridge must force-refresh the catalogue');
});

test('app.js: live movements mirror into Recent and hydrate from server; notifications surface while app is open', () => {
  for (const needle of [
    'mirrorLiveMovement', 'refreshMovementsLive', '/inventory/latest?shopId=',
    'notif-toast', 'visibilityState', 'kassist:push-received',
  ]) assert.ok(APP_SRC.includes(needle), `missing wiring: ${needle}`);
  const NATIVE_SRC = read('apps/mobile/public/native-bridge.js');
  assert.ok(NATIVE_SRC.includes('pushNotificationReceived'), 'native bridge must forward foreground pushes to the app');
  assert.ok(NATIVE_SRC.includes('kassist:push-received'), 'native bridge must dispatch the push-received event');
});
