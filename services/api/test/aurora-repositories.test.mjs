// T-AWS-04 Batch 1 integration: Aurora repositories execute real SQL
// (SQLite engine via aurora-fake.mjs, schema transformed from
// db/migrations/*.up.sql, FKs enforced) and state is recovered through a
// FRESH repository instance over the same database — proving no aggregate
// relies on in-memory state. Not a staging Aurora smoke (see fake header).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createAuroraRepositories } from '../src/repositories.mjs';
import { createFakeAuroraClient, loadMigrationsSql } from './aurora-fake.mjs';
import { appendMovement, evaluateLowStock, reverseMovement } from '../src/inventory.mjs';
import {
  createProcurementRequest, publishRequest, closeRequest, submitBid, editBid, selectBid,
  respondToOrder, markDispatch, confirmReceipt, reportDiscrepancy, respondDiscrepancy, resolveDiscrepancy,
} from '../src/supplier.mjs';
import {
  recordPayment, acknowledgePayment, disputePayment, reversePaymentByAgreement, outstandingForOrder,
} from '../src/payments.mjs';
import { submitReview, editReview, reportReview, computeReputationSnapshot } from '../src/reviews.mjs';
import { createStores, createApp } from '../src/index.mjs';
import { dispatchOutbox, listNotifications } from '../src/notify.mjs';

const NOW = '2026-12-18T10:00:00.000Z';
const T1 = '2026-12-18T11:00:00.000Z';
const T2 = '2026-12-18T12:00:00.000Z';
const T3 = '2026-12-18T13:00:00.000Z';
const T4 = '2026-12-18T14:00:00.000Z';

function seedWorld(fake) {
  const ids = {
    retailerUser: randomUUID(), supplierUser: randomUUID(),
    retailerShop: randomUUID(), supplierShop: randomUUID(),
    product: randomUUID(), variant: randomUUID(),
  };
  const ins = fake.db.prepare.bind(fake.db);
  ins(`INSERT INTO users (id, cognito_sub, mobile_e164)
       VALUES (?, 'sub-retailer', '+919876543210'), (?, 'sub-supplier', '+919876543211')`)
    .run(ids.retailerUser, ids.supplierUser);
  ins(`INSERT INTO shops (id, owner_user_id, name, category, address_text, status)
       VALUES (?, ?, 'Meenakshi Stores', 'Grocery', 'Madurai', 'Active'),
              (?, ?, 'Sri Lakshmi Traders', 'Grocery', 'Madurai', 'Active')`)
    .run(ids.retailerShop, ids.retailerUser, ids.supplierShop, ids.supplierUser);
  return ids;
}

async function seededCatalogue(repos, ids) {
  await repos.catalogue.products.insert({ id: ids.product, name: 'Aashirvaad Atta', brand: 'Aashirvaad', category: 'Grocery', status: 'Active' });
  await repos.catalogue.variants.insert({ id: ids.variant, productId: ids.product, packSize: 1, packUnit: 'kg', status: 'Active' });
}

const retailer = (ids) => ({ userId: ids.retailerUser, role: 'Retailer', shopIds: [ids.retailerShop] });
const supplier = (ids) => ({ userId: ids.supplierUser, role: 'Supplier', shopIds: [ids.supplierShop] });

test('catalogue: product/variant/alias/shop-variant persist and reload fresh', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  const aliasId = repos.catalogue.nextId();
  await repos.catalogue.aliases.insert({ id: aliasId, variantId: ids.variant, alias: 'Atta 1kg', aliasNorm: 'atta 1kg', language: 'en', status: 'Approved' });
  await repos.catalogue.shopVariants.set(ids.retailerShop, ids.variant, { pricePaise: 6500, threshold: 5, provisional: false });

  const fresh = createAuroraRepositories(fake);
  const product = await fresh.catalogue.products.getById(ids.product);
  assert.equal(product.name, 'Aashirvaad Atta');
  assert.equal(product.brand, 'Aashirvaad');
  const variant = await fresh.catalogue.variants.getById(ids.variant);
  assert.equal(variant.productId, ids.product);
  assert.equal(Number(variant.packSize), 1);
  assert.equal(variant.packUnit, 'kg');
  const aliases = await fresh.catalogue.aliases.listAll();
  assert.equal(aliases.length, 1);
  assert.equal(aliases[0].alias, 'Atta 1kg');
  assert.equal(aliases[0].status, 'Approved');
  const shopVariant = await fresh.catalogue.shopVariants.get(ids.retailerShop, ids.variant);
  assert.deepEqual(shopVariant, { pricePaise: 6500, threshold: 5, provisional: false });
  const seed = await fresh.supplier.catalogueSeed.get(ids.variant);
  assert.equal(seed.name, 'Aashirvaad Atta');
  assert.equal(seed.brand, 'Aashirvaad');
  assert.equal(seed.provisional, false);
});

