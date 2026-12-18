import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';

const owner = { userId: 'u1', role: 'Retailer', shopIds: ['shop-1'] };
const admin = { userId: 'a1', role: 'Admin', shopIds: [] };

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

test('GET /admin/queues rejects non-admin, allows Admin', async () => {
  const { handle } = createApp();
  assert.equal((await handle({ method: 'GET', path: '/admin/queues', principal: owner })).status, 403);
  const ok = await handle({ method: 'GET', path: '/admin/queues', principal: admin });
  assert.equal(ok.status, 200); assert.ok(ok.body.queues.includes('verifications'));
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
