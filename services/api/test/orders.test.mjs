import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createSupplierStore, upsertServiceArea, createProcurementRequest, publishRequest, closeRequest,
  rebidRequest, cancelRequest, createFollowUpRequest, setSellingPrice, listBidCards,
  submitBid, selectBid, respondToOrder, expireOrders, cancelOrder, outstandingForOrder,
  markDispatch, confirmReceipt, fullReceiptLines, getStockQty,
  reportDiscrepancy, respondDiscrepancy, resolveDiscrepancy, closeDiscrepancy,
  getPreciseLocationForOrder, revokeLocationGrant, expireLocationGrants, setLocationConsent,
} from '../src/supplier.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const T0 = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T11:00:00.000Z';
const T2 = '2026-12-18T12:00:00.000Z';
const T3 = '2026-12-18T13:00:00.000Z';
const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'], verification: 'Verified' };
const SUP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'], verification: 'Verified' };
const SUP2 = { userId: 'sup-2', role: 'Supplier', shopIds: ['sup-shop-2'], verification: 'Verified' };
const MADURAI = { lat: 9.9252, lng: 78.1198 };
const PRECISE = { lat: 9.9301, lng: 78.1255 };

const rejectsWith = (promise, status, code) => assert.rejects(promise, (e) => e.status === status && (!code || e.code === code));

async function storeWithSuppliers() {
  const backing = createSupplierStore();
  const store = createMemoryRepositories({ supplierStore: backing });
  await upsertServiceArea(store, { actor: SUP, area: { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 } }, T0);
  await upsertServiceArea(store, { actor: SUP2, area: { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 } }, T0);
  return { store, backing };
}

async function openRequest(store, over = {}) {
  const req = await createProcurementRequest(store, {
    actor: RET, items: [{ variantId: 'var-rice', qty: 100 }],
    deliveryPoint: MADURAI, preciseLocation: PRECISE,
    closesAt: '2026-12-18T14:00:00.000Z', acceptByAt: '2026-12-19T14:00:00.000Z', ...over,
  }, T0);
  await publishRequest(store, { actor: RET, requestId: req.id }, T0);
  return req;
}

async function acceptedOrder({ avail = 100, unitPaise = 5000 } = {}) {
  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bid = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: avail, unitPaise }] }, T1);
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  const order = await selectBid(store, { actor: RET, requestId: req.id, bidId: bid.id, mode: 'accept-available' }, T2);
  await respondToOrder(store, { actor: SUP, orderId: order.id, action: 'accept' }, T2);
  return { store, backing, req, bid, order };
}

test('T-100+T-102: publish, bid card margin/shortfall math, honest missing-price state', async () => {
  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bid = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 94, unitPaise: 4200 }] }, T1);
  await setSellingPrice(store, { actor: RET, variantId: 'var-rice', unitPaise: 5000 });
  const { cards } = await listBidCards(store, { actor: RET, requestId: req.id });
  assert.equal(cards.length, 1);
  const item = cards[0].items[0];
  assert.equal(item.requestedQty, 100);
  assert.equal(item.availableQty, 94);
  assert.equal(item.shortfallQty, 6);
  assert.equal(item.marginPerPiecePaise, 800); // 5000 - 4200
  assert.equal(item.grossMarginPct, 16); // 800/5000
  assert.equal(item.markupPct, 19.05); // 800/4200
  assert.equal(cards[0].marginLabel, 'Estimated margin (not guaranteed profit)');
  assert.equal(cards[0].ratingsAvailable, false); // no reviews yet -> honest empty state
  // Selection is blocked while the round is Open (FR-ORD-001 pre: round closed).
  await rejectsWith(selectBid(store, { actor: RET, requestId: req.id, bidId: bid.id, mode: 'accept-available' }, T1), 409);
});

