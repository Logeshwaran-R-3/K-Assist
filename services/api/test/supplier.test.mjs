import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createSupplierStore, haversineKm, isPointEligible, upsertServiceArea, listServiceAreas,
  removeServiceArea, declareAvailability, getAvailability, eligibleSupplierShops,
  visibleRequestsForSupplier, submitBid, editBid, withdrawBid, currentBidFor,
  listBidsForRequest, markDispatch,
} from '../src/supplier.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const NOW = '2026-12-18T10:00:00.000Z';
const LATER = '2026-12-18T11:00:00.000Z';
const supplier = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'], verification: 'Verified' };
const MADURAI = { lat: 9.9252, lng: 78.1198 };
const NEARBY = { lat: 9.935, lng: 78.125 }; // ~1.2 km from Madurai point
const FAR = { lat: 13.0827, lng: 80.2707 }; // Chennai
const mkRepos = () => { const backing = createSupplierStore(); return { repos: createMemoryRepositories({ supplierStore: backing }), backing }; };
const rejectsWith = (promise, status, code) => assert.rejects(promise, (e) => e.status === status && (!code || e.code === code));

function seedRequest(backing, over = {}) {
  const req = {
    id: 'req-1', retailerShopId: 'shop-1', status: 'Open',
    items: [{ variantId: 'var-rice', qty: 100 }, { variantId: 'var-oil', qty: 50 }],
    deliveryPoint: MADURAI, closesAt: '2026-12-19T10:00:00.000Z', ...over,
  };
  backing.requests.set(req.id, req);
  return req;
}

async function supplierWithArea(repos) {
  await upsertServiceArea(repos, { actor: supplier, area: { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10, label: 'Madurai' } }, NOW);
}

test('haversine: 1 degree of latitude ~= 111.19 km', () => {
  const d = haversineKm({ lat: 9, lng: 78 }, { lat: 10, lng: 78 });
  assert.ok(Math.abs(d - 111.19) < 0.5, `got ${d}`);
});

test('T-090 service area upsert/list/remove, supplier-scoped', async () => {
  const { repos: store } = mkRepos();
  const area = await upsertServiceArea(store, { actor: supplier, area: { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 } }, NOW);
  assert.equal((await listServiceAreas(store, 'sup-shop-1')).length, 1);
  const updated = await upsertServiceArea(store, { actor: supplier, area: { id: area.id, lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 25 } }, LATER);
  assert.equal(updated.radiusKm, 25);
  assert.equal((await listServiceAreas(store, 'sup-shop-1')).length, 1);
  await removeServiceArea(store, { actor: supplier, areaId: area.id });
  assert.equal((await listServiceAreas(store, 'sup-shop-1')).length, 0);
  // Retailer actor cannot manage supplier areas; other supplier cannot either.
  const retailer = { userId: 'r1', role: 'Retailer', shopIds: ['shop-1'] };
  await rejectsWith(upsertServiceArea(store, { actor: retailer, area: { lat: 1, lng: 1, radiusKm: 5 } }, NOW), 403);
  const other = { userId: 'sup-2', role: 'Supplier', shopIds: ['sup-shop-2'] };
  await rejectsWith(upsertServiceArea(store, { actor: other, area: { shopId: 'sup-shop-1', lat: 1, lng: 1, radiusKm: 5 } }, NOW), 403);
});

test('T-090 eligibility: inside radius eligible, outside/no-area not; unverified excluded', async () => {
  const { repos: store } = mkRepos();
  await supplierWithArea(store);
  const areas = await listServiceAreas(store, 'sup-shop-1');
  assert.equal(isPointEligible(areas, NEARBY), true);
  assert.equal(isPointEligible(areas, FAR), false);
  assert.equal(isPointEligible([], NEARBY), false);
  assert.deepEqual(await eligibleSupplierShops(store, NEARBY), ['sup-shop-1']);
  assert.deepEqual(await eligibleSupplierShops(store, NEARBY, new Set()), []); // verified set excludes it
  assert.deepEqual(await eligibleSupplierShops(store, FAR), []);
});

