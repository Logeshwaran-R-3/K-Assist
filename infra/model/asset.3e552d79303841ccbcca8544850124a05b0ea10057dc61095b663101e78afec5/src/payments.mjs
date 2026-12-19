// Payment ledger (T-130/131/132, FR-PAY-001…008). Payable basis is frozen
// on the order at creation (supplier.mjs); adjustments live on the order.
// Payments are recorded outside the platform and only *acknowledged*
// payments settle the outstanding balance (BR-06). Outstanding is always
// derived, never hand-edited. Staff/delivery personnel have no access
// here by default (FR-PAY-008): only the two order parties may act.
import { ApiError, errors, requireNotSuspended, requirePrincipal } from './authz.mjs';

export const PAYMENT_METHODS = ['Cash', 'UPI', 'Other'];

export function createPaymentsStore() {
  return { payments: new Map(), seq: 0 };
}

// T-130: current payable = frozen basis + signed adjustments (FR-PAY-001).
export function currentPayablePaise(order) {
  const basis = order.basisPaise ?? order.items.reduce((s, i) => s + i.committedQty * (i.unitPaise ?? 0), 0);
  const adjustments = (order.adjustments ?? []).reduce((s, a) => s + a.amountPaise, 0);
  return basis + adjustments;
}

function orderPartyShops(order) {
  return [order.retailerShopId, order.supplierShopId];
}

async function paymentForParty(repos, actor, paymentId) {
  requirePrincipal(actor);
  const p = await repos.payments.getById(paymentId);
  if (!p) throw errors.notFound(`No payment ${paymentId}`);
  if (!(actor.shopIds ?? []).includes(p.fromShopId) && !(actor.shopIds ?? []).includes(p.toShopId)) {
    throw errors.forbidden('Payment belongs to another order relationship');
  }
  return p;
}

export async function recordPayment(repos, { actor, order, fromShopId, toShopId, amountPaise, method, note }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireNotSuspended(actor);
  if (!order) throw errors.notFound('No order');
  const parties = orderPartyShops(order);
  if (!(actor.shopIds ?? []).some((s) => parties.includes(s))) throw errors.forbidden('Only the order parties can record payments');
  if (actor.role === 'Staff') throw errors.forbidden('Staff cannot record payments by default (FR-PAY-008)');
  if (!parties.includes(fromShopId) || !parties.includes(toShopId) || fromShopId === toShopId) {
    throw new ApiError(400, 'VALIDATION', 'fromShopId/toShopId must be the two order parties');
  }
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) throw new ApiError(400, 'VALIDATION', 'amountPaise must be a positive integer');
  if (!PAYMENT_METHODS.includes(method)) throw new ApiError(400, 'VALIDATION', `method must be one of: ${PAYMENT_METHODS.join(', ')}`);
  if (currentPayablePaise(order) <= 0) throw errors.invalidTransition('Settled', 'Order has no payable balance to record against');
  const payment = {
    id: repos.payments.nextId(),
    orderId: order.id,
    fromShopId,
    toShopId,
    amountPaise,
    method,
    note: note ?? null,
    status: 'Recorded',
    kind: 'Payment',
    reversesId: null,
    recordedBy: actor.userId,
    recorderShopId: actor.shopIds.find((s) => parties.includes(s)),
    recordedAt: now,
    acknowledgedBy: null,
    acknowledgedAt: null,
    disputeReason: null,
  };
  return repos.payments.insert(payment);
}

export async function acknowledgePayment(repos, { actor, paymentId }, now = new Date().toISOString()) {
  const p = await paymentForParty(repos, actor, paymentId);
  if (p.status !== 'Recorded') throw errors.invalidTransition(p.status, 'Only a Recorded payment can be acknowledged');
  const actorShop = (actor.shopIds ?? []).find((s) => s === p.fromShopId || s === p.toShopId);
  if (actorShop === p.recorderShopId) throw errors.forbidden('The recorder cannot acknowledge their own recording; the counterparty must');
  p.status = 'Acknowledged';
  p.acknowledgedBy = actor.userId;
  p.acknowledgedAt = now;
  return repos.payments.save(p);
}

export async function disputePayment(repos, { actor, paymentId, reason }, now = new Date().toISOString()) {
  const p = await paymentForParty(repos, actor, paymentId);
  if (p.status !== 'Recorded') throw errors.invalidTransition(p.status, 'Only a Recorded payment can be disputed');
  const actorShop = (actor.shopIds ?? []).find((s) => s === p.fromShopId || s === p.toShopId);
  if (actorShop === p.recorderShopId) throw errors.forbidden('The recorder cannot dispute their own recording');
  if (!reason?.trim()) throw new ApiError(400, 'VALIDATION', 'A dispute reason is required');
  p.status = 'Disputed';
  p.disputeReason = reason;
  p.disputedBy = actor.userId;
  p.disputedAt = now;
  return repos.payments.save(p);
}

