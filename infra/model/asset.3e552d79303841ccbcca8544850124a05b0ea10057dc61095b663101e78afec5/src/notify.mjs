// Notifications (T-160 backend producers, FR-NOT-001…003): the route
// layer already appends every mutation to the outbox; this module is
// the dispatcher that drains it with retry/backoff → DLQ semantics and
// projects domain events into per-shop inbox rows. Push delivery
// (SNS/FCM) sits behind the publish port — the inbox row is the truth
// (BR-05 hybrid), push is a hint. Device-token strategy (T-AWS-12)
// gates real push; the dispatcher contract does not change.
import { errors, requirePrincipal } from './authz.mjs';

export function createNotifyStore() {
  return { notifications: [], seq: 0 };
}

// Repository-backed (repos.notifications, repositories.mjs): the memory
// implementation wraps createNotifyStore with identical behaviour; Aurora
// persists per-user inbox rows (shop owner recipient, see repositories.mjs).
export async function recordNotification(repos, { shopId, title, body, kind = 'info', eventType = null, entityId = null }, now = new Date().toISOString()) {
  if (!shopId) return null;
  const notification = {
    id: repos.notifications.nextId(), shopId, title, body: body ?? '', kind,
    eventType, entityId, read: false, at: now,
  };
  return repos.notifications.insert(notification);
}

export async function listNotifications(repos, shopId, opts = {}) {
  return repos.notifications.listByShop(shopId, opts);
}

export async function markNotificationsRead(repos, { shopId, ids }) {
  return repos.notifications.markRead(shopId, ids);
}

const BACKOFF_MS = [1000, 5000, 30000, 120000];

// Drains pending outbox entries in order. publish(entry) resolves =
// delivered; throws = retry with backoff, dead after maxAttempts.
export async function drainOutbox(outbox, { publish, maxAttempts = 3, now = new Date().toISOString() }) {
  const summary = { sent: 0, retried: 0, dead: 0, skipped: 0 };
  const nowMs = Date.parse(now);
  for (const entry of outbox) {
    entry.dispatchStatus ??= 'Pending';
    entry.attempts ??= 0;
    if (entry.dispatchStatus !== 'Pending') continue;
    if (entry.nextAttemptAt && Date.parse(entry.nextAttemptAt) > nowMs) { summary.skipped += 1; continue; }
    try {
      await publish(entry);
      entry.dispatchStatus = 'Sent';
      entry.sentAt = now;
      summary.sent += 1;
    } catch {
      entry.attempts += 1;
      if (entry.attempts >= maxAttempts) {
        entry.dispatchStatus = 'Dead';
        summary.dead += 1;
      } else {
        const backoff = BACKOFF_MS[Math.min(entry.attempts - 1, BACKOFF_MS.length - 1)];
        entry.nextAttemptAt = new Date(nowMs + backoff).toISOString();
        summary.retried += 1;
      }
    }
  }
  return summary;
}

// Domain-event → inbox projection. Returns the notification or null
// when the event has no inbox mapping.
export async function projectOutboxEvent(repos, entry, now = new Date().toISOString()) {
  const p = entry.payload ?? {};
  const rec = (shopId, title, body, kind = 'info') => recordNotification(repos, { shopId, title, body, kind, eventType: entry.eventType, entityId: entry.entityId }, now);
  switch (entry.eventType) {
    case 'review.published': {
      const stars = p.ratings?.Overall ?? p.overall ?? '';
      return rec(p.toShopId, 'New review received', `${p.fromShopId ?? 'A counterparty'} rated ★${stars}${p.comment ? ` — ${p.comment}` : ''}`, 'ok');
    }
    case 'order.created':
      return rec(p.supplierShopId, 'New order awaiting your response', `${p.id} needs acceptance by ${p.acceptByAt ?? ''}`, 'warn');
    case 'order.accepted':
      return rec(p.retailerShopId, 'Order accepted', `${p.id} was accepted by your supplier`, 'ok');
    case 'order.rejected':
      return rec(p.retailerShopId, 'Order rejected', `${p.id} was rejected${p.history?.at(-1)?.reason ? `: ${p.history.at(-1).reason}` : ''}`, 'warn');
    case 'order.dispatched':
      return rec(p.retailerShopId, 'Goods dispatched', `${p.orderId ?? p.id} is on its way`, 'ok');
    case 'order.receipt_confirmed':
      return rec(p.supplierShopId, 'Receipt confirmed', `Receipt ${p.id} recorded for ${p.orderId}`, 'ok');
    case 'order.cancelled':
      return rec(p.cancelledBy === 'Supplier' ? p.retailerShopId : p.supplierShopId, 'Order cancelled', `${p.id} was cancelled`, 'warn');
    case 'bid.submitted':
    case 'bid.edited': {
      const request = await repos.supplier.requests.getById(p.requestId);
      return request ? rec(request.retailerShopId, 'New bid received', `${p.supplierShopId} bid on ${p.requestId}`, 'ok') : null;
    }
    case 'payment.recorded':
      return rec(p.toShopId, 'Payment recorded', `₹${((p.amountPaise ?? 0) / 100).toFixed(2)} recorded — acknowledgement pending`, 'warn');
    case 'payment.acknowledged':
      return rec(p.fromShopId, 'Payment acknowledged', `₹${((p.amountPaise ?? 0) / 100).toFixed(2)} acknowledged`, 'ok');
    case 'payment.disputed':
      return rec(p.fromShopId, 'Payment disputed', `A payment was disputed: ${p.disputeReason ?? ''}`, 'warn');
    case 'request.published': {
      // Supplier fan-out happens in the dispatcher publish port (SNS
      // topic-per-party); inbox rows are per-recipient devices' concern.
      return null;
    }
    default:
      return null;
  }
}

// Dispatcher entry point used by the scheduler/Lambda in production:
// project into inbox, then mark sent (push publish injected by host).
export async function dispatchOutbox(stores, { publish, now = new Date().toISOString(), maxAttempts } = {}) {
  const repos = stores.repos;
  const projectAndPublish = async (entry) => {
    await projectOutboxEvent(repos, entry, now);
    if (publish) await publish(entry);
  };
  if (repos?.ops) {
    const entries = await repos.ops.outboxPending();
    const summary = await drainOutbox(entries, { maxAttempts, now, publish: projectAndPublish });
    for (const e of entries) {
      await repos.ops.outboxUpdate(e.id, {
        dispatchStatus: e.dispatchStatus, attempts: e.attempts ?? 0,
        nextAttemptAt: e.nextAttemptAt ?? null, sentAt: e.sentAt ?? null,
      });
    }
    return summary;
  }
  return drainOutbox(stores.outbox, { maxAttempts, now, publish: projectAndPublish });
}

export function requireShopNotificationAccess(principal, shopId, activeShopIds) {
  requirePrincipal(principal);
  const mine = (principal.shopIds ?? []).includes(shopId) || (activeShopIds ?? []).includes(shopId);
  if (!mine) throw errors.forbidden('Outside shop scope');
  return principal;
}