test('inventory: movements + projection persist, reversal links, low-stock flags survive reload', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  const actor = retailer(ids);
  await appendMovement(repos.inventory, { shopId: ids.retailerShop, variantId: ids.variant, delta: 10, type: 'Opening', actor: actor.userId }, NOW);
  await appendMovement(repos.inventory, { shopId: ids.retailerShop, variantId: ids.variant, delta: 5, type: 'Purchase', actor: actor.userId, reason: 'wholesale' }, T1);
  const sale = await appendMovement(repos.inventory, { shopId: ids.retailerShop, variantId: ids.variant, delta: -3, type: 'Sale', actor: actor.userId }, T2);
  assert.equal(await repos.inventory.getProjection(ids.retailerShop, ids.variant), 12);

  const fresh = createAuroraRepositories(fake);
  assert.equal(await fresh.inventory.getProjection(ids.retailerShop, ids.variant), 12);
  const movements = await fresh.inventory.listMovements(ids.retailerShop, ids.variant);
  assert.equal(movements.length, 3);
  assert.equal(movements[0].type, 'Sale');
  const reversal = await reverseMovement(fresh.inventory, { movementId: sale.id, actor: actor.userId, reason: 'wrong entry' }, T3);
  assert.equal(reversal.reverses, sale.id);

  const reloaded = createAuroraRepositories(fake);
  assert.equal(await reloaded.inventory.getProjection(ids.retailerShop, ids.variant), 15);
  const after = await reloaded.inventory.listMovements(ids.retailerShop);
  const orig = after.find((m) => m.id === sale.id);
  assert.equal(orig.reversedBy, reversal.id);

  const thresholds = new Map([[ids.variant, 20]]);
  const { events } = await evaluateLowStock(reloaded.inventory, { shopId: ids.retailerShop, thresholds, now: T4 });
  assert.equal(events.length, 1);
  assert.equal(events[0].to, 'Low');
  const reloaded2 = createAuroraRepositories(fake);
  const again = await evaluateLowStock(reloaded2.inventory, { shopId: ids.retailerShop, thresholds, now: T4 });
  assert.equal(again.events.length, 0, 'low-stock episode state persists across instances (no duplicate event)');
});

test('inventory: failed movement insert rolls back projection (tx boundary)', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  await appendMovement(repos.inventory, { shopId: ids.retailerShop, variantId: ids.variant, delta: 7, type: 'Opening', actor: ids.retailerUser }, NOW);
  await assert.rejects(() => repos.inventory.appendMovementRecord({
    id: repos.inventory.nextId(), shopId: ids.retailerShop, variantId: randomUUID(), delta: 5,
    type: 'Purchase', source: 'Manual', reason: null, actor: ids.retailerUser, orderId: null,
    balance: 12, negativeStock: false, at: T1,
  }));
  const fresh = createAuroraRepositories(fake);
  assert.equal(await fresh.inventory.getProjection(ids.retailerShop, ids.variant), 7);
  assert.equal((await fresh.inventory.listMovements(ids.retailerShop)).length, 1);
});

test('inventory/catalogue/shelf: slug (non-UUID) variantId rejected as VALIDATION, never reaches Aurora (42804 class)', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  const isValidation = (e) => e.status === 400 && e.code === 'VALIDATION';
  await assert.rejects(() => repos.inventory.appendMovementRecord({
    id: repos.inventory.nextId(), shopId: ids.retailerShop, variantId: 'v-oil', delta: 5,
    type: 'Purchase', source: 'Manual', reason: null, actor: ids.retailerUser, orderId: null,
    balance: 5, negativeStock: false, at: T1,
  }), isValidation);
  await assert.rejects(
    () => repos.catalogue.shopVariants.set(ids.retailerShop, 'v-oil', { pricePaise: 100, threshold: 1 }),
    isValidation,
  );
  await assert.rejects(
    () => repos.shelf.put({ shopId: ids.retailerShop, variantId: 'v-oil', location: 'Rack 1 · Shelf 2', rack: 'Rack 1', shelf: 'Shelf 2' }),
    isValidation,
  );
});
const T5 = '2026-12-18T15:00:00.000Z';

