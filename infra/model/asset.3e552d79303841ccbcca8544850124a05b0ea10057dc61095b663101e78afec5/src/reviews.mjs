// Two-way reviews + fact-grounded reputation (T-140/141, FR-REV-001…006).
// Reviews require a real transaction and are versioned on edit; facts are
// derived from orders/receipts/discrepancies/payments and never replaced
// by ratings. Moderation states exist in the model; hide/remove are
// domain-only seams for the ops console (no public route until OD-28
// decides ops authorization) — reporting to Flagged is public.
import { ApiError, errors, requirePrincipal } from './authz.mjs';

export const REVIEW_CATEGORIES = {
  Retailer: ['Product Quality', 'Fulfilment Accuracy', 'Delivery Timeliness', 'Communication', 'Overall'],
  Supplier: ['Payment Timeliness', 'Communication', 'Order Reliability', 'Overall'],
};

export function createReviewsStore() {
  return { reviews: new Map(), snapshots: new Map(), seq: 0 };
}

function validateRatings(direction, ratings) {
  if (!ratings || typeof ratings !== 'object') throw new ApiError(400, 'VALIDATION', 'ratings are required');
  const allowed = REVIEW_CATEGORIES[direction];
  for (const [category, value] of Object.entries(ratings)) {
    if (!allowed.includes(category)) throw new ApiError(400, 'VALIDATION', `category '${category}' is not used for ${direction} reviews`);
    if (!Number.isInteger(value) || value < 1 || value > 5) throw new ApiError(400, 'VALIDATION', `rating for '${category}' must be 1..5`);
  }
  if (!Number.isInteger(ratings.Overall)) throw new ApiError(400, 'VALIDATION', 'an Overall rating (1..5) is required');
  return { ...ratings };
}

function hasTransaction(order, direction) {
  if (direction === 'Retailer') return (order.receipts ?? []).length > 0;
  return (order.dispatches ?? []).length > 0 || (order.receipts ?? []).length > 0
    || (order.history ?? []).some((h) => /cancelled|rejected|expired/i.test(h.reason ?? '') || /Cancelled|Rejected|Expired/.test(h.to ?? ''));
}

// Async repository-backed (reviews repo in repositories.mjs). The memory
// backing store stays the default until a reviews Aurora migration lands.
export async function submitReview(reviews, { actor, order, ratings, comment, discrepancyId }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  if (!order) throw errors.notFound('No order');
  const isRetailer = (actor.shopIds ?? []).includes(order.retailerShopId);
  const isSupplier = (actor.shopIds ?? []).includes(order.supplierShopId);
  if (!isRetailer && !isSupplier) throw errors.forbidden('Only the order parties may review it');
  const direction = isRetailer ? 'Retailer' : 'Supplier';
  if (actor.role && actor.role !== direction) throw errors.forbidden(`Review direction mismatch`);
  if (!hasTransaction(order, direction)) {
    throw new ApiError(400, 'VALIDATION', 'A review requires a transaction (verified receipt or dispatch/cancellation history)');
  }
  const fromShopId = direction === 'Retailer' ? order.retailerShopId : order.supplierShopId;
  if (await reviews.findByOrderAndFrom(order.id, fromShopId)) {
    throw errors.conflict('This party already has an active review on the order; edit it instead');
  }
  const review = {
    id: reviews.nextId(),
    authorUserId: actor.userId,
    orderId: order.id,
    fromShopId: direction === 'Retailer' ? order.retailerShopId : order.supplierShopId,
    toShopId: direction === 'Retailer' ? order.supplierShopId : order.retailerShopId,
    direction,
    ratings: validateRatings(direction, ratings),
    comment: comment ?? null,
    discrepancyId: discrepancyId ?? null,
    version: 1,
    status: 'Published',
    history: [],
    reportedBy: null,
    reportReason: null,
    createdAt: now,
    updatedAt: now,
  };
  return reviews.insert(review);
}

export async function editReview(reviews, { actor, reviewId, ratings, comment }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  const r = await reviews.getById(reviewId);
  if (!r) throw errors.notFound(`No review ${reviewId}`);
  if (!(actor.shopIds ?? []).includes(r.fromShopId)) throw errors.forbidden('Only the review author can edit it');
  if (r.status === 'Hidden' || r.status === 'Removed') throw errors.invalidTransition(r.status, 'This review can no longer be edited');
  r.history.push({ version: r.version, ratings: { ...r.ratings }, comment: r.comment, at: now });
  r.ratings = validateRatings(r.direction, ratings);
  if (comment !== undefined) r.comment = comment;
  r.version += 1;
  r.updatedAt = now;
  return reviews.save(r);
}

