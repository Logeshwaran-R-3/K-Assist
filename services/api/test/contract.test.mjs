import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createApp, evaluateShopVerification, TEST_GSTIN_REGISTRY } from '../src/index.mjs';

const owner = { userId: 'u1', role: 'Retailer', shopIds: ['shop-1'] };

test('GET /health is public and enveloped', async () => {
  const { handle } = createApp();
  const r = await handle({ method: 'GET', path: '/health' });
  assert.equal(r.status, 200); assert.equal(r.body.ok, true); assert.ok(r.requestId);
});

test('GET /me without principal -> 401 structured error', async () => {
  const { handle } = createApp();
  const r = await handle({ method: 'GET', path: '/me' });
  assert.equal(r.status, 401); assert.equal(r.body.error.code, 'UNAUTHENTICATED');
});

test('Admin login removed: no /admin route and no Admin shop-scope bypass', async () => {
  const { handle } = createApp();
  assert.equal((await handle({ method: 'GET', path: '/admin/queues', principal: owner })).status, 404);
  const adminLike = { userId: 'a1', role: 'Admin', shopIds: [] };
  const scoped = await handle({ method: 'POST', path: '/commits/demo', principal: adminLike, headers: { 'idempotency-key': 'k-admin' }, body: { shopId: 'shop-1' } });
  assert.equal(scoped.status, 403);
  const verif = await handle({ method: 'POST', path: '/shops/verification', principal: adminLike, headers: { 'idempotency-key': 'k-admin-v' }, body: { shopName: 'X', address: 'Y' } });
  assert.equal(verif.status, 403);
});

test('authorization audit: ownership, shop-scope, suspension and verification gates intact', async () => {
  const { handle } = createApp();
  const body = { shopName: 'Meenakshi Stores', category: 'Grocery', address: 'Madurai', gstin: '33ABCDE1234F1Z5' };
  // Cross-shop verification claim -> 403 (supplied shopId must be in scope).
  const cross = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-cross' }, body: { ...body, shopId: 'shop-2' } });
  assert.equal(cross.status, 403);
  // Own-shop verification claim -> passes scope, evaluates.
  const own = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-own' }, body: { ...body, shopId: 'shop-1' } });
  assert.equal(own.status, 201);
  // Staff role cannot submit shop verification.
  const staff = { userId: 's1', role: 'Staff', shopIds: ['shop-1'] };
  assert.equal((await handle({ method: 'POST', path: '/shops/verification', principal: staff, headers: { 'idempotency-key': 'v-staff' }, body })).status, 403);
  // Supplier owner may submit for own shop.
  const supplier = { userId: 'u2', role: 'Supplier', shopIds: ['shop-9'] };
  assert.equal((await handle({ method: 'POST', path: '/shops/verification', principal: supplier, headers: { 'idempotency-key': 'v-sup' }, body: { ...body, shopId: 'shop-9' } })).status, 201);
  // Suspended principal: both mutations blocked with SUSPENDED.
  const suspended = { ...owner, status: 'Suspended', verification: 'Verified' };
  const sc = await handle({ method: 'POST', path: '/commits/demo', principal: suspended, headers: { 'idempotency-key': 'k-susp' }, body: { shopId: 'shop-1' } });
  assert.equal(sc.status, 403); assert.equal(sc.body.error.code, 'SUSPENDED');
  const sv = await handle({ method: 'POST', path: '/shops/verification', principal: suspended, headers: { 'idempotency-key': 'v-susp' }, body });
  assert.equal(sv.body.error.code, 'SUSPENDED');
  // Flagged (Requires Review) principal: transact blocked NOT_VERIFIED; Verified passes.
  const flagged = { ...owner, verification: 'Requires Review' };
  const fc = await handle({ method: 'POST', path: '/commits/demo', principal: flagged, headers: { 'idempotency-key': 'k-flag' }, body: { shopId: 'shop-1' } });
  assert.equal(fc.status, 403); assert.equal(fc.body.error.code, 'NOT_VERIFIED');
  const verified = { ...owner, verification: 'Verified' };
  assert.equal((await handle({ method: 'POST', path: '/commits/demo', principal: verified, headers: { 'idempotency-key': 'k-ver' }, body: { shopId: 'shop-1' } })).status, 201);
});

test('automatic verification: GSTIN in test registry -> Verified (GSTIN_DB)', async () => {
  const { handle } = createApp();
  const r = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-gstin-ok' }, body: { shopName: 'Meenakshi Stores', category: 'Grocery', address: 'Madurai', gstin: '33abcde1234f1z5' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'Verified');
  assert.equal(r.body.method, 'GSTIN_DB');
  assert.equal(r.body.gstin, '33ABCDE1234F1Z5');
});

test('automatic verification: GSTIN not in registry or bad format -> Flagged', async () => {
  const { handle } = createApp();
  const missing = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-gstin-miss' }, body: { shopName: 'X Stores', category: 'Grocery', address: 'Madurai', gstin: '33ZZZZZ1234Z1Z5' } });
  assert.equal(missing.body.status, 'Requires Review');
  assert.deepEqual(missing.body.reasons, ['gstin_not_in_test_registry']);
  const badFmt = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-gstin-fmt' }, body: { shopName: 'X Stores', category: 'Grocery', address: 'Madurai', gstin: '12345' } });
  assert.deepEqual(badFmt.body.reasons, ['gstin_format_invalid']);
});