test('procurement: request->bid->edit->select->dispatch->receipt persists and reloads', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  const ret = retailer(ids);
  const sup = supplier(ids);
  await repos.supplier.areas.setForShop(ids.supplierShop, [
    { id: repos.supplier.nextId(), shopId: ids.supplierShop, label: 'Madurai', lat: 9.93, lng: 78.12, radiusKm: 12, updatedAt: NOW },
  ]);
  await repos.supplier.availability.set({ shopId: ids.supplierShop, variantId: ids.variant, typicalQty: 100, note: null, updatedAt: NOW });
  await repos.supplier.sellingPrices.set(ids.retailerShop, ids.variant, 6500);

  const req = await createProcurementRequest(repos, {
    actor: ret, items: [{ variantId: ids.variant, qty: 100 }],
    deliveryPoint: { lat: 9.92, lng: 78.11 }, preciseLocation: null,
    closesAt: '2026-12-19T10:00:00.000Z', acceptByAt: '2026-12-19T12:00:00.000Z', title: 'Atta restock',
  }, NOW);
  await publishRequest(repos, { actor: ret, requestId: req.id }, NOW);
  const bid1 = await submitBid(repos, {
    actor: sup, requestId: req.id,
    items: [{ variantId: ids.variant, availQty: 80, unitPaise: 6000 }], deliveryEstimateAt: '2026-12-20',
  }, NOW);
  const bid2 = await editBid(repos, {
    actor: sup, requestId: req.id,
    items: [{ variantId: ids.variant, availQty: 100, unitPaise: 5900 }], deliveryEstimateAt: '2026-12-20',
  }, T1);
  assert.equal(bid2.version, 2);
  await closeRequest(repos, { actor: ret, requestId: req.id }, T2);
  const order = await selectBid(repos, { actor: ret, requestId: req.id, bidId: bid2.id, mode: 'full' }, T2);
  await respondToOrder(repos, { actor: sup, orderId: order.id, action: 'accept' }, T2);
  await markDispatch(repos, {
    actor: sup, orderId: order.id, loads: [{ variantId: ids.variant, qty: 100 }],
    delayNote: 'Rain delay', personnelRef: 'Van TN-59-1234',
  }, T3);
  await confirmReceipt(repos, { actor: ret, orderId: order.id, lines: [{ variantId: ids.variant, receivedQty: 100 }] }, T4);

  const fresh = createAuroraRepositories(fake);
  const r2 = await fresh.supplier.requests.getById(req.id);
  assert.equal(r2.status, 'Closed');
  assert.equal(r2.round, 1);
  assert.equal(r2.items[0].qty, 100);
  assert.equal(r2.closesAt, '2026-12-19T10:00:00.000Z');
  const bids = (await fresh.supplier.bids.listAll()).filter((b) => b.requestId === req.id);
  assert.equal(bids.length, 2);
  assert.equal(bids.find((b) => b.id === bid1.id).status, 'Superseded');
  assert.equal(bids.find((b) => b.id === bid2.id).status, 'Selected');
  assert.equal(bids.find((b) => b.id === bid2.id).items[0].unitPaise, 5900);
  const o2 = await fresh.supplier.orders.getById(order.id);
  assert.equal(o2.basisPaise, 100 * 5900);
  assert.equal(o2.items[0].dispatchedQty, 100);
  assert.equal(o2.items[0].receivedQty, 100);
  assert.equal(o2.dispatches.length, 1);
  assert.equal(o2.dispatches[0].delayNote, 'Rain delay');
  assert.equal(o2.receipts.length, 1);
  assert.equal(o2.receipts[0].lines[0].receivedQty, 100);
  assert.ok(o2.receipts[0].lines[0].movementId, 'receipt line keeps its stock movement id');
  assert.equal(await fresh.inventory.getProjection(ids.retailerShop, ids.variant), 100);
  assert.equal((await fresh.supplier.areas.listByShop(ids.supplierShop)).length, 1);
  assert.equal((await fresh.supplier.availability.get(ids.supplierShop, ids.variant)).typicalQty, 100);
  assert.equal(await fresh.supplier.sellingPrices.get(ids.retailerShop, ids.variant), 6500);
});

