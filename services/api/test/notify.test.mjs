import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createNotifyStore, recordNotification, listNotifications, markNotificationsRead,
  drainOutbox, projectOutboxEvent, dispatchOutbox,
} from '../src/notify.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const T0 = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T10:00:05.000Z';
const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };
const SUP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'], verification: 'Verified' };

test('inbox: record/list/unread/mark-read scoped per shop', async () => {
  const store = createNotifyStore();
  const repos = createMemoryRepositories({ notifyStore: store });
  await recordNotification(repos, { shopId: 'shop-1', title: 'A', body: 'one' }, T0);
  await recordNotification(repos, { shopId: 'shop-1', title: 'B', body: 'two' }, T1);
  await recordNotification(repos, { shopId: 'shop-2', title: 'C', body: 'three' }, T1);
  assert.equal((await listNotifications(repos, 'shop-1')).length, 2);
  assert.equal((await listNotifications(repos, 'shop-1'))[0].title, 'B'); // newest first
  assert.equal(await markNotificationsRead(repos, { shopId: 'shop-1' }), 2);
  assert.equal((await listNotifications(repos, 'shop-1', { unreadOnly: true })).length, 0);
  assert.equal((await listNotifications(repos, 'shop-2', { unreadOnly: true })).length, 1);
});

test('dispatcher: success marks Sent; failure backs off then dead-letters at maxAttempts', async () => {
  const outbox = [
    { eventType: 'x.ok', entityId: '1', payload: {} },
    { eventType: 'x.bad', entityId: '2', payload: {} },
  ];
  const publish = async (e) => { if (e.eventType === 'x.bad') throw new Error('down'); };
  let s = await drainOutbox(outbox, { publish, now: T0 });
  assert.deepEqual([s.sent, s.retried, s.dead], [1, 1, 0]);
  assert.equal(outbox[0].dispatchStatus, 'Sent');
  assert.equal(outbox[1].attempts, 1);
  assert.ok(Date.parse(outbox[1].nextAttemptAt) > Date.parse(T0));
  // not yet due -> skipped
  s = await drainOutbox(outbox, { publish, now: T0 });
  assert.equal(s.skipped, 1);
  // due again, second failure -> retried; third -> Dead
  s = await drainOutbox(outbox, { publish, now: outbox[1].nextAttemptAt });
  assert.deepEqual([s.retried, s.dead], [1, 0]);
  s = await drainOutbox(outbox, { publish, now: outbox[1].nextAttemptAt });
  assert.deepEqual([s.retried, s.dead], [0, 1]);
  assert.equal(outbox[1].dispatchStatus, 'Dead');
  // dead entries never reprocessed
  s = await drainOutbox(outbox, { publish, now: '2027-01-01T00:00:00.000Z' });
  assert.deepEqual([s.sent, s.retried, s.dead, s.skipped], [0, 0, 0, 0]);
});

test('projection maps domain events to the counterparty inbox (inbox is truth, push is hint)', async () => {
  const notify = createNotifyStore();
  const supplierStore = { requests: new Map([['req-1', { id: 'req-1', retailerShopId: 'shop-1' }]]) };
  const repos = createMemoryRepositories({ notifyStore: notify, supplierStore });
  const review = await projectOutboxEvent(repos, {
    eventType: 'review.published', entityId: 'rev-1',
    payload: { fromShopId: 'shop-1', toShopId: 'sup-shop-1', ratings: { Overall: 5 }, comment: 'Great' },
  }, T0);
  assert.equal(review.shopId, 'sup-shop-1');
  assert.match(review.body, /★5/);
  const bid = await projectOutboxEvent(repos, {
    eventType: 'bid.submitted', entityId: 'bid-1',
    payload: { requestId: 'req-1', supplierShopId: 'sup-shop-1' },
  }, T0);
  assert.equal(bid.shopId, 'shop-1');
  const order = await projectOutboxEvent(repos, {
    eventType: 'order.created', entityId: 'ord-1',
    payload: { id: 'ord-1', supplierShopId: 'sup-shop-1', acceptByAt: '2099-01-01' },
  }, T0);
  assert.equal(order.shopId, 'sup-shop-1');
  assert.equal(await projectOutboxEvent(repos, { eventType: 'unknown.thing', entityId: 'x', payload: {} }, T0), null);
  assert.equal((await listNotifications(repos, 'sup-shop-1')).length, 2);
});

test('HTTP: review publish -> dispatch -> supplier inbox -> mark read; low-stock notifies too', async () => {
  const { handle, stores } = createApp();
  stores.supplier.orders.set('ord-1', {
    id: 'ord-1', retailerShopId: 'shop-1', supplierShopId: 'sup-shop-1', status: 'Fulfilled',
    items: [{ variantId: 'v1', committedQty: 1, unitPaise: 100, dispatchedQty: 1, receivedQty: 1, cancelledQty: 0 }],
    dispatches: [{ at: T0 }], receipts: [{ id: 'rcpt-1' }], adjustments: [], history: [],
  });
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const review = await post('/reviews', RET, 'n-rev', { orderId: 'ord-1', ratings: { Overall: 4 }, comment: 'On time' });
  assert.equal(review.status, 201);
  assert.equal(stores.notify.notifications.length, 0); // nothing projected until dispatch
  const dispatched = await post('/notifications/dispatch', SUP, 'n-disp-1', {});
  assert.equal(dispatched.status, 200);
  assert.equal(dispatched.body.sent, 1);
  const inbox = await handle({ method: 'GET', path: '/notifications?shopId=sup-shop-1', principal: SUP });
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.notifications.length, 1);
  assert.match(inbox.body.notifications[0].body, /On time/);
  const other = await handle({ method: 'GET', path: '/notifications?shopId=sup-shop-1', principal: { userId: 'x', role: 'Supplier', shopIds: ['sup-shop-9'] } });
  assert.equal(other.status, 403);
  const read = await post('/notifications/read', SUP, 'n-read-1', { shopId: 'sup-shop-1' });
  assert.equal(read.body.updated, 1);
  const unread = await handle({ method: 'GET', path: '/notifications?shopId=sup-shop-1&unreadOnly=1', principal: SUP });
  assert.equal(unread.body.notifications.length, 0);
  // low-stock evaluation writes inbox rows directly
  stores.catalogue.shopVariants.set('shop-1|v1', { pricePaise: 100, threshold: 5, provisional: false });
  await post('/inventory/movements', RET, 'n-ls-1', { shopId: 'shop-1', variantId: 'v1', delta: 2, type: 'Opening' });
  await handle({ method: 'GET', path: '/inventory/low-stock?shopId=shop-1', principal: RET });
  const retailInbox = await handle({ method: 'GET', path: '/notifications?shopId=shop-1', principal: RET });
  assert.equal(retailInbox.body.notifications[0].eventType, 'lowstock.entered');
});

test('HTTP: POST /devices/push-tokens stores the registration; missing token is 400', async () => {
  const { handle } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const ok = await post('/devices/push-tokens', RET, 'pt-1', { token: 'fcm-token-123', platform: 'android' });
  assert.equal(ok.status, 201);
  assert.equal(ok.body.registered, true);
  assert.equal(ok.body.shopId, 'shop-1');
  const bad = await post('/devices/push-tokens', RET, 'pt-2', { platform: 'android' });
  assert.equal(bad.status, 400);
  const noAuth = await handle({ method: 'POST', path: '/devices/push-tokens', principal: null, headers: { 'idempotency-key': 'pt-3' }, body: { token: 'x' } });
  assert.equal(noAuth.status, 401);
});