test('T-102: missing selling price -> margin nulls, never invented; unavailable variant explicit', async () => {
  const { store, backing } = await storeWithSuppliers();
  const req = await createProcurementRequest(store, {
    actor: RET, items: [{ variantId: 'var-rice', qty: 10 }, { variantId: 'var-oil', qty: 5 }],
    deliveryPoint: MADURAI, closesAt: '2026-12-18T14:00:00.000Z',
  }, T0);
  await publishRequest(store, { actor: RET, requestId: req.id }, T0);
  await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 10, unitPaise: 100 }] }, T1);
  const { cards } = await listBidCards(store, { actor: RET, requestId: req.id });
  assert.equal(cards[0].items[0].marginPerPiecePaise, null);
  assert.equal(cards[0].items[0].sellingPriceConfigured, false);
  assert.equal(cards[0].marginLabel, null);
  assert.deepEqual(cards[0].unavailableVariants, ['var-oil']);
});

test('T-110: shortfall modes, freeze, reject frees re-selection, late accept expires', async () => {
  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bidA = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 94, unitPaise: 4200 }] }, T1);
  const bidB = await submitBid(store, { actor: SUP2, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 4300 }] }, T1);
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  // full mode with shortfall is rejected
  await rejectsWith(selectBid(store, { actor: RET, requestId: req.id, bidId: bidA.id, mode: 'full' }, T2), 400);
  const orderA = await selectBid(store, { actor: RET, requestId: req.id, bidId: bidA.id, mode: 'accept-available' }, T2);
  assert.equal(orderA.items[0].committedQty, 94);
  assert.deepEqual(orderA.unfulfilledItems, [{ variantId: 'var-rice', qty: 6 }]);
  assert.equal(orderA.basisPaise, 94 * 4200);
  assert.equal(orderA.status, 'Pending Supplier Acceptance');
  assert.equal(backing.bids.get(bidA.id).status, 'Selected'); // frozen (FR-BID-005)
  // supplier cannot edit a frozen bid
  await rejectsWith(submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 4100 }] }, T2), 409);
  // reject requires a reason
  await rejectsWith(respondToOrder(store, { actor: SUP, orderId: orderA.id, action: 'reject' }, T2), 400);
  await respondToOrder(store, { actor: SUP, orderId: orderA.id, action: 'reject', reason: 'Vehicle breakdown' }, T2);
  assert.equal(orderA.status, 'Rejected by Supplier');
  assert.equal(backing.bids.get(bidA.id).status, 'Superseded');
  // retailer re-selects the other still-valid bid (no split consent: sibling terminal)
  const orderB = await selectBid(store, { actor: RET, requestId: req.id, bidId: bidB.id, mode: 'full' }, T2);
  assert.equal(orderB.items[0].committedQty, 100);
  // late acceptance: deadline 2026-12-19T14:00, respond after -> expired
  await rejectsWith(respondToOrder(store, { actor: SUP2, orderId: orderB.id, action: 'accept' }, '2026-12-20T00:00:00.000Z'), 409);
  assert.equal(orderB.status, 'Expired (No Response)');
  assert.deepEqual(await expireOrders(store, '2026-12-20T00:00:00.000Z'), []); // already lazily expired
});

test('T-102: follow-up request for remainder; rebid creates round 2 with history retained', async () => {
  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bid = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 94, unitPaise: 4200 }] }, T1);
  const follow = await createFollowUpRequest(store, { actor: RET, requestId: req.id, bidId: bid.id, closesAt: '2026-12-19T14:00:00.000Z' }, T1);
  assert.deepEqual(follow.items, [{ variantId: 'var-rice', qty: 6 }]);
  assert.equal(follow.originRequestId, req.id);
  assert.equal(follow.status, 'Draft');
  // rebid the original (no orders yet)
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  await rebidRequest(store, { actor: RET, requestId: req.id, closesAt: '2026-12-19T14:00:00.000Z' }, T2);
  assert.equal(req.round, 2);
  assert.equal(req.status, 'Open');
  assert.equal(backing.bids.get(bid.id).status, 'Superseded');
  const bid2 = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 4100 }] }, T2);
  assert.equal(bid2.round, 2);
});