function fabricatedOrder(repos, ids) {
  return {
    id: repos.supplier.nextId(), requestId: null, round: 1, bidId: null,
    retailerShopId: ids.retailerShop, supplierShopId: ids.supplierShop,
    status: 'Fulfilled',
    items: [{ variantId: ids.variant, committedQty: 100, requestedQty: 100, shortfallQty: 0, unitPaise: 6000, dispatchedQty: 100, receivedQty: 90, cancelledQty: 0 }],
    unfulfilledItems: [], deliveryPoint: { lat: 9.92, lng: 78.11 }, preciseLocation: null,
    deliveryEstimateAt: null, acceptByAt: T4, basisPaise: 600000, adjustments: [],
    dispatches: [], delayNotes: [], receipts: [],
    history: [{ from: null, to: 'Pending Supplier Acceptance', actor: ids.retailerUser, at: NOW, reason: null }],
    cancelledBy: null, cancelReason: null, createdAt: NOW, updatedAt: NOW,
  };
}

test('discrepancy + payments + reviews persist, reload and reconcile', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await seededCatalogue(repos, ids);
  const ret = retailer(ids);
  const sup = supplier(ids);
  const order = fabricatedOrder(repos, ids);
  order.dispatches = [{ at: NOW, loads: [{ variantId: ids.variant, qty: 100 }], delayNote: null, personnelRef: 'Van' }];
  order.receipts = [{
    id: randomUUID(), orderId: order.id, retailerShopId: ids.retailerShop,
    lines: [{ variantId: ids.variant, receivedQty: 90, damagedQty: 0, extraQty: 0, extra: false, note: null }],
    recordedBy: ids.retailerUser, at: T1,
  }];
  await repos.supplier.orders.insert(order);

  const disc = await reportDiscrepancy(repos, {
    actor: ret, orderId: order.id, variantId: ids.variant, type: 'Missing',
    expectedQty: 100, actualQty: 90, comment: '10 missing', photoRefs: [],
  }, T1);
  await respondDiscrepancy(repos, { actor: sup, discrepancyId: disc.id, response: 'Will credit', proposedRemedy: 'credit' }, T2);
  await resolveDiscrepancy(repos, { actor: ret, discrepancyId: disc.id, remedyType: 'credit', payableAdjustmentPaise: -60000 }, T3);

  const p1 = await recordPayment(repos, { actor: ret, order, fromShopId: ids.retailerShop, toShopId: ids.supplierShop, amountPaise: 500000, method: 'Cash' }, T3);
  await acknowledgePayment(repos, { actor: sup, paymentId: p1.id }, T3);
  const p2 = await recordPayment(repos, { actor: ret, order, fromShopId: ids.retailerShop, toShopId: ids.supplierShop, amountPaise: 100000, method: 'Cash' }, T3);
  await disputePayment(repos, { actor: sup, paymentId: p2.id, reason: 'short' }, T4);
  const reversal = await reversePaymentByAgreement(repos, { actor: ret, paymentId: p2.id }, T4);

  const review = await submitReview(repos.reviews, { actor: ret, order, ratings: { Overall: 5, 'Product Quality': 5 }, comment: 'Good' }, T4);
  await editReview(repos.reviews, { actor: ret, reviewId: review.id, ratings: { Overall: 4, 'Product Quality': 5 }, comment: 'Updated' }, T5);
  await reportReview(repos.reviews, { actor: sup, reviewId: review.id, reason: 'unfair' }, T5);

  const fresh = createAuroraRepositories(fake);
  const disc2 = await fresh.supplier.discrepancies.getById(disc.id);
  assert.equal(disc2.status, 'Resolved');
  assert.equal(disc2.response.text, 'Will credit');
  assert.equal(disc2.resolution.remedyType, 'credit');
  assert.equal(disc2.history.length, 3);
  assert.equal(disc2.history[2].to, 'Resolved');
  const order2 = await fresh.supplier.orders.getById(order.id);
  assert.equal(order2.adjustments.length, 1);
  assert.equal(order2.adjustments[0].amountPaise, -60000);

  const payments = await fresh.payments.listByOrder(order.id);
  assert.equal(payments.find((p) => p.id === p1.id).status, 'Acknowledged');
  assert.equal(payments.find((p) => p.id === p2.id).status, 'Reversed');
  const reversalRow = payments.find((p) => p.id === reversal.id);
  assert.equal(reversalRow.kind, 'Reversal');
  assert.equal(reversalRow.reversesId, p2.id);
  const outstanding = await outstandingForOrder(fresh, order2);
  assert.equal(outstanding.outstandingPaise, 40000);

  const review2 = await fresh.reviews.getById(review.id);
  assert.equal(review2.version, 2);
  assert.equal(review2.ratings.Overall, 4);
  assert.equal(review2.history.length, 1);
  assert.equal(review2.history[0].ratings.Overall, 5);
  assert.equal(review2.status, 'Flagged');
  assert.equal(review2.reportedBy, ids.supplierUser);

  const snap = await computeReputationSnapshot(fresh.reviews, ids.supplierShop, [order2], [disc2]);
  await fresh.reviews.setSnapshot(ids.supplierShop, snap);
  const reloaded = createAuroraRepositories(fake);
  const stored = await reloaded.reviews.getSnapshot(ids.supplierShop);
  assert.equal(stored.supplierShopId, ids.supplierShop);
  assert.equal(stored.publishedReviewCount, snap.publishedReviewCount);
});