test('T-090 availability declarations upsert with updatedAt (staleness visible)', async () => {
  const { repos: store } = mkRepos();
  const d1 = await declareAvailability(store, { actor: supplier, variantId: 'var-rice', typicalQty: 200 }, NOW);
  assert.equal(d1.updatedAt, NOW);
  const d2 = await declareAvailability(store, { actor: supplier, variantId: 'var-rice', typicalQty: 150, note: 'Harvest pending' }, LATER);
  assert.equal(d2.typicalQty, 150);
  assert.equal((await getAvailability(store, 'sup-shop-1', 'var-rice')).updatedAt, LATER);
  assert.equal(await getAvailability(store, 'sup-shop-1', 'var-oil'), null);
});

test('T-090 visible requests: only Open, unexpired, in-area requests', async () => {
  const { repos: store, backing } = mkRepos();
  await supplierWithArea(store);
  seedRequest(backing, { id: 'req-open' });
  seedRequest(backing, { id: 'req-draft', status: 'Draft' });
  seedRequest(backing, { id: 'req-expired', closesAt: '2026-12-18T09:00:00.000Z' });
  seedRequest(backing, { id: 'req-far', deliveryPoint: FAR });
  const visible = (await visibleRequestsForSupplier(store, { actor: supplier, now: NOW })).map((r) => r.id);
  assert.deepEqual(visible, ['req-open']);
});

test('T-101 submit v1; second submit conflicts; edit supersedes to v2; withdraw closes it', async () => {
  const { repos: store, backing } = mkRepos();
  await supplierWithArea(store);
  seedRequest(backing);
  const items = [{ variantId: 'var-rice', availQty: 80, unitPaise: 4200 }];
  const v1 = await submitBid(store, { actor: supplier, requestId: 'req-1', items, deliveryEstimateAt: '2026-12-21T09:00:00.000Z' }, NOW);
  assert.equal(v1.version, 1);
  assert.equal(v1.status, 'Current');
  await rejectsWith(submitBid(store, { actor: supplier, requestId: 'req-1', items }, NOW), 409, 'CONFLICT');
  const v2 = await editBid(store, { actor: supplier, requestId: 'req-1', items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 4100 }] }, LATER);
  assert.equal(v2.version, 2);
  assert.equal(backing.bids.get(v1.id).status, 'Superseded');
  assert.equal((await currentBidFor(store, 'req-1', 'sup-shop-1')).id, v2.id);
  await withdrawBid(store, { actor: supplier, bidId: v2.id }, LATER);
  assert.equal(await currentBidFor(store, 'req-1', 'sup-shop-1'), null);
  assert.equal((await listBidsForRequest(store, 'req-1')).length, 2); // history retained
  await rejectsWith(withdrawBid(store, { actor: supplier, bidId: v2.id }, LATER), 409);
});