test('T-102/BR-10b: split fulfilment across suppliers needs explicit consent', async () => {
  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bidA = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 60, unitPaise: 100 }] }, T1);
  const bidB = await submitBid(store, { actor: SUP2, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 40, unitPaise: 100 }] }, T1);
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  await selectBid(store, { actor: RET, requestId: req.id, bidId: bidA.id, mode: 'accept-available' }, T2);
  await rejectsWith(selectBid(store, { actor: RET, requestId: req.id, bidId: bidB.id, mode: 'accept-available' }, T2), 409);
  const second = await selectBid(store, { actor: RET, requestId: req.id, bidId: bidB.id, mode: 'accept-available', consentToSplit: true }, T2);
  assert.equal(second.supplierShopId, 'sup-shop-2');
});

test('T-151: precise location only to selected supplier after acceptance; revoke + consent + expiry', async () => {
  const { store, backing, order } = await acceptedOrder();
  const loc = await getPreciseLocationForOrder(store, { actor: SUP, orderId: order.id });
  assert.equal(loc.precision, 'precise');
  assert.deepEqual(loc.location, PRECISE);
  // unselected/other supplier is not a party at all -> 403
  await rejectsWith(getPreciseLocationForOrder(store, { actor: SUP2, orderId: order.id }), 403);
  // retailer revokes -> supplier loses access
  await revokeLocationGrant(store, { actor: RET, orderId: order.id }, T3);
  await rejectsWith(getPreciseLocationForOrder(store, { actor: SUP, orderId: order.id }), 403);
});

test('T-151: consent denied degrades grant to area-level location', async () => {
  const { store, backing } = await storeWithSuppliers();
  await setLocationConsent(store, { actor: RET, shopId: 'shop-1', consent: false });
  const req = await openRequest(store);
  const bid = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 10, unitPaise: 100 }] }, T1);
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  const order = await selectBid(store, { actor: RET, requestId: req.id, bidId: bid.id, mode: 'accept-available' }, T2);
  await respondToOrder(store, { actor: SUP, orderId: order.id, action: 'accept' }, T2);
  const loc = await getPreciseLocationForOrder(store, { actor: SUP, orderId: order.id });
  assert.equal(loc.precision, 'area');
  assert.deepEqual(loc.location, MADURAI);
});

test('T-120+T-121: multi-load dispatch/receipt 60+30+10, stock only at receipt, atomic failure', async () => {
  const { store, backing, order } = await acceptedOrder();
  await markDispatch(store, { actor: SUP, orderId: order.id, loads: [{ variantId: 'var-rice', qty: 100 }], personnelRef: 'Ravi' }, T3);
  assert.equal(order.dispatches[0].personnelRef, 'Ravi'); // T-123 proxy record
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 0); // dispatch delta stock = 0
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 60 }] }, T3);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 60);
  assert.equal(outstandingForOrder(order)[0].outstandingQty, 40);
  assert.equal(order.status, 'PartiallyReceived');
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 30 }] }, T3);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 90);
  // over-receipt without extra flag rejected atomically (stock untouched)
  await rejectsWith(confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 11 }] }, T3), 400);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 90);
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: fullReceiptLines(order) }, T3);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 100);
  assert.equal(order.status, 'Fulfilled');
  assert.equal(outstandingForOrder(order)[0].outstandingQty, 0);
});

test('T-121: extra quantity requires flag and is recorded; payable untouched by extra', async () => {
  const { store, backing, order } = await acceptedOrder();
  await markDispatch(store, { actor: SUP, orderId: order.id, loads: [{ variantId: 'var-rice', qty: 10 }] }, T3);
  await rejectsWith(confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 12 }] }, T3), 400);
  const receipt = await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 12, extra: true, note: '2 extra bags' }] }, T3);
  assert.equal(receipt.lines[0].extraQty, 2);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 12); // verified receipt incl. extra
  assert.equal(order.basisPaise, 100 * 5000); // OD-14 default: payable unchanged
});

test('T-111: supplier cancel needs listed reason; remainder-only after receipt with payable adjustment', async () => {
  const { store, backing, order } = await acceptedOrder();
  await rejectsWith(cancelOrder(store, { actor: SUP, orderId: order.id }, T3), 400);
  await rejectsWith(cancelOrder(store, { actor: SUP, orderId: order.id, reason: 'Made up reason' }, T3), 400);
  await markDispatch(store, { actor: SUP, orderId: order.id, loads: [{ variantId: 'var-rice', qty: 100 }] }, T3);
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 90 }] }, T3);
  const cancelled = await cancelOrder(store, { actor: RET, orderId: order.id, reason: 'Festive season ended' }, T3);
  assert.equal(cancelled.items[0].receivedQty, 90); // receipts stand
  assert.equal(cancelled.items[0].cancelledQty, 10);
  assert.equal(cancelled.status, 'Fulfilled'); // outstanding closed via adjustment (FR-DEL-008)
  assert.equal(cancelled.adjustments[0].amountPaise, -10 * 5000);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), 90);
});

