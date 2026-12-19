import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createReviewsStore, submitReview, editReview, reportReview, moderateReview,
  computeFulfilmentFacts, computeReputationSnapshot, listPublishedReviewsFor,
} from '../src/reviews.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const NOW = '2026-12-18T10:00:00.000Z';
const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };
const SUP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'] };
const mkRepos = () => { const backing = createReviewsStore(); return { reviews: createMemoryRepositories({ reviewsStore: backing }).reviews, backing }; };
const rejectsWith = (promise, status) => assert.rejects(promise, (e) => e.status === status);

function orderWithReceipt(over = {}) {
  return {
    id: 'ord-1', retailerShopId: 'shop-1', supplierShopId: 'sup-shop-1', status: 'PartiallyReceived',
    items: [{ variantId: 'var-rice', committedQty: 100, receivedQty: 90 }],
    receipts: [{ id: 'rcpt-1' }], dispatches: [{ at: NOW }], history: [], ...over,
  };
}

test('review without a transaction is rejected; with receipt it publishes', async () => {
  const { reviews } = mkRepos();
  const noTxn = orderWithReceipt({ id: 'ord-0', receipts: [], dispatches: [], history: [] });
  await rejectsWith(submitReview(reviews, { actor: RET, order: noTxn, ratings: { Overall: 5 } }, NOW), 400);
  const r = await submitReview(reviews, { actor: RET, order: orderWithReceipt(), ratings: { Overall: 5, 'Product Quality': 4 }, comment: 'Good quality' }, NOW);
  assert.equal(r.status, 'Published');
  assert.equal(r.direction, 'Retailer');
  assert.equal(r.toShopId, 'sup-shop-1');
});

test('one active review per party per order; direction categories enforced', async () => {
  const { reviews } = mkRepos();
  const order = orderWithReceipt();
  await submitReview(reviews, { actor: RET, order, ratings: { Overall: 4 } }, NOW);
  await rejectsWith(submitReview(reviews, { actor: RET, order, ratings: { Overall: 3 } }, NOW), 409);
  // supplier cannot use retailer categories
  await rejectsWith(submitReview(reviews, { actor: SUP, order, ratings: { Overall: 5, 'Product Quality': 5 } }, NOW), 400);
  const supReview = await submitReview(reviews, { actor: SUP, order, ratings: { Overall: 4, 'Payment Timeliness': 3 } }, NOW);
  assert.equal(supReview.direction, 'Supplier');
  // third party cannot review
  const outsider = { userId: 'x', role: 'Retailer', shopIds: ['shop-9'] };
  await rejectsWith(submitReview(reviews, { actor: outsider, order, ratings: { Overall: 1 } }, NOW), 403);
});

test('edit is versioned with prior snapshot retained; only author edits', async () => {
  const { reviews } = mkRepos();
  const r = await submitReview(reviews, { actor: RET, order: orderWithReceipt(), ratings: { Overall: 2 }, comment: 'Late delivery' }, NOW);
  await rejectsWith(editReview(reviews, { actor: SUP, reviewId: r.id, ratings: { Overall: 5 } }, NOW), 403);
  await editReview(reviews, { actor: RET, reviewId: r.id, ratings: { Overall: 4 }, comment: 'Improved after follow-up' }, NOW);
  assert.equal(r.version, 2);
  assert.equal(r.history[0].version, 1);
  assert.equal(r.history[0].ratings.Overall, 2);
  assert.equal(r.ratings.Overall, 4);
});

test('report flags review (author cannot self-report); flagged excluded from reputation', async () => {
  const { reviews } = mkRepos();
  const r = await submitReview(reviews, { actor: RET, order: orderWithReceipt(), ratings: { Overall: 5 } }, NOW);
  await rejectsWith(reportReview(reviews, { actor: RET, reviewId: r.id, reason: 'unfair' }, NOW), 403);
  await reportReview(reviews, { actor: SUP, reviewId: r.id, reason: 'Contains abusive language' }, NOW);
  assert.equal(r.status, 'Flagged');
  assert.equal((await listPublishedReviewsFor(reviews, 'sup-shop-1')).length, 0);
  const snap = await computeReputationSnapshot(reviews, 'sup-shop-1', [orderWithReceipt()], []);
  assert.equal(snap.publishedReviewCount, 0);
  assert.equal(snap.avgOverall, null);
  assert.equal(snap.ratingsAvailable, false);
});