test('T-101 guards: deadline, eligibility, verification, item validation', async () => {
  const { repos: store, backing } = mkRepos();
  await supplierWithArea(store);
  seedRequest(backing);
  const items = [{ variantId: 'var-rice', availQty: 10, unitPaise: 100 }];
  // after deadline
  await rejectsWith(submitBid(store, { actor: supplier, requestId: 'req-1', items }, '2026-12-20T00:00:00.000Z'), 409);
  // closed request
  seedRequest(backing, { id: 'req-closed', status: 'Closed' });
  await rejectsWith(submitBid(store, { actor: supplier, requestId: 'req-closed', items }, NOW), 409);
  // out-of-area supplier (no areas set for sup-shop-2)
  const outsider = { userId: 'sup-2', role: 'Supplier', shopIds: ['sup-shop-2'], verification: 'Verified' };
  await rejectsWith(submitBid(store, { actor: outsider, requestId: 'req-1', items }, NOW), 403);
  // unverified supplier flagged Requires Review
  const flagged = { ...supplier, verification: 'Requires Review' };
  await rejectsWith(submitBid(store, { actor: flagged, requestId: 'req-1', items }, NOW), 403, 'NOT_VERIFIED');
  // item not requested / bad price rejected; avail over requested is
  // allowed but flagged (FR-BID-003 alternate; capped at selection).
  await rejectsWith(submitBid(store, { actor: supplier, requestId: 'req-1', items: [{ variantId: 'var-nope', availQty: 1, unitPaise: 1 }] }, NOW), 400);
  const over = await submitBid(store, { actor: supplier, requestId: 'req-1', items: [{ variantId: 'var-rice', availQty: 101, unitPaise: 1 }] }, NOW);
  assert.equal(over.items[0].overRequested, true);
  await withdrawBid(store, { actor: supplier, bidId: over.id }, NOW);
  await rejectsWith(submitBid(store, { actor: supplier, requestId: 'req-1', items: [{ variantId: 'var-rice', availQty: 1, unitPaise: 0 }] }, NOW), 400);
});
test('HTTP: supplier area + availability + visible requests + bid flow', async () => {
  const { handle, stores } = createApp();
  seedRequest(stores.supplier, { closesAt: '2099-01-01T00:00:00.000Z' }); // far-future: HTTP uses wall clock
  const area = await handle({ method: 'POST', path: '/supplier/service-area', principal: supplier, headers: { 'idempotency-key': 'a1' }, body: { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 } });
  assert.equal(area.status, 201);
  const avail = await handle({ method: 'POST', path: '/supplier/availability', principal: supplier, headers: { 'idempotency-key': 'a2' }, body: { variantId: 'var-rice', typicalQty: 200 } });
  assert.equal(avail.status, 201);
  assert.equal(avail.body.typicalQty, 200);
  const list = await handle({ method: 'GET', path: '/supplier/requests', principal: supplier });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.requests.map((r) => r.id), ['req-1']);
  // flagged supplier cannot browse biddable requests
  const flaggedList = await handle({ method: 'GET', path: '/supplier/requests', principal: { ...supplier, verification: 'Requires Review' } });
  assert.equal(flaggedList.status, 403);
  assert.equal(flaggedList.body.error.code, 'NOT_VERIFIED');
  const items = [{ variantId: 'var-rice', availQty: 50, unitPaise: 4000 }];
  const bid = await handle({ method: 'POST', path: '/bids', principal: supplier, headers: { 'idempotency-key': 'b1' }, body: { requestId: 'req-1', items } });
  assert.equal(bid.status, 201);
  assert.equal(bid.body.version, 1);
  const replay = await handle({ method: 'POST', path: '/bids', principal: supplier, headers: { 'idempotency-key': 'b1' }, body: { requestId: 'req-1', items } });
  assert.equal(replay.status, 200);
  assert.equal(replay.replayed, true);
  assert.equal(stores.audit.filter((a) => a.action === 'bid.submitted').length, 1);
  const dup = await handle({ method: 'POST', path: '/bids', principal: supplier, headers: { 'idempotency-key': 'b2' }, body: { requestId: 'req-1', items } });
  assert.equal(dup.status, 409); // current bid exists -> edit instead
  const edited = await handle({ method: 'POST', path: '/bids/edit', principal: supplier, headers: { 'idempotency-key': 'b3' }, body: { requestId: 'req-1', items: [{ variantId: 'var-rice', availQty: 60, unitPaise: 3900 }] } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.version, 2);
  const withdrawn = await handle({ method: 'POST', path: '/bids/withdraw', principal: supplier, headers: { 'idempotency-key': 'b4' }, body: { bidId: edited.body.id } });
  assert.equal(withdrawn.status, 200);
  assert.equal(withdrawn.body.status, 'Withdrawn');
});

