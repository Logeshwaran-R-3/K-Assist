// T-AWS-06: Lambda adapter tests (API GW event -> core handle()).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handler, resolvePrincipal } from '../src/lambda.mjs';

const claims = (extra = {}) => ({
  requestContext: { authorizer: { claims: { sub: 'user-1', 'custom:account_type': 'Retailer', 'custom:primary_shop_id': 'shop-1', ...extra } } },
});

test('resolvePrincipal maps Cognito claims (Business pool only)', () => {
  assert.deepEqual(resolvePrincipal(claims()), { userId: 'user-1', role: 'Retailer', shopIds: ['shop-1'] });
  assert.equal(resolvePrincipal({ requestContext: {} }), null);
  assert.equal(resolvePrincipal(claims({ sub: undefined })), null);
});

test('GET /health is public through the adapter', async () => {
  const res = await handler({ httpMethod: 'GET', path: '/health', headers: {} });
  assert.equal(res.statusCode, 200);
  assert.equal(JSON.parse(res.body).ok, true);
});

test('GET /me requires the Cognito authorizer principal', async () => {
  const anon = await handler({ httpMethod: 'GET', path: '/me', headers: {} });
  assert.equal(anon.statusCode, 401);
  const me = await handler({ httpMethod: 'GET', path: '/me', headers: {}, ...claims() });
  assert.equal(me.statusCode, 200);
  const body = JSON.parse(me.body);
  assert.equal(body.userId, 'user-1');
  assert.deepEqual(body.shopIds, ['shop-1']);
});

test('POST /shops/verification: shop-scoped idempotent mutation via adapter', async () => {
  const evt = {
    httpMethod: 'POST', path: '/shops/verification',
    headers: { 'Idempotency-Key': 'lambda-v1' },
    body: JSON.stringify({ shopName: 'Meenakshi Stores', category: 'Grocery', address: 'Madurai', gstin: '33ABCDE1234F1Z5', shopId: 'shop-1' }),
    ...claims(),
  };
  const first = await handler(evt);
  assert.equal(first.statusCode, 201);
  assert.equal(JSON.parse(first.body).status, 'Verified');
  const retry = await handler(evt);
  assert.equal(retry.statusCode, 200);
  const cross = await handler({ ...evt, headers: { 'idempotency-key': 'lambda-v2' }, body: JSON.stringify({ shopName: 'X', address: 'Y', shopId: 'shop-2' }) });
  assert.equal(cross.statusCode, 403);
});

test('staff JWT gains shop scope from active memberships (T-020 slice)', async () => {
  const ownerEvt = (body) => ({
    httpMethod: 'POST', path: '/staff/invite', headers: { 'idempotency-key': body.idempotencyKey },
    body: JSON.stringify(body), ...claims(),
  });
  const invite = await handler(ownerEvt({ idempotencyKey: 'staff-inv-1', shopId: 'shop-1', mobile: '9000000099', perms: ['locationSearch'] }));
  assert.equal(invite.statusCode, 201);
  const membershipId = JSON.parse(invite.body).id;
  const staffClaims = {
    requestContext: { authorizer: { claims: { sub: 'staff-9', 'custom:account_type': 'Staff' } } },
  };
  const before = await handler({ httpMethod: 'GET', path: '/me', headers: {}, ...staffClaims });
  assert.deepEqual(JSON.parse(before.body).shopIds, []);
  const accept = await handler({
    httpMethod: 'POST', path: '/staff/accept', headers: { 'idempotency-key': 'staff-acc-1' },
    body: JSON.stringify({ membershipId }), ...staffClaims,
  });
  assert.equal(accept.statusCode, 200);
  const after = await handler({ httpMethod: 'GET', path: '/me', headers: {}, ...staffClaims });
  assert.deepEqual(JSON.parse(after.body).shopIds, ['shop-1']);
});

test('queryStringParameters are forwarded to the core parser (Batch 3 live regression)', async () => {
  const res = await handler({
    httpMethod: 'GET', path: '/bid-cards', headers: {}, ...claims(),
    queryStringParameters: { requestId: 'req-does-not-exist' },
  });
  // The requestId reached the core (named in the error) instead of being
  // dropped to null by the adapter.
  assert.equal(res.statusCode, 404);
  assert.match(JSON.parse(res.body).error.message, /req-does-not-exist/);
});

test('every response carries CORS headers for the WebView origin (Batch 3 live fix)', async () => {
  // Android WebView (https://localhost) blocks responses without ACAO;
  // preflight is handled by API Gateway, actual responses by these headers.
  const ok = await handler({ httpMethod: 'GET', path: '/health', headers: {} });
  const unauth = await handler({ httpMethod: 'GET', path: '/me', headers: {} });
  const bad = await handler({ httpMethod: 'POST', path: '/shops/verification', headers: {}, body: '{nope', ...claims() });
  for (const res of [ok, unauth, bad]) {
    assert.equal(res.headers['access-control-allow-origin'], '*');
    assert.match(res.headers['access-control-allow-headers'], /idempotency-key/);
    assert.match(res.headers['access-control-allow-headers'], /authorization/);
    assert.equal(res.headers['cache-control'], 'no-store');
  }
});

test('malformed JSON body -> 400 VALIDATION, never reaches the core', async () => {
  const res = await handler({ httpMethod: 'POST', path: '/shops/verification', headers: {}, body: '{nope', ...claims() });
  assert.equal(res.statusCode, 400);
  assert.equal(JSON.parse(res.body).error.code, 'VALIDATION');
});