test('moderation seam is ops-console only (domain-level, no public route)', async () => {
  const { reviews } = mkRepos();
  const r = await submitReview(reviews, { actor: RET, order: orderWithReceipt(), ratings: { Overall: 1 } }, NOW);
  await rejectsWith(moderateReview(reviews, { actor: SUP, reviewId: r.id, action: 'hide' }, NOW), 403);
  await moderateReview(reviews, { actor: { userId: 'ops', role: 'OpsConsole' }, reviewId: r.id, action: 'hide' }, NOW);
  assert.equal(r.status, 'Hidden');
  await moderateReview(reviews, { actor: { userId: 'ops', role: 'OpsConsole' }, reviewId: r.id, action: 'restore' }, NOW);
  assert.equal(r.status, 'Published');
});

test('fulfilment facts trace to orders; disputed counted separately, never auto-fault', () => {
  const orders = [
    { supplierShopId: 'sup-shop-1', status: 'Fulfilled', cancelledBy: null, items: [{ committedQty: 100, receivedQty: 100 }], history: [{ to: 'Accepted' }] },
    { supplierShopId: 'sup-shop-1', status: 'PartiallyReceived', cancelledBy: 'Supplier', items: [{ committedQty: 50, receivedQty: 20 }], history: [{ to: 'Accepted' }] },
    { supplierShopId: 'sup-shop-1', status: 'Rejected by Supplier', cancelledBy: null, items: [{ committedQty: 10, receivedQty: 0 }], history: [] },
  ];
  const discrepancies = [
    { status: 'Open', supplierShopId: 'sup-shop-1' },
    { status: 'Resolved', supplierShopId: 'sup-shop-1' },
  ];
  const facts = computeFulfilmentFacts(orders, discrepancies);
  assert.equal(facts.ordersTotal, 3);
  assert.equal(facts.ordersAccepted, 2);
  assert.equal(facts.fulfilledOrders, 1);
  assert.equal(facts.committedQty, 160);
  assert.equal(facts.receivedQty, 120);
  assert.equal(facts.fulfilmentRatio, 0.75);
  assert.equal(facts.supplierCancellations, 1);
  assert.equal(facts.supplierRejections, 1);
  assert.equal(facts.disputedOpenCount, 1);
  assert.equal(facts.discrepanciesResolvedCount, 1);
});

test('HTTP: review create + reputation endpoint with facts', async () => {
  const { handle, stores } = createApp();
  stores.supplier.orders.set('ord-1', orderWithReceipt());
  const created = await handle({
    method: 'POST', path: '/reviews', principal: RET, headers: { 'idempotency-key': 'rv-1' },
    body: { orderId: 'ord-1', ratings: { Overall: 4, 'Delivery Timeliness': 3 } },
  });
  assert.equal(created.status, 201);
  const rep = await handle({ method: 'GET', path: '/suppliers/reputation?supplierShopId=sup-shop-1', principal: SUP });
  assert.equal(rep.status, 200);
  assert.equal(rep.body.avgOverall, 4);
  assert.equal(rep.body.categoryAverages['Delivery Timeliness'], 3);
  assert.equal(rep.body.facts.ordersTotal, 1);
  // editing the review does not rewrite transaction facts
  const edited = await handle({
    method: 'POST', path: '/reviews/edit', principal: RET, headers: { 'idempotency-key': 'rv-2' },
    body: { reviewId: created.body.id, ratings: { Overall: 5 } },
  });
  assert.equal(edited.body.version, 2);
  const rep2 = await handle({ method: 'GET', path: '/suppliers/reputation?supplierShopId=sup-shop-1', principal: SUP });
  assert.equal(rep2.body.facts.receivedQty, 90);
  assert.equal(rep2.body.avgOverall, 5);
});