test('automatic verification: no GSTIN + photo/name/location -> Verified; missing photo -> Flagged', async () => {
  const { handle } = createApp();
  const ok = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-photo-ok' }, body: { shopName: 'Anbu Provision Store', category: 'Grocery', address: 'Madurai', photoRef: 's3://shop/photo.jpg' } });
  assert.equal(ok.body.status, 'Verified');
  assert.equal(ok.body.method, 'PHOTO_NAME_LOCATION');
  const noPhoto = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-photo-miss' }, body: { shopName: 'Anbu Provision Store', category: 'Grocery', address: 'Madurai' } });
  assert.equal(noPhoto.body.status, 'Requires Review');
  assert.ok(noPhoto.body.reasons.includes('missing_shop_photo'));
  const pharmacy = evaluateShopVerification({ shopName: 'Kumar Agencies', category: 'Pharmacy', address: 'Madurai', gstin: '33ABCDE1234F1Z5' });
  assert.equal(pharmacy.status, 'Requires Review');
  assert.ok(pharmacy.reasons.includes('pharmacy_regulatory_gate'));
});

test('automatic verification: auth + Idempotency-Key required, replay evaluates once', async () => {
  const { handle, stores } = createApp();
  const body = { shopName: 'Meenakshi Stores', category: 'Grocery', address: 'Madurai', gstin: '33ABCDE1234F1Z5' };
  assert.equal((await handle({ method: 'POST', path: '/shops/verification', body })).status, 401);
  assert.equal((await handle({ method: 'POST', path: '/shops/verification', principal: owner, body })).status, 400);
  const first = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-replay' }, body });
  const retry = await handle({ method: 'POST', path: '/shops/verification', principal: owner, headers: { 'idempotency-key': 'v-replay' }, body: { ...body, gstin: '33ZZZZZ1234Z1Z5' } });
  assert.equal(retry.status, 200); assert.equal(retry.replayed, true);
  assert.equal(retry.body.status, first.body.status);
  assert.equal(stores.audit.filter((a) => a.action === 'verification.auto_evaluated').length, 1);
  assert.equal(stores.outbox.filter((o) => o.eventType === 'shop.verification_evaluated').length, 1);
});

test('test GSTIN registry mirrors DB seed and mobile demo seed', () => {
  const sql = readFileSync(new URL('../../../db/migrations/0002_gstin_registry.up.sql', import.meta.url), 'utf8');
  const mobileSeed = readFileSync(new URL('../../../apps/mobile/public/data.js', import.meta.url), 'utf8');
  for (const record of TEST_GSTIN_REGISTRY) {
    assert.ok(sql.includes(record.gstin), `DB seed missing ${record.gstin}`);
    assert.ok(mobileSeed.includes(record.gstin), `mobile seed missing ${record.gstin}`);
  }
});

test('mutation requires Idempotency-Key and shop scope', async () => {
  const { handle } = createApp();
  const noKey = await handle({ method: 'POST', path: '/commits/demo', principal: owner, body: { shopId: 'shop-1' } });
  assert.equal(noKey.status, 400); assert.equal(noKey.body.error.code, 'IDEMPOTENCY_KEY_REQUIRED');
  const wrongShop = await handle({ method: 'POST', path: '/commits/demo', principal: owner, headers: { 'idempotency-key': 'k1' }, body: { shopId: 'shop-2' } });
  assert.equal(wrongShop.status, 403);
});

test('idempotent replay: retry returns original ref, single audit+outbox (C-05)', async () => {
  const { handle, stores } = createApp();
  const first = await handle({ method: 'POST', path: '/commits/demo', principal: owner, headers: { 'idempotency-key': 'k1' }, body: { shopId: 'shop-1' } });
  assert.equal(first.status, 201);
  const retry = await handle({ method: 'POST', path: '/commits/demo', principal: owner, headers: { 'idempotency-key': 'k1' }, body: { shopId: 'shop-1' } });
  assert.equal(retry.status, 200); assert.equal(retry.replayed, true);
  assert.equal(retry.body.ref, first.body.ref);
  assert.equal(stores.commits, 1); assert.equal(stores.audit.length, 1); assert.equal(stores.outbox.length, 1);
  const other = await handle({ method: 'POST', path: '/commits/demo', principal: owner, headers: { 'idempotency-key': 'k2' }, body: { shopId: 'shop-1' } });
  assert.equal(other.status, 201); assert.notEqual(other.body.ref, first.body.ref);
  assert.equal(stores.commits, 2);
});

test('unknown route -> 404 envelope with requestId', async () => {
  const { handle } = createApp();
  const r = await handle({ method: 'GET', path: '/nope', principal: owner });
  assert.equal(r.status, 404); assert.equal(r.body.error.code, 'NOT_FOUND'); assert.ok(r.requestId);
});
