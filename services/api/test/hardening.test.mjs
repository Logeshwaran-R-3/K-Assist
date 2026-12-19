import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import { handler } from '../src/lambda.mjs';
import { createRateLimiter } from '../src/ratelimit.mjs';

const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };

test('rate limiter: fixed window allows up to limit then denies with retryAfterMs; resets after window', () => {
  const limiter = createRateLimiter({ limit: 3, windowMs: 1000 });
  const t0 = 1_000_000;
  assert.equal(limiter.check('u1', t0).allowed, true);
  assert.equal(limiter.check('u1', t0).remaining, 1);
  assert.equal(limiter.check('u1', t0).allowed, true);
  const denied = limiter.check('u1', t0 + 100);
  assert.equal(denied.allowed, false);
  assert.equal(denied.retryAfterMs, 900);
  assert.equal(limiter.check('u2', t0 + 100).allowed, true); // per-actor buckets
  assert.equal(limiter.check('u1', t0 + 1000).allowed, true); // window reset
});

test('HTTP: exceeding the per-actor limit yields 429 RATE_LIMITED; /health exempt', async () => {
  const { handle } = createApp(undefined, undefined, { rateLimit: { limit: 3, windowMs: 60000 } });
  for (let i = 0; i < 3; i++) {
    assert.equal((await handle({ method: 'GET', path: '/me', principal: RET })).status, 200);
  }
  const blocked = await handle({ method: 'GET', path: '/me', principal: RET });
  assert.equal(blocked.status, 429);
  assert.equal(blocked.body.error.code, 'RATE_LIMITED');
  assert.ok(blocked.body.error.retryAfterMs > 0);
  assert.equal((await handle({ method: 'GET', path: '/health' })).status, 200);
  assert.equal((await handle({ method: 'GET', path: '/me', principal: { userId: 'other', role: 'Retailer', shopIds: [] } })).status, 200);
});

test('Lambda adapter emits security headers on success and validation errors', async () => {
  const ok = await handler({ httpMethod: 'GET', path: '/health', headers: {} });
  assert.equal(ok.headers['x-content-type-options'], 'nosniff');
  assert.equal(ok.headers['cache-control'], 'no-store');
  const bad = await handler({ httpMethod: 'POST', path: '/shops/verification', headers: {}, body: '{bad' });
  assert.equal(bad.headers['cache-control'], 'no-store');
});

test('authz matrix spot checks (T-162): role and scope denials across new surfaces', async () => {
  const { handle } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  // anonymous mutations are unauthenticated
  assert.equal((await post('/inventory/movements', null, 'm-1', { shopId: 'shop-1', variantId: 'v1', delta: 1 })).status, 401);
  // retailer cannot submit supplier bids
  assert.equal((await post('/bids', RET, 'm-2', { requestId: 'r', items: [] })).status, 403);
  // supplier cannot write another shop's inventory (scope)
  const sup = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'] };
  assert.equal((await post('/inventory/movements', sup, 'm-3', { shopId: 'shop-1', variantId: 'v1', delta: 1, type: 'Purchase' })).status, 403);
  // staff cannot resolve-read notifications for a shop they do not belong to
  const staff = { userId: 'staff-9', role: 'Staff', shopIds: [] };
  assert.equal((await handle({ method: 'GET', path: '/notifications?shopId=shop-1', principal: staff })).status, 403);
  // suspended principal blocked at the mutation gate
  const suspended = { ...RET, status: 'Suspended' };
  const r = await post('/inventory/movements', suspended, 'm-4', { shopId: 'shop-1', variantId: 'v1', delta: 1, type: 'Purchase' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'SUSPENDED');
});