// Reversed-by-agreement compensation (FR-PAY-003 settlement freezes):
// either party cancels a payment by creating an acknowledged reversal in
// the opposite direction; the original is marked Reversed and excluded.
export async function reversePaymentByAgreement(repos, { actor, paymentId }, now = new Date().toISOString()) {
  const original = await paymentForParty(repos, actor, paymentId);
  if (!['Recorded', 'Acknowledged', 'Disputed'].includes(original.status)) {
    throw errors.invalidTransition(original.status, 'This payment cannot be reversed');
  }
  const reversal = {
    id: repos.payments.nextId(),
    orderId: original.orderId,
    fromShopId: original.toShopId,
    toShopId: original.fromShopId,
    amountPaise: original.amountPaise,
    method: original.method,
    note: `Reversal of ${original.id} by agreement`,
    status: 'Acknowledged',
    kind: 'Reversal',
    reversesId: original.id,
    recordedBy: actor.userId,
    recorderShopId: (actor.shopIds ?? []).find((s) => s === original.fromShopId || s === original.toShopId),
    recordedAt: now,
    acknowledgedBy: actor.userId,
    acknowledgedAt: now,
    disputeReason: null,
  };
  original.status = 'Reversed';
  await repos.payments.save(original);
  return repos.payments.insert(reversal);
}

// T-132: derived outstanding (FR-PAY-004). Directional: acknowledged sums
// to the supplier minus acknowledged sums back to the retailer.
export async function outstandingForOrder(repos, order) {
  const payableBasisPaise = order.basisPaise ?? order.items.reduce((s, i) => s + i.committedQty * (i.unitPaise ?? 0), 0);
  const adjustmentsPaise = (order.adjustments ?? []).reduce((s, a) => s + a.amountPaise, 0);
  const currentPayable = payableBasisPaise + adjustmentsPaise;
  let toSupplierAck = 0;
  let toRetailerAck = 0;
  let recordedUnacknowledged = 0;
  for (const p of await repos.payments.listByOrder(order.id)) {
    // Reversed pairs cancel each other and contribute nothing either way.
    if (p.status === 'Reversed' || p.kind === 'Reversal') continue;
    const signed = p.toShopId === order.supplierShopId ? p.amountPaise : -p.amountPaise;
    if (p.status === 'Acknowledged') {
      if (signed >= 0) toSupplierAck += signed; else toRetailerAck += -signed;
    } else if (p.status === 'Recorded') {
      recordedUnacknowledged += signed;
    }
  }
  const acknowledgedNetPaise = toSupplierAck - toRetailerAck;
  const outstandingPaise = currentPayable - acknowledgedNetPaise;
  return {
    orderId: order.id,
    payableBasisPaise,
    adjustmentsPaise,
    currentPayablePaise: currentPayable,
    acknowledgedPaise: acknowledgedNetPaise,
    recordedUnacknowledgedPaise: recordedUnacknowledged,
    outstandingPaise,
    creditPaise: outstandingPaise < 0 ? -outstandingPaise : 0,
  };
}

// Per-counterparty statement for the actor's shop (FR-PAY-005).
export async function statementForCounterparty(repos, orders, { actor, counterpartyShopId }) {
  requirePrincipal(actor);
  const myShops = actor.shopIds ?? [];
  const rows = [];
  const totals = { currentPayablePaise: 0, acknowledgedPaise: 0, outstandingPaise: 0, recordedUnacknowledgedPaise: 0 };
  for (const order of orders) {
    const mine = myShops.some((s) => s === order.retailerShopId || s === order.supplierShopId);
    const theirs = order.retailerShopId === counterpartyShopId || order.supplierShopId === counterpartyShopId;
    if (!mine || !theirs) continue;
    const o = await outstandingForOrder(repos, order);
    const payments = await repos.payments.listByOrder(order.id);
    rows.push({ ...o, counterpartyShopId, payments });
    totals.currentPayablePaise += o.currentPayablePaise;
    totals.acknowledgedPaise += o.acknowledgedPaise;
    totals.outstandingPaise += o.outstandingPaise;
    totals.recordedUnacknowledgedPaise += o.recordedUnacknowledgedPaise;
  }
  return { counterpartyShopId, orders: rows, totals };
}

export async function listPaymentsForOrder(repos, orderId) {
  return repos.payments.listByOrder(orderId);
}
