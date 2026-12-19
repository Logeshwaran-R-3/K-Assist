import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createPaymentsStore, recordPayment, acknowledgePayment, disputePayment,
  reversePaymentByAgreement, outstandingForOrder, currentPayablePaise, statementForCounterparty,
} from '../src/payments.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const NOW = '2026-12-18T10:00:00.000Z';
const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };
const SUP = { userId: 'sup-1', role: 'Supplier', shopIds: ['sup-shop-1'] };
const mkRepos = () => { const backing = createPaymentsStore(); return { repos: createMemoryRepositories({ paymentsStore: backing }), backing }; };
const rejectsWith = (promise, status, code) => assert.rejects(promise, (e) => e.status === status && (!code || e.code === code));

function makeOrder(over = {}) {
  return {
    id: 'ord-1', retailerShopId: 'shop-1', supplierShopId: 'sup-shop-1',
    basisPaise: 1000000, adjustments: [], items: [{ variantId: 'var-rice', committedQty: 100, unitPaise: 10000 }],
    ...over,
  };
}

test('T-130/131/132 normative split: 10000 payable, 4000 ack cash, 2000 recorded UPI -> 6000 outstanding', async () => {
  const { repos } = mkRepos();
  const order = makeOrder();
  const cash = await recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 400000, method: 'Cash' }, NOW);
  let o = await outstandingForOrder(repos, order);
  assert.equal(o.outstandingPaise, 1000000); // recorded alone settles nothing
  assert.equal(o.recordedUnacknowledgedPaise, 400000);
  await acknowledgePayment(repos, { actor: SUP, paymentId: cash.id }, NOW);
  const upi = await recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 200000, method: 'UPI' }, NOW);
  o = await outstandingForOrder(repos, order);
  assert.equal(o.currentPayablePaise, 1000000);
  assert.equal(o.acknowledgedPaise, 400000);
  assert.equal(o.outstandingPaise, 600000);
  assert.equal(o.recordedUnacknowledgedPaise, 200000);
  assert.equal(upi.status, 'Recorded');
});

test('supplier may record on behalf; counterparty acknowledges; recorder cannot self-ack', async () => {
  const { repos } = mkRepos();
  const order = makeOrder();
  const p = await recordPayment(repos, { actor: SUP, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 100000, method: 'Cash' }, NOW);
  assert.equal(p.recorderShopId, 'sup-shop-1');
  await rejectsWith(acknowledgePayment(repos, { actor: SUP, paymentId: p.id }, NOW), 403);
  await acknowledgePayment(repos, { actor: RET, paymentId: p.id }, NOW);
  assert.equal((await outstandingForOrder(repos, order)).outstandingPaise, 900000);
});

test('dispute requires reason, freezes settlement effect, recorder cannot dispute own', async () => {
  const { repos } = mkRepos();
  const order = makeOrder();
  const p = await recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 50000, method: 'UPI' }, NOW);
  await rejectsWith(disputePayment(repos, { actor: RET, paymentId: p.id, reason: 'wrong amount' }, NOW), 403);
  await rejectsWith(disputePayment(repos, { actor: SUP, paymentId: p.id }, NOW), 400);
  await disputePayment(repos, { actor: SUP, paymentId: p.id, reason: 'Amount not received' }, NOW);
  const o = await outstandingForOrder(repos, order);
  assert.equal(o.outstandingPaise, 1000000);
  assert.equal(o.recordedUnacknowledgedPaise, 0); // disputed is neither acked nor pending
});

test('reversal by agreement nets the pair back to outstanding', async () => {
  const { repos, backing } = mkRepos();
  const order = makeOrder();
  const p = await recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 400000, method: 'Cash' }, NOW);
  await acknowledgePayment(repos, { actor: SUP, paymentId: p.id }, NOW);
  assert.equal((await outstandingForOrder(repos, order)).outstandingPaise, 600000);
  const reversal = await reversePaymentByAgreement(repos, { actor: RET, paymentId: p.id }, NOW);
  assert.equal(reversal.kind, 'Reversal');
  assert.equal(reversal.status, 'Acknowledged');
  assert.equal(backing.payments.get(p.id).status, 'Reversed');
  assert.equal((await outstandingForOrder(repos, order)).outstandingPaise, 1000000);
});

test('adjustments reduce current payable; overpay shows as credit, never clamped silently', async () => {
  const { repos } = mkRepos();
  const order = makeOrder({ adjustments: [{ id: 'adj-1', kind: 'remainder_cancellation', amountPaise: -50000 }] });
  assert.equal(currentPayablePaise(order), 950000);
  const p = await recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 1000000, method: 'Cash' }, NOW);
  await acknowledgePayment(repos, { actor: SUP, paymentId: p.id }, NOW);
  const o = await outstandingForOrder(repos, order);
  assert.equal(o.outstandingPaise, -50000);
  assert.equal(o.creditPaise, 50000);
});

test('guards: staff record denied (FR-PAY-008), third party 403, bad method/amount 400, settled order blocked', async () => {
  const { repos } = mkRepos();
  const order = makeOrder();
  const staff = { userId: 's1', role: 'Staff', shopIds: ['shop-1'] };
  await rejectsWith(recordPayment(repos, { actor: staff, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 1, method: 'Cash' }, NOW), 403);
  const outsider = { userId: 'x1', role: 'Retailer', shopIds: ['shop-9'] };
  await rejectsWith(recordPayment(repos, { actor: outsider, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 1, method: 'Cash' }, NOW), 403);
  await rejectsWith(recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 1, method: 'Card' }, NOW), 400);
  await rejectsWith(recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 0, method: 'Cash' }, NOW), 400);
  await rejectsWith(recordPayment(repos, { actor: RET, order, fromShopId: 'shop-1', toShopId: 'shop-1', amountPaise: 1, method: 'Cash' }, NOW), 400);
  const settled = makeOrder({ id: 'ord-2', basisPaise: 0 });
  await rejectsWith(recordPayment(repos, { actor: RET, order: settled, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 1, method: 'Cash' }, NOW), 409);
});

test('statement reconciles across orders: Payable - Acknowledged = Outstanding', async () => {
  const { repos } = mkRepos();
  const o1 = makeOrder({ id: 'ord-1', basisPaise: 100000 });
  const o2 = makeOrder({ id: 'ord-2', basisPaise: 200000 });
  const p = await recordPayment(repos, { actor: RET, order: o1, fromShopId: 'shop-1', toShopId: 'sup-shop-1', amountPaise: 40000, method: 'Cash' }, NOW);
  await acknowledgePayment(repos, { actor: SUP, paymentId: p.id }, NOW);
  const stmt = await statementForCounterparty(repos, [o1, o2], { actor: RET, counterpartyShopId: 'sup-shop-1' });
  assert.equal(stmt.orders.length, 2);
  assert.equal(stmt.totals.currentPayablePaise, 300000);
  assert.equal(stmt.totals.acknowledgedPaise, 40000);
  assert.equal(stmt.totals.outstandingPaise, 260000);
  const other = await statementForCounterparty(repos, [o1, o2], { actor: { userId: 'z', role: 'Retailer', shopIds: ['shop-9'] }, counterpartyShopId: 'sup-shop-1' });
  assert.equal(other.orders.length, 0); // scoped to actor's own relationships
});