export async function reportReview(reviews, { actor, reviewId, reason }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  const r = await reviews.getById(reviewId);
  if (!r) throw errors.notFound(`No review ${reviewId}`);
  if ((actor.shopIds ?? []).includes(r.fromShopId)) throw errors.forbidden('You cannot report your own review');
  if (r.status !== 'Published') throw errors.invalidTransition(r.status, 'Only a Published review can be reported');
  if (!reason?.trim()) throw new ApiError(400, 'VALIDATION', 'A report reason is required');
  r.status = 'Flagged';
  r.reportedBy = actor.userId;
  r.reportReason = reason;
  r.reportedAt = now;
  return reviews.save(r);
}

// Ops-console moderation seam (demo only, no HTTP route — OD-28 pending).
export async function moderateReview(reviews, { actor, reviewId, action }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  if (actor.role !== 'OpsConsole') throw errors.forbidden('Moderation is an ops-console action');
  const r = await reviews.getById(reviewId);
  if (!r) throw errors.notFound(`No review ${reviewId}`);
  const transitions = { hide: ['Published', 'Flagged'], remove: ['Published', 'Flagged', 'Hidden'], restore: ['Hidden'] };
  const to = { hide: 'Hidden', remove: 'Removed', restore: 'Published' }[action];
  if (!to || !transitions[action].includes(r.status)) throw errors.invalidTransition(r.status, `Cannot ${action} a ${r.status} review`);
  r.status = to;
  r.moderatedAt = now;
  return reviews.save(r);
}

// ---------- reputation snapshot (T-141, FR-REV-004/006, FR-PAY-006) ----------

export function computeFulfilmentFacts(orders, discrepancies) {
  const mine = orders;
  const committed = mine.reduce((s, o) => s + (o.items ?? []).reduce((a, i) => a + i.committedQty, 0), 0);
  const received = mine.reduce((s, o) => s + (o.items ?? []).reduce((a, i) => a + (i.receivedQty ?? 0), 0), 0);
  return {
    ordersTotal: mine.length,
    ordersAccepted: mine.filter((o) => o.history?.some((h) => h.to === 'Accepted')).length,
    fulfilledOrders: mine.filter((o) => o.status === 'Fulfilled').length,
    committedQty: committed,
    receivedQty: received,
    fulfilmentRatio: committed > 0 ? Math.round((received / committed) * 10000) / 10000 : null,
    supplierCancellations: mine.filter((o) => o.cancelledBy === 'Supplier').length,
    retailerCancellations: mine.filter((o) => o.cancelledBy === 'Retailer').length,
    supplierRejections: mine.filter((o) => o.status === 'Rejected by Supplier').length,
    expiredNoResponse: mine.filter((o) => o.status === 'Expired (No Response)').length,
    disputedOpenCount: discrepancies.filter((d) => ['Open', 'Responded', 'Escalated'].includes(d.status)).length,
    discrepanciesResolvedCount: discrepancies.filter((d) => ['Resolved', 'Closed'].includes(d.status)).length,
  };
}

export async function computeReputationSnapshot(reviews, supplierShopId, orders, discrepancies, now = new Date().toISOString()) {
  const published = (await reviews.listByToShop(supplierShopId)).filter((r) => r.status === 'Published');
  const avgOverall = published.length
    ? Math.round((published.reduce((s, r) => s + r.ratings.Overall, 0) / published.length) * 100) / 100
    : null;
  const byCategory = {};
  for (const r of published) {
    for (const [category, value] of Object.entries(r.ratings)) {
      (byCategory[category] ??= []).push(value);
    }
  }
  const categoryAverages = Object.fromEntries(
    Object.entries(byCategory).map(([k, vs]) => [k, Math.round((vs.reduce((a, b) => a + b, 0) / vs.length) * 100) / 100]),
  );
  const supplierOrders = orders.filter((o) => o.supplierShopId === supplierShopId);
  const supplierDiscrepancies = discrepancies.filter((d) => d.supplierShopId === supplierShopId);
  return {
    supplierShopId,
    avgOverall,
    publishedReviewCount: published.length,
    ratingsAvailable: published.length > 0,
    categoryAverages,
    facts: computeFulfilmentFacts(supplierOrders, supplierDiscrepancies),
    computedAt: now,
  };
}

export async function refreshReputationSnapshot(reviews, supplierShopId, orders, discrepancies, now = new Date().toISOString()) {
  const snapshot = await computeReputationSnapshot(reviews, supplierShopId, orders, discrepancies, now);
  await reviews.setSnapshot(supplierShopId, snapshot);
  return snapshot;
}

export async function listPublishedReviewsFor(reviews, shopId) {
  return (await reviews.listByToShop(shopId)).filter((r) => r.status === 'Published');
}