test('T-111: supplier full cancel before dispatch; retailer pre-acceptance cancel frees bid', async () => {
  const a = await acceptedOrder();
  const cancelled = await cancelOrder(a.store, { actor: SUP, orderId: a.order.id, reason: 'Out of stock' }, T3);
  assert.equal(cancelled.status, 'Cancelled');
  assert.equal(cancelled.adjustments[0].amountPaise, -500000);
  assert.deepEqual(await expireLocationGrants(a.store, T3), [a.order.id]); // grant expires on close

  const { store, backing } = await storeWithSuppliers();
  const req = await openRequest(store);
  const bid = await submitBid(store, { actor: SUP, requestId: req.id, items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 5000 }] }, T1);
  await closeRequest(store, { actor: RET, requestId: req.id }, T2);
  const order = await selectBid(store, { actor: RET, requestId: req.id, bidId: bid.id, mode: 'full' }, T2);
  await cancelOrder(store, { actor: RET, orderId: order.id }, T2); // no reason needed pre-acceptance
  assert.equal(order.status, 'Cancelled');
  assert.equal(backing.bids.get(bid.id).status, 'Superseded');
});

test('T-122: discrepancy lifecycle with credit remedy, replacement via new receipt, accept-return', async () => {
  const { store, backing, order } = await acceptedOrder();
  await markDispatch(store, { actor: SUP, orderId: order.id, loads: [{ variantId: 'var-rice', qty: 100 }] }, T3);
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 90, damagedQty: 10 }] }, T3);
  const d = await reportDiscrepancy(store, { actor: RET, orderId: order.id, variantId: 'var-rice', type: 'Damaged', expectedQty: 100, actualQty: 90, comment: 'Torn bags', photoRefs: ['photo-1'] }, T3);
  assert.equal(d.status, 'Open');
  // retailer cannot resolve before supplier responds
  await rejectsWith(resolveDiscrepancy(store, { actor: RET, discrepancyId: d.id, remedyType: 'no_remedy' }, T3), 409);
  await respondDiscrepancy(store, { actor: SUP, discrepancyId: d.id, response: 'Will credit 10 units', proposedRemedy: 'credit' }, T3);
  await resolveDiscrepancy(store, { actor: RET, discrepancyId: d.id, remedyType: 'credit', payableAdjustmentPaise: -50000 }, T3);
  assert.equal(d.status, 'Resolved');
  assert.equal(order.adjustments.at(-1).amountPaise, -50000);
  await closeDiscrepancy(store, { actor: SUP, discrepancyId: d.id }, T3);
  assert.equal(d.status, 'Closed');

  // replacement remedy fulfilled only by a later verified receipt
  const d2 = await reportDiscrepancy(store, { actor: RET, orderId: order.id, variantId: 'var-rice', type: 'Missing', expectedQty: 100, actualQty: 90 }, T3);
  await respondDiscrepancy(store, { actor: SUP, discrepancyId: d2.id, response: 'Sending replacement bags' }, T3);
  await resolveDiscrepancy(store, { actor: RET, discrepancyId: d2.id, remedyType: 'replace' }, T3);
  assert.equal(d2.resolution.remedyState, 'awaiting_receipt');
  await confirmReceipt(store, { actor: RET, orderId: order.id, lines: [{ variantId: 'var-rice', receivedQty: 10, extra: true, note: 'replacement for damage' }] }, T3);
  assert.equal(d2.resolution.remedyState, 'fulfilled');

  // accept-return reduces stock via Adjustment movement
  const stockBefore = await getStockQty(store, 'shop-1', 'var-rice');
  const d3 = await reportDiscrepancy(store, { actor: RET, orderId: order.id, variantId: 'var-rice', type: 'Incorrect', expectedQty: 5, actualQty: 0 }, T3);
  await respondDiscrepancy(store, { actor: SUP, discrepancyId: d3.id, response: 'Take them back' }, T3);
  await resolveDiscrepancy(store, { actor: RET, discrepancyId: d3.id, remedyType: 'accept_return', qtyAdjustment: 5 }, T3);
  assert.equal(await getStockQty(store, 'shop-1', 'var-rice'), stockBefore - 5);
  assert.equal(backing.movements.at(-1).type, 'Adjustment');
});