test('HTTP: dispatch mutation records loads and replays once', async () => {
  const { handle, stores } = createApp();
  stores.supplier.orders.set('ord-9', {
    id: 'ord-9', supplierShopId: 'sup-shop-1', retailerShopId: 'shop-1', status: 'Accepted',
    items: [{ variantId: 'var-rice', committedQty: 10, dispatchedQty: 0 }], dispatches: [], delayNotes: [],
  });
  const body = { orderId: 'ord-9', loads: [{ variantId: 'var-rice', qty: 4 }], delayNote: 'Vehicle delayed' };
  const r = await handle({ method: 'POST', path: '/orders/dispatch', principal: supplier, headers: { 'idempotency-key': 'd1' }, body });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'PartiallyDispatched');
  const replay = await handle({ method: 'POST', path: '/orders/dispatch', principal: supplier, headers: { 'idempotency-key': 'd1' }, body });
  assert.equal(replay.replayed, true);
  // replay did not double-apply the load
  assert.equal(stores.supplier.orders.get('ord-9').items[0].dispatchedQty, 4);
  assert.equal(stores.outbox.filter((o) => o.eventType === 'order.dispatched').length, 1);
  const noKey = await handle({ method: 'POST', path: '/orders/dispatch', principal: supplier, body });
  assert.equal(noKey.status, 400);
  const retailer = { userId: 'r1', role: 'Retailer', shopIds: ['shop-1'] };
  assert.equal((await handle({ method: 'POST', path: '/orders/dispatch', principal: retailer, headers: { 'idempotency-key': 'd2' }, body })).status, 403);
});

test('T-120 dispatch records loads, tracks cumulative qtys, zero stock effect', async () => {
  const { repos: store, backing } = mkRepos();
  const order = {
    id: 'ord-1', supplierShopId: 'sup-shop-1', retailerShopId: 'shop-1', status: 'Accepted',
    items: [
      { variantId: 'var-rice', committedQty: 100, dispatchedQty: 0 },
      { variantId: 'var-oil', committedQty: 50, dispatchedQty: 0 },
    ],
    dispatches: [], delayNotes: [], stockSnapshot: { 'var-rice': 999 },
  };
  backing.orders.set(order.id, order);
  const r1 = await markDispatch(store, { actor: supplier, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 60 }] }, NOW);
  assert.equal(r1.status, 'PartiallyDispatched');
  assert.equal(order.items[0].dispatchedQty, 60);
  assert.equal(order.items[0].committedQty, 100); // terms unchanged
  assert.deepEqual(order.stockSnapshot, { 'var-rice': 999 }); // dispatch never moves stock (T-121 receipt does)
  const r2 = await markDispatch(store, { actor: supplier, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 40 }, { variantId: 'var-oil', qty: 50 }], delayNote: 'Loading delay at godown' }, LATER);
  assert.equal(r2.status, 'Dispatched');
  assert.equal(order.delayNotes.length, 1);
  assert.equal(order.dispatches.length, 2);
});

test('T-120 guards: over-dispatch conflict, wrong supplier 403, unaccepted order 409, atomic validation', async () => {
  const { repos: store, backing } = mkRepos();
  const order = {
    id: 'ord-1', supplierShopId: 'sup-shop-1', retailerShopId: 'shop-1', status: 'Accepted',
    items: [{ variantId: 'var-rice', committedQty: 10, dispatchedQty: 0 }], dispatches: [], delayNotes: [],
  };
  backing.orders.set(order.id, order);
  await rejectsWith(markDispatch(store, { actor: supplier, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 11 }] }, NOW), 409);
  // failed validation applies nothing
  assert.equal(order.items[0].dispatchedQty, 0);
  const other = { userId: 'sup-2', role: 'Supplier', shopIds: ['sup-shop-2'] };
  await rejectsWith(markDispatch(store, { actor: other, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 1 }] }, NOW), 403);
  const retailer = { userId: 'r1', role: 'Retailer', shopIds: ['shop-1'] };
  await rejectsWith(markDispatch(store, { actor: retailer, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 1 }] }, NOW), 403);
  order.status = 'Pending Supplier Acceptance';
  await rejectsWith(markDispatch(store, { actor: supplier, orderId: 'ord-1', loads: [{ variantId: 'var-rice', qty: 1 }] }, NOW), 409);
});