test('app: mutation idempotency/audit/outbox persist in Aurora; dispatch projects inbox', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  const stores = createStores(repos);
  const app = createApp(stores, repos);
  await seededCatalogue(repos, ids);
  const order = fabricatedOrder(repos, ids);
  await repos.supplier.orders.insert(order);

  const pay = () => app.handle({
    method: 'POST', path: '/payments', principal: retailer(ids),
    headers: { 'idempotency-key': 'pay-1' },
    body: { orderId: order.id, fromShopId: ids.retailerShop, toShopId: ids.supplierShop, amountPaise: 1000, method: 'Cash' },
  });
  const r1 = await pay();
  assert.equal(r1.body.amountPaise, 1000);
  const r2 = await pay();
  assert.equal(r2.body.replayed, true);
  const paymentRows = fake.db.prepare('SELECT COUNT(*) AS n FROM payment_transactions').get();
  assert.equal(Number(paymentRows.n), 1, 'replay must not duplicate the payment');
  const auditRows = fake.db.prepare('SELECT actor_ref, action FROM audit_events').all();
  assert.ok(auditRows.some((r) => r.actor_ref === ids.retailerUser), 'audit persisted with actor ref');

  const summary = await dispatchOutbox(stores, {});
  assert.ok(summary.sent >= 1, `expected outbox dispatch, got ${JSON.stringify(summary)}`);
  const sentRow = fake.db.prepare("SELECT dispatch_status FROM outbox_events WHERE event_type = 'payment.recorded'").get();
  assert.equal(sentRow.dispatch_status, 'Sent');
  const inbox = await listNotifications(repos, ids.supplierShop);
  assert.ok(inbox.length >= 1, 'payment event projects into supplier inbox');

  const fresh = createAuroraRepositories(fake);
  assert.equal((await fresh.payments.listByOrder(order.id)).length, 1);
  assert.equal((await listNotifications(fresh, ids.supplierShop)).length, inbox.length);
});

test('push tokens: upsert is idempotent on token and persists across instances', async () => {
  const fake = createFakeAuroraClient(loadMigrationsSql());
  const ids = seedWorld(fake);
  const repos = createAuroraRepositories(fake);
  await repos.pushTokens.upsert({ userId: ids.retailerUser, shopId: ids.retailerShop, token: 'tok-1', platform: 'android' });
  await repos.pushTokens.upsert({ userId: ids.retailerUser, shopId: ids.retailerShop, token: 'tok-1', platform: 'android' });
  await repos.pushTokens.upsert({ userId: ids.retailerUser, shopId: ids.retailerShop, token: 'tok-2', platform: 'android' });
  const fresh = createAuroraRepositories(fake);
  const rows = await fresh.pushTokens.listByShop(ids.retailerShop);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.token).sort(), ['tok-1', 'tok-2']);
});