test('HTTP integration: request->bid->select->accept->dispatch->receipt->pay->review->reputation', async () => {
  const { handle, stores } = createApp();
  const RET_HTTP = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'], verification: 'Verified' };
  const SUP_HTTP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'], verification: 'Verified' };
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });

  const area = await post('/supplier/service-area', SUP_HTTP, 'h-area', { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 });
  assert.equal(area.status, 201);
  const req = await post('/requests', RET_HTTP, 'h-req', {
    items: [{ variantId: 'var-rice', qty: 100 }], deliveryPoint: MADURAI, preciseLocation: PRECISE,
    closesAt: '2099-01-01T00:00:00.000Z', acceptByAt: '2099-01-02T00:00:00.000Z',
  });
  assert.equal(req.status, 201);
  assert.equal((await post('/requests/publish', RET_HTTP, 'h-pub', { requestId: req.body.id })).status, 200);
  const price = await post('/shop-prices', RET_HTTP, 'h-price', { variantId: 'var-rice', unitPaise: 6000 });
  assert.equal(price.status, 201);
  const bid = await post('/bids', SUP_HTTP, 'h-bid', { requestId: req.body.id, items: [{ variantId: 'var-rice', availQty: 100, unitPaise: 5000 }] });
  assert.equal(bid.status, 201);
  const cards = await handle({ method: 'GET', path: `/bid-cards?requestId=${req.body.id}`, principal: RET_HTTP });
  assert.equal(cards.status, 200);
  assert.equal(cards.body.cards[0].items[0].marginPerPiecePaise, 1000);
  assert.equal((await post('/requests/close', RET_HTTP, 'h-close', { requestId: req.body.id })).status, 200);
  const sel = await post('/requests/select', RET_HTTP, 'h-sel', { requestId: req.body.id, bidId: bid.body.id, mode: 'full' });
  assert.equal(sel.status, 201);
  const orderId = sel.body.id;
  assert.equal((await post('/orders/respond', SUP_HTTP, 'h-acc', { orderId, action: 'accept' })).status, 200);
  const loc = await handle({ method: 'GET', path: `/orders/location?orderId=${orderId}`, principal: SUP_HTTP });
  assert.equal(loc.status, 200);
  assert.equal(loc.body.precision, 'precise');
  assert.equal((await post('/orders/dispatch', SUP_HTTP, 'h-disp', { orderId, loads: [{ variantId: 'var-rice', qty: 100 }], personnelRef: 'Ravi' })).status, 200);
  const rcptBody = { orderId, lines: [{ variantId: 'var-rice', receivedQty: 100 }] };
  const rcpt = await post('/orders/receipt', RET_HTTP, 'h-rcpt', rcptBody);
  assert.equal(rcpt.status, 201);
  const rcptReplay = await post('/orders/receipt', RET_HTTP, 'h-rcpt', rcptBody);
  assert.equal(rcptReplay.replayed, true);
  assert.equal(await getStockQty(stores.repos, 'shop-1', 'var-rice'), 100); // replay did not double-stock
  const out = await handle({ method: 'GET', path: `/orders/outstanding?orderId=${orderId}`, principal: RET_HTTP });
  assert.equal(out.body.items[0].outstandingQty, 0);
  assert.equal(out.body.status, 'Fulfilled');
  const pay1 = await handle({ method: 'GET', path: `/orders/payable?orderId=${orderId}`, principal: SUP_HTTP });
  assert.equal(pay1.body.currentPayablePaise, 500000);
  const payment = await post('/payments', RET_HTTP, 'h-pay', { orderId, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 500000, method: 'UPI' });
  assert.equal(payment.status, 201);
  assert.equal((await post('/payments/acknowledge', SUP_HTTP, 'h-pay-ack', { paymentId: payment.body.id })).status, 200);
  const pay2 = await handle({ method: 'GET', path: `/orders/payable?orderId=${orderId}`, principal: RET_HTTP });
  assert.equal(pay2.body.outstandingPaise, 0);
  const review = await post('/reviews', RET_HTTP, 'h-rev', { orderId, ratings: { Overall: 5, 'Product Quality': 4 } });
  assert.equal(review.status, 201);
  const rep = await handle({ method: 'GET', path: '/suppliers/reputation?supplierShopId=sup-shop-1', principal: RET_HTTP });
  assert.equal(rep.status, 200);
  assert.equal(rep.body.avgOverall, 5);
  assert.equal(rep.body.facts.fulfilledOrders, 1);
  assert.equal(rep.body.facts.fulfilmentRatio, 1);
});

test('HTTP: GET /orders + GET /requests party-scoped lists; bid-cards carry supplierName (Batch 5 P1-D2/D3)', async () => {
  const { handle } = createApp();
  const RET_HTTP = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'], verification: 'Verified' };
  const SUP_HTTP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'], verification: 'Verified' };
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const FUTURE = '2099-01-01T00:00:00.000Z';
  await post('/supplier/service-area', SUP_HTTP, 'lr-area', { lat: MADURAI.lat, lng: MADURAI.lng, radiusKm: 10 });
  const req = await post('/requests', RET_HTTP, 'lr-req', { items: [{ variantId: 'var-rice', qty: 25 }], deliveryPoint: MADURAI, closesAt: FUTURE });
  assert.equal(req.status, 201);
  assert.equal((await post('/requests/publish', RET_HTTP, 'lr-pub', { requestId: req.body.id })).status, 200);
  const bid = await post('/bids', SUP_HTTP, 'lr-bid', { requestId: req.body.id, items: [{ variantId: 'var-rice', availQty: 25, unitPaise: 440 }], deliveryEstimateAt: FUTURE });
  assert.equal(bid.status, 201);
  const retReqs = await handle({ method: 'GET', path: '/requests', principal: RET_HTTP });
  assert.ok(retReqs.body.requests.some((r) => r.id === req.body.id), 'retailer sees own request across sessions');
  const supReqs = await handle({ method: 'GET', path: '/requests', principal: SUP_HTTP });
  assert.equal(supReqs.body.requests.length, 0, 'supplier is not a retailer party');
  const cards = await handle({ method: 'GET', path: `/bid-cards?requestId=${req.body.id}`, principal: RET_HTTP });
  assert.equal(cards.body.cards.length, 1);
  assert.ok('supplierName' in cards.body.cards[0], 'bid card carries supplierName for cross-session display');
  await post('/requests/close', RET_HTTP, 'lr-close', { requestId: req.body.id });
  const sel = await post('/requests/select', RET_HTTP, 'lr-sel', { requestId: req.body.id, bidId: bid.body.id, mode: 'full' });
  const orderId = sel.body.id;
  assert.ok(orderId);
  const pay = await post('/payments', RET_HTTP, 'lr-pay', { orderId, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 11000, method: 'Cash' });
  assert.equal(pay.status, 201);
  const retOrders = await handle({ method: 'GET', path: '/orders', principal: RET_HTTP });
  const mine = retOrders.body.orders.find((o) => o.id === orderId);
  assert.ok(mine && mine.retailerShopId === 'shop-1' && mine.supplierShopId === 'sup-shop-1');
  assert.equal(mine.payments.length, 1);
  assert.equal(mine.payments[0].status, 'Recorded');
  const supOrders = await handle({ method: 'GET', path: '/orders', principal: SUP_HTTP });
  assert.ok(supOrders.body.orders.some((o) => o.id === orderId), 'supplier sees own order');
  const stranger = await handle({ method: 'GET', path: '/orders', principal: { ...RET_HTTP, userId: 'x', shopIds: ['other'] } });
  assert.equal(stranger.body.orders.length, 0, 'non-party sees nothing');
});
