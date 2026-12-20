// Supplier-side domain (T-090 discovery inputs, T-101 bidding, T-120
// dispatch) over in-memory skeleton stores. Request publication (T-100)
// and order selection (T-110) are retailer/shared tasks: this module
// consumes their records (seeded by tests today, Aurora rows later) and
// implements only the supplier-owned side. No inventory/stock is ever
// touched here — stock moves at receipt confirmation (T-121).
import { ApiError, errors, requireNotSuspended, requirePrincipal, requireRole, requireVerifiedShop } from './authz.mjs';
import { appendMovement } from './inventory.mjs';

export function createSupplierStore() {
  return {
    areas: new Map(),        // supplierShopId -> [{id,label,lat,lng,radiusKm}]
    availability: new Map(), // `${shopId}|${variantId}` -> declaration
    requests: new Map(),     // requestId -> procurement request (T-100 writer)
    bids: new Map(),         // bidId -> bid version record
    orders: new Map(),       // orderId -> order (T-110 writer)
    discrepancies: new Map(),// discrepancyId -> DeliveryDiscrepancy (T-122)
    locationGrants: new Map(), // orderId -> precise-location grant (FR-SHR-001)
    locationConsent: new Map(),// shopId -> bool (FR-SHR-002; default consent)
    sellingPrices: new Map(),  // `${shopId}|${variantId}` -> paise (T-043 price slice, FR-CAT-005)
    catalogue: new Map(),      // variantId -> {variantId,name,brand,category,aliases} (T-040 slice)
    stock: new Map(),          // `${shopId}|${variantId}` -> qty projection (T-121 writer)
    movements: [],             // append-only VerifiedReceipt/Adjustment movements
    seq: 0,
  };
}

// Supplier cancellation reasons seeded in admin_config (OD-13).
export const SUPPLIER_CANCEL_REASONS = ['Out of stock', 'Vehicle/delivery issue', 'Price changed', 'Duplicate order', 'Shop closed/unreachable', 'Other'];

// IDs come from the supplier repository (`repos.supplier.nextId`).

// ---------- geo helpers (T-090, SDD §15 haversine) ----------

export function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

function validatePoint(point, label = 'point') {
  if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lng)) {
    throw new ApiError(400, 'VALIDATION', `${label} with numeric lat/lng is required`);
  }
  if (point.lat < -90 || point.lat > 90 || point.lng < -180 || point.lng > 180) {
    throw new ApiError(400, 'VALIDATION', `${label} lat/lng out of range`);
  }
  return { lat: point.lat, lng: point.lng };
}

export function isPointEligible(areas, point) {
  const p = validatePoint(point);
  return (areas ?? []).some((a) => haversineKm(a, p) <= a.radiusKm);
}

// ---------- service areas (FR-DIS-002) ----------

function supplierShopOf(actor, shopId) {
  requireRole(actor, 'Supplier');
  const id = shopId ?? actor.shopIds?.[0];
  if (!id) throw new ApiError(400, 'VALIDATION', 'supplier shopId is required');
  if (!(actor.shopIds ?? []).includes(id)) throw errors.forbidden('Outside supplier shop scope');
  return id;
}

export async function upsertServiceArea(repos, { actor, area }, now = new Date().toISOString()) {
  const shopId = supplierShopOf(actor, area?.shopId);
  const p = validatePoint(area, 'service area centre');
  const radiusKm = area.radiusKm;
  if (!Number.isFinite(radiusKm) || radiusKm <= 0) throw new ApiError(400, 'VALIDATION', 'radiusKm must be positive');
  const list = await repos.supplier.areas.listByShop(shopId) ?? [];
  const id = area.id ?? repos.supplier.nextId('area');
  const record = { id, shopId, label: area.label ?? null, ...p, radiusKm, updatedAt: now };
  const idx = list.findIndex((a) => a.id === id);
  if (idx >= 0) list[idx] = record; else list.push(record);
  await repos.supplier.areas.setForShop(shopId, list);
  return record;
}

export async function listServiceAreas(repos, shopId) {
  return [...(await repos.supplier.areas.listByShop(shopId) ?? [])];
}

export async function removeServiceArea(repos, { actor, areaId }) {
  const shopId = supplierShopOf(actor, null);
  const list = await repos.supplier.areas.listByShop(shopId) ?? [];
  const next = list.filter((a) => a.id !== areaId);
  if (next.length === list.length) throw errors.notFound(`No service area ${areaId}`);
  await repos.supplier.areas.setForShop(shopId, next);
  return next;
}

// ---------- availability declarations (FR-DIS-004) ----------

export async function declareAvailability(repos, { actor, variantId, typicalQty, note }, now = new Date().toISOString()) {
  const shopId = supplierShopOf(actor, null);
  if (!variantId) throw new ApiError(400, 'VALIDATION', 'variantId is required');
  if (!Number.isInteger(typicalQty) || typicalQty < 0) throw new ApiError(400, 'VALIDATION', 'typicalQty must be a non-negative integer');
  const decl = { shopId, variantId, typicalQty, note: note ?? null, updatedAt: now };
  await repos.supplier.availability.set(decl);
  return decl;
}

export async function getAvailability(repos, shopId, variantId) {
  return await repos.supplier.availability.get(shopId, variantId) ?? null;
}

// Eligibility over all known supplier shops; unverified shops are never
// eligible when a verified set is supplied (BR-12 gate, FR-DIS-001).
export async function eligibleSupplierShops(repos, point, verifiedShopIds = null) {
  const out = [];
  for (const { shopId, areas } of await repos.supplier.areas.listAll()) {
    if (verifiedShopIds && !verifiedShopIds.has(shopId)) continue;
    if (isPointEligible(areas, point)) out.push(shopId);
  }
  return out;
}

// Supplier-side visibility half of T-100: Open, unexpired requests whose
// delivery point lies in this supplier's service area.
export async function visibleRequestsForSupplier(repos, { actor, now = new Date().toISOString() }) {
  const shopId = supplierShopOf(actor, null);
  const areas = await repos.supplier.areas.listByShop(shopId) ?? [];
  const t = Date.parse(now);
  return (await repos.supplier.requests.listAll()).filter((r) => {
    if (r.status !== 'Open') return false;
    if (Date.parse(r.closesAt) <= t) return false;
    return isPointEligible(areas, r.deliveryPoint);
  });
}

// ---------- bids (T-101, FR-BID-003/004/009/010) ----------

function validateBidItems(request, items) {
  if (!Array.isArray(items) || items.length === 0) throw new ApiError(400, 'VALIDATION', 'bid items are required');
  const wanted = new Map(request.items.map((i) => [i.variantId, i.qty]));
  return items.map((item) => {
    if (!wanted.has(item.variantId)) throw new ApiError(400, 'VALIDATION', `variant ${item.variantId} was not requested`);
    if (!Number.isInteger(item.availQty) || item.availQty < 0) throw new ApiError(400, 'VALIDATION', 'availQty must be a non-negative integer');
    if (!Number.isInteger(item.unitPaise) || item.unitPaise <= 0) throw new ApiError(400, 'VALIDATION', 'unitPaise must be a positive integer');
    // FR-BID-003: quantity > requested is allowed only if flagged; the
    // retailer caps committed quantity at selection (FR-BID-007).
    return { variantId: item.variantId, availQty: item.availQty, unitPaise: item.unitPaise, overRequested: item.availQty > wanted.get(item.variantId) };
  });
}

async function openRequestOrThrow(repos, requestId, now) {
  const request = await repos.supplier.requests.getById(requestId);
  if (!request) throw errors.notFound(`No procurement request ${requestId}`);
  if (request.status !== 'Open') throw errors.invalidTransition(request.status, 'Bids require an Open request');
  if (Date.parse(now) >= Date.parse(request.closesAt)) throw errors.invalidTransition('Open', 'Bid deadline has passed');
  return request;
}

async function guardBidActor(repos, actor, request) {
  requireRole(actor, 'Supplier');
  requireNotSuspended(actor);
  requireVerifiedShop(actor);
  const shopId = supplierShopOf(actor, null);
  if (!isPointEligible(await repos.supplier.areas.listByShop(shopId) ?? [], request.deliveryPoint)) {
    throw errors.forbidden('Outside service area: supplier is not eligible for this request');
  }
  return shopId;
}

export async function currentBidFor(repos, requestId, supplierShopId) {
  for (const b of await repos.supplier.bids.listAll()) {
    if (b.requestId === requestId && b.supplierShopId === supplierShopId && b.status === 'Current') return b;
  }
  return null;
}

export async function submitBid(repos, { actor, requestId, items, deliveryEstimateAt }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Supplier');
  const request = await openRequestOrThrow(repos, requestId, now);
  const shopId = await guardBidActor(repos, actor, request);
  if (await currentBidFor(repos, requestId, shopId)) throw errors.conflict('A current bid exists; use editBid to submit a new version');
  const bid = {
    id: repos.supplier.nextId('bid'),
    requestId,
    round: request.round ?? 1,
    supplierShopId: shopId,
    version: 1,
    status: 'Current',
    items: validateBidItems(request, items),
    deliveryEstimateAt: deliveryEstimateAt ?? null,
    validUntilAt: request.acceptByAt ?? null,
    submittedBy: actor.userId,
    createdAt: now,
  };
  await repos.supplier.bids.insert(bid);
  return bid;
}

export async function editBid(repos, { actor, requestId, items, deliveryEstimateAt }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Supplier');
  const request = await openRequestOrThrow(repos, requestId, now);
  const shopId = await guardBidActor(repos, actor, request);
  const current = await currentBidFor(repos, requestId, shopId);
  if (!current) throw errors.notFound('No current bid to edit');
  current.status = 'Superseded';
  await repos.supplier.bids.save(current);
  const bid = {
    id: repos.supplier.nextId('bid'),
    requestId,
    round: request.round ?? 1,
    supplierShopId: shopId,
    version: current.version + 1,
    status: 'Current',
    items: validateBidItems(request, items),
    deliveryEstimateAt: deliveryEstimateAt ?? current.deliveryEstimateAt,
    validUntilAt: request.acceptByAt ?? null,
    submittedBy: actor.userId,
    createdAt: now,
  };
  await repos.supplier.bids.insert(bid);
  return bid;
}

export async function withdrawBid(repos, { actor, bidId }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Supplier');
  const bid = await repos.supplier.bids.getById(bidId);
  if (!bid) throw errors.notFound(`No bid ${bidId}`);
  if (!(actor.shopIds ?? []).includes(bid.supplierShopId)) throw errors.forbidden('Bid belongs to another supplier');
  if (bid.status !== 'Current') throw errors.invalidTransition(bid.status, 'Only a Current bid can be withdrawn');
  bid.status = 'Withdrawn';
  bid.withdrawnAt = now;
  return repos.supplier.bids.save(bid);
}

export async function listBidsForRequest(repos, requestId) {
  return (await repos.supplier.bids.listAll()).filter((b) => b.requestId === requestId);
}

// ---------- dispatch (T-120, FR-ORD-006/DEL-001/010) ----------

export async function markDispatch(repos, { actor, orderId, loads, delayNote, personnelRef }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Supplier');
  requireNotSuspended(actor);
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  if (!(actor.shopIds ?? []).includes(order.supplierShopId)) throw errors.forbidden('Order belongs to another supplier');
  if (!['Accepted', 'PartiallyDispatched', 'Dispatched', 'PartiallyReceived'].includes(order.status)) {
    throw errors.invalidTransition(order.status, 'Dispatch requires an Accepted order');
  }
  normalizeOrder(order);
  if (!Array.isArray(loads) || loads.length === 0) throw new ApiError(400, 'VALIDATION', 'dispatch loads are required');
  // Validate everything before applying (no partial writes on bad input).
  const planned = new Map();
  for (const load of loads) {
    const item = order.items.find((i) => i.variantId === load.variantId);
    if (!item) throw new ApiError(400, 'VALIDATION', `variant ${load.variantId} is not on this order`);
    if (!Number.isInteger(load.qty) || load.qty <= 0) throw new ApiError(400, 'VALIDATION', 'load qty must be a positive integer');
    const total = (planned.get(load.variantId) ?? 0) + load.qty;
    if (item.dispatchedQty + total > item.committedQty) {
      throw errors.conflict(`Dispatch exceeds committed quantity for ${load.variantId}`);
    }
    planned.set(load.variantId, total);
  }
  for (const [variantId, qty] of planned) {
    order.items.find((i) => i.variantId === variantId).dispatchedQty += qty;
  }
  const record = { at: now, loads: loads.map((l) => ({ variantId: l.variantId, qty: l.qty })), delayNote: delayNote ?? null, personnelRef: personnelRef ?? null };
  order.dispatches.push(record);
  if (delayNote) order.delayNotes.push({ at: now, note: delayNote });
  refreshOrderStatus(order, actor.userId, now);
  order.updatedAt = now;
  await repos.supplier.orders.save(order);
  return { orderId: order.id, status: order.status, dispatch: record };
}

// ---------- order bookkeeping helpers (FR-ORD-003/007) ----------

function normalizeOrder(order) {
  order.items = order.items.map((i) => ({
    dispatchedQty: 0, receivedQty: 0, cancelledQty: 0, ...i,
  }));
  order.dispatches ??= [];
  order.delayNotes ??= [];
  order.receipts ??= [];
  order.adjustments ??= [];
  order.history ??= [];
  return order;
}

function transitionOrder(order, to, actorId, now, reason = null) {
  const from = order.status;
  if (from === to) return;
  order.history.push({ from, to, actor: actorId, at: now, reason });
  order.status = to;
}

const TERMINAL_ORDER_STATUSES = ['Fulfilled', 'Cancelled', 'Rejected by Supplier', 'Expired (No Response)'];

function refreshOrderStatus(order, actorId, now) {
  if (TERMINAL_ORDER_STATUSES.includes(order.status)) return;
  const outstanding = order.items.map((i) => i.committedQty - i.receivedQty - i.cancelledQty);
  const receivedTotal = order.items.reduce((s, i) => s + i.receivedQty, 0);
  if (outstanding.every((q) => q <= 0)) {
    transitionOrder(order, receivedTotal > 0 ? 'Fulfilled' : 'Cancelled', actorId, now, 'outstanding_closed');
    return;
  }
  if (receivedTotal > 0) {
    transitionOrder(order, 'PartiallyReceived', actorId, now, 'receipt_recorded');
    return;
  }
  const dispatchedTotal = order.items.reduce((s, i) => s + i.dispatchedQty, 0);
  if (dispatchedTotal > 0) {
    const fully = order.items.every((i) => i.dispatchedQty >= i.committedQty - i.cancelledQty);
    transitionOrder(order, fully ? 'Dispatched' : 'PartiallyDispatched', actorId, now, 'dispatch_recorded');
  }
}

export function outstandingForOrder(order) {
  normalizeOrder(order);
  return order.items.map((i) => ({
    variantId: i.variantId,
    committedQty: i.committedQty,
    dispatchedQty: i.dispatchedQty,
    receivedQty: i.receivedQty,
    cancelledQty: i.cancelledQty,
    outstandingQty: i.committedQty - i.receivedQty - i.cancelledQty,
  }));
}

async function pushPayableAdjustment(repos, order, { kind, amountPaise, reason, actorShopId }, now) {
  const entry = { id: repos.supplier.nextId('adj'), orderId: order.id, kind, amountPaise, reason: reason ?? null, actorShopId, at: now };
  order.adjustments.push(entry);
  return entry;
}

export async function getStockQty(repos, shopId, variantId) {
  return repos.inventory.getProjection(shopId, variantId);
}

// ---------- procurement requests (T-100, FR-BID-001/002/004/008) ----------

function retailerShopOf(actor, shopId) {
  requireRole(actor, 'Retailer');
  const id = shopId ?? actor.shopIds?.[0];
  if (!id) throw new ApiError(400, 'VALIDATION', 'retailer shopId is required');
  if (!(actor.shopIds ?? []).includes(id)) throw errors.forbidden('Outside retailer shop scope');
  return id;
}

function transitionRequest(request, to, actorId, now, reason = null) {
  const from = request.status;
  request.status = to;
  request.history.push({ from, to, actor: actorId, at: now, reason });
}

export function effectiveRequestStatus(request, now) {
  if (request.status === 'Open' && Date.parse(now) >= Date.parse(request.closesAt)) return 'Closed';
  return request.status;
}

async function requestForRetailer(repos, actor, requestId) {
  requirePrincipal(actor);
  requireRole(actor, 'Retailer');
  const request = await repos.supplier.requests.getById(requestId);
  if (!request) throw errors.notFound(`No procurement request ${requestId}`);
  if (request.retailerShopId !== actor.shopIds?.[0] && !(actor.shopIds ?? []).includes(request.retailerShopId)) {
    throw errors.forbidden('Request belongs to another retailer');
  }
  return request;
}

export async function createProcurementRequest(repos, { actor, items, deliveryPoint, preciseLocation, closesAt, acceptByAt, title, originRequestId }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Retailer');
  requireNotSuspended(actor);
  requireVerifiedShop(actor);
  const shopId = retailerShopOf(actor, null);
  if (!Array.isArray(items) || items.length === 0) throw new ApiError(400, 'VALIDATION', 'request items are required');
  const merged = new Map();
  for (const item of items) {
    if (!item?.variantId) throw new ApiError(400, 'VALIDATION', 'each item needs a variantId');
    if (!Number.isInteger(item.qty) || item.qty <= 0) throw new ApiError(400, 'VALIDATION', 'item qty must be a positive integer');
    merged.set(item.variantId, (merged.get(item.variantId) ?? 0) + item.qty);
  }
  // FR-CAT-007: shop-local provisional items cannot be published for bids.
  for (const variantId of merged.keys()) {
    const seeded = await repos.supplier.catalogueSeed.get(variantId);
    if (seeded?.provisional) throw new ApiError(400, 'VALIDATION', `variant ${variantId} is a provisional shop-local item and cannot be bid on until mapped to the catalogue`);
  }
  const point = validatePoint(deliveryPoint, 'delivery point');
  const precise = preciseLocation ? validatePoint(preciseLocation, 'precise location') : null;
  if (!closesAt || Number.isNaN(Date.parse(closesAt))) throw new ApiError(400, 'VALIDATION', 'closesAt is required');
  if (Date.parse(closesAt) <= Date.parse(now)) throw new ApiError(400, 'VALIDATION', 'closesAt must be in the future');
  const request = {
    id: repos.supplier.nextId('req'),
    retailerShopId: shopId,
    title: title ?? null,
    items: [...merged].map(([variantId, qty]) => ({ variantId, qty })),
    deliveryPoint: point,
    preciseLocation: precise,
    closesAt,
    acceptByAt: acceptByAt ?? null,
    status: 'Draft',
    round: 1,
    originRequestId: originRequestId ?? null,
    createdAt: now,
    createdBy: actor.userId,
    history: [{ from: null, to: 'Draft', actor: actor.userId, at: now, reason: null }],
  };
  await repos.supplier.requests.insert(request);
  return request;
}

export async function publishRequest(repos, { actor, requestId }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  if (request.status !== 'Draft') throw errors.invalidTransition(request.status, 'Only a Draft request can be published');
  if (Date.parse(request.closesAt) <= Date.parse(now)) throw new ApiError(400, 'VALIDATION', 'closesAt has passed; extend the round before publishing');
  transitionRequest(request, 'Open', actor.userId, now, 'published');
  return repos.supplier.requests.save(request);
}

export async function closeRequest(repos, { actor, requestId }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  if (effectiveRequestStatus(request, now) !== 'Open') throw errors.invalidTransition(request.status, 'Only an Open round can be closed early');
  transitionRequest(request, 'Closed', actor.userId, now, 'early_close');
  return repos.supplier.requests.save(request);
}

async function ordersForRequest(repos, requestId) {
  return (await repos.supplier.orders.listAll()).filter((o) => o.requestId === requestId);
}

export async function cancelRequest(repos, { actor, requestId }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  if ((await ordersForRequest(repos, requestId)).some((o) => !TERMINAL_ORDER_STATUSES.includes(o.status))) {
    throw errors.conflict('Live orders exist for this request; cancel the order instead');
  }
  if (request.status === 'Cancelled') throw errors.invalidTransition('Cancelled', 'Request is already cancelled');
  transitionRequest(request, 'Cancelled', actor.userId, now, 'retailer_cancelled_round');
  return repos.supplier.requests.save(request);
}

export async function rebidRequest(repos, { actor, requestId, closesAt }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  if (effectiveRequestStatus(request, now) !== 'Closed') throw errors.invalidTransition(request.status, 'Rebid requires a closed round');
  if ((await ordersForRequest(repos, requestId)).length > 0) throw errors.conflict('Orders already exist for this request; rebid is unavailable');
  if (!closesAt || Date.parse(closesAt) <= Date.parse(now)) throw new ApiError(400, 'VALIDATION', 'a future closesAt is required for the new round');
  for (const bid of await repos.supplier.bids.listAll()) {
    if (bid.requestId === requestId && bid.status === 'Current') { bid.status = 'Superseded'; await repos.supplier.bids.save(bid); }
  }
  request.round += 1;
  request.closesAt = closesAt;
  transitionRequest(request, 'Open', actor.userId, now, `rebid_round_${request.round}`);
  return repos.supplier.requests.save(request);
}

export async function createFollowUpRequest(repos, { actor, requestId, bidId, closesAt }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  const bid = await repos.supplier.bids.getById(bidId);
  if (!bid || bid.requestId !== requestId) throw errors.notFound(`No bid ${bidId} on this request`);
  const remainder = request.items
    .map((item) => {
      const avail = bid.items.find((b) => b.variantId === item.variantId)?.availQty ?? 0;
      return { variantId: item.variantId, qty: Math.max(0, item.qty - avail) };
    })
    .filter((i) => i.qty > 0);
  if (remainder.length === 0) throw new ApiError(400, 'VALIDATION', 'No remainder quantity for a follow-up request');
  return await createProcurementRequest(repos, {
    actor, items: remainder, deliveryPoint: request.deliveryPoint,
    preciseLocation: request.preciseLocation, closesAt, acceptByAt: request.acceptByAt,
    title: request.title, originRequestId: request.id,
  }, now);
}

export async function setSellingPrice(repos, { actor, variantId, unitPaise }) {
  const shopId = retailerShopOf(actor, null);
  if (!variantId) throw new ApiError(400, 'VALIDATION', 'variantId is required');
  if (!Number.isInteger(unitPaise) || unitPaise <= 0) throw new ApiError(400, 'VALIDATION', 'unitPaise must be a positive integer');
  await repos.supplier.sellingPrices.set(shopId, variantId, unitPaise);
  return { shopId, variantId, unitPaise };
}

export async function getSellingPrice(repos, shopId, variantId) {
  return await repos.supplier.sellingPrices.get(shopId, variantId) ?? null;
}

// ---------- bid cards (T-102, FR-BID-006/007, BR-10) ----------

const round2 = (n) => Math.round(n * 100) / 100;

export async function listBidCards(repos, { actor, requestId, reputationBySupplier = new Map() }, now = new Date().toISOString()) {
  const request = await requestForRetailer(repos, actor, requestId);
  const bids = (await repos.supplier.bids.listAll())
    .filter((b) => b.requestId === requestId && (b.status === 'Current' || b.status === 'Selected'));
  const cards = [];
  for (const bid of bids) {
    const items = [];
    for (const reqItem of request.items) {
      const bidItem = bid.items.find((b) => b.variantId === reqItem.variantId) ?? null;
      const availableQty = bidItem?.availQty ?? 0;
      const unitPaise = bidItem?.unitPaise ?? null;
      const sellingPricePaise = await getSellingPrice(repos, request.retailerShopId, reqItem.variantId);
      const marginPerPiecePaise = sellingPricePaise !== null && unitPaise !== null ? sellingPricePaise - unitPaise : null;
      items.push({
        variantId: reqItem.variantId,
        requestedQty: reqItem.qty,
        availableQty,
        shortfallQty: Math.max(0, reqItem.qty - availableQty),
        overRequested: availableQty > reqItem.qty,
        unavailable: bidItem === null,
        unitPaise,
        lineTotalPaise: unitPaise !== null ? availableQty * unitPaise : null,
        sellingPricePaise,
        sellingPriceConfigured: sellingPricePaise !== null,
        marginPerPiecePaise,
        grossMarginPct: marginPerPiecePaise !== null && sellingPricePaise > 0 ? round2((marginPerPiecePaise / sellingPricePaise) * 100) : null,
        markupPct: marginPerPiecePaise !== null && unitPaise > 0 ? round2((marginPerPiecePaise / unitPaise) * 100) : null,
      });
    }
    const anyMargin = items.some((i) => i.marginPerPiecePaise !== null);
    const reputation = reputationBySupplier.get(bid.supplierShopId) ?? null;
    let supplierName = null;
    try { supplierName = (await repos.shops?.getById?.(bid.supplierShopId))?.name ?? null; } catch { supplierName = null; }
    cards.push({
      bidId: bid.id,
      version: bid.version,
      round: bid.round ?? 1,
      supplierShopId: bid.supplierShopId,
      supplierName,
      bidStatus: bid.status,
      items,
      unavailableVariants: items.filter((i) => i.unavailable).map((i) => i.variantId),
      totalAvailableQty: items.reduce((s, i) => s + i.availableQty, 0),
      totalShortfallQty: items.reduce((s, i) => s + i.shortfallQty, 0),
      bidTotalPaise: items.reduce((s, i) => s + (i.lineTotalPaise ?? 0), 0),
      deliveryEstimateAt: bid.deliveryEstimateAt,
      marginLabel: anyMargin ? 'Estimated margin (not guaranteed profit)' : null,
      rating: reputation && reputation.publishedReviewCount > 0
        ? { avgOverall: reputation.avgOverall, publishedReviewCount: reputation.publishedReviewCount }
        : null,
      ratingsAvailable: Boolean(reputation && reputation.publishedReviewCount > 0),
      facts: reputation?.facts ?? null,
    });
  }
  return { requestId, requestStatus: effectiveRequestStatus(request, now), round: request.round, cards };
}

// ---------- order selection & acceptance (T-110, FR-ORD-001/002/003) ----------

export async function selectBid(repos, { actor, requestId, bidId, mode = 'full', acceptByAt, consentToSplit }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Retailer');
  requireNotSuspended(actor);
  requireVerifiedShop(actor);
  const request = await requestForRetailer(repos, actor, requestId);
  if (effectiveRequestStatus(request, now) !== 'Closed') {
    throw errors.invalidTransition(request.status, 'Selection requires a closed bidding round');
  }
  const bid = await repos.supplier.bids.getById(bidId);
  if (!bid || bid.requestId !== requestId) throw errors.notFound(`No bid ${bidId} on this request`);
  if (bid.status !== 'Current') throw errors.invalidTransition(bid.status, 'Only a Current bid can be selected');
  if ((bid.round ?? 1) !== request.round) throw errors.invalidTransition('Superseded', 'Bid belongs to a prior round');
  // FR-BID-007/BR-10b: splitting one request across suppliers needs explicit consent.
  const liveSibling = (await ordersForRequest(repos, requestId)).some(
    (o) => o.supplierShopId !== bid.supplierShopId && !TERMINAL_ORDER_STATUSES.includes(o.status),
  );
  if (liveSibling && consentToSplit !== true) {
    throw errors.conflict('A live order from another supplier exists for this request; split fulfilment requires explicit consent');
  }
  const items = [];
  const unfulfilled = [];
  for (const reqItem of request.items) {
    const bidItem = bid.items.find((b) => b.variantId === reqItem.variantId) ?? null;
    const avail = bidItem?.availQty ?? 0;
    if (mode === 'full' && avail < reqItem.qty) {
      throw new ApiError(400, 'VALIDATION', `Shortfall on ${reqItem.variantId}: available ${avail} < requested ${reqItem.qty}; use accept-available`);
    }
    const committedQty = Math.min(avail, reqItem.qty);
    const shortfallQty = reqItem.qty - committedQty;
    if (shortfallQty > 0) unfulfilled.push({ variantId: reqItem.variantId, qty: shortfallQty });
    if (committedQty > 0) {
      items.push({
        variantId: reqItem.variantId, committedQty, requestedQty: reqItem.qty, shortfallQty,
        unitPaise: bidItem.unitPaise, dispatchedQty: 0, receivedQty: 0, cancelledQty: 0,
      });
    }
  }
  if (items.length === 0) throw new ApiError(400, 'VALIDATION', 'Selected bid commits no quantity');
  // OD-12 default: acceptance deadline 2 h after selection.
  const acceptBy = acceptByAt ?? request.acceptByAt ?? new Date(Date.parse(now) + 2 * 3600 * 1000).toISOString();
  if (Date.parse(acceptBy) <= Date.parse(now)) throw new ApiError(400, 'VALIDATION', 'acceptance deadline must be in the future');
  const order = {
    id: repos.supplier.nextId('ord'),
    requestId,
    round: request.round,
    bidId,
    retailerShopId: request.retailerShopId,
    supplierShopId: bid.supplierShopId,
    status: 'Pending Supplier Acceptance',
    items,
    unfulfilledItems: unfulfilled,
    deliveryPoint: request.deliveryPoint,
    preciseLocation: request.preciseLocation,
    deliveryEstimateAt: bid.deliveryEstimateAt,
    acceptByAt: acceptBy,
    basisPaise: items.reduce((s, i) => s + i.committedQty * i.unitPaise, 0),
    adjustments: [],
    dispatches: [],
    delayNotes: [],
    receipts: [],
    history: [{ from: null, to: 'Pending Supplier Acceptance', actor: actor.userId, at: now, reason: null }],
    cancelledBy: null,
    cancelReason: null,
    createdAt: now,
    updatedAt: now,
  };
  bid.status = 'Selected';
  await repos.supplier.bids.save(bid);
  await repos.supplier.orders.insert(order);
  return order;
}

async function orderForSupplier(repos, actor, orderId) {
  requirePrincipal(actor);
  requireRole(actor, 'Supplier');
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  normalizeOrder(order);
  if (!(actor.shopIds ?? []).includes(order.supplierShopId)) throw errors.forbidden('Order belongs to another supplier');
  return order;
}

async function orderForParty(repos, actor, orderId) {
  requirePrincipal(actor);
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  normalizeOrder(order);
  if (!(actor.shopIds ?? []).includes(order.retailerShopId) && !(actor.shopIds ?? []).includes(order.supplierShopId)) {
    throw errors.forbidden('Order belongs to another party');
  }
  return order;
}

async function expireOrderNow(repos, order, now) {
  transitionOrder(order, 'Expired (No Response)', 'System', now, 'acceptance_deadline_lapsed');
  const bid = await repos.supplier.bids.getById(order.bidId);
  if (bid && bid.status === 'Selected') { bid.status = 'Superseded'; await repos.supplier.bids.save(bid); }
  await expireLocationGrant(repos, order.id, now);
  await repos.supplier.orders.save(order);
}

export async function respondToOrder(repos, { actor, orderId, action, reason }, now = new Date().toISOString()) {
  const order = await orderForSupplier(repos, actor, orderId);
  if (order.status !== 'Pending Supplier Acceptance') throw errors.invalidTransition(order.status, 'Order is not awaiting acceptance');
  if (Date.parse(now) > Date.parse(order.acceptByAt)) {
    await expireOrderNow(repos, order, now);
    throw errors.invalidTransition('Expired (No Response)', 'Acceptance deadline has passed');
  }
  if (action === 'accept') {
    requireNotSuspended(actor);
    transitionOrder(order, 'Accepted', actor.userId, now, 'supplier_accepted');
    await repos.supplier.orders.save(order);
    await mintLocationGrant(repos, order, now);
    return order;
  }
  if (action === 'reject') {
    if (!reason?.trim()) throw new ApiError(400, 'VALIDATION', 'A rejection reason is required');
    transitionOrder(order, 'Rejected by Supplier', actor.userId, now, reason);
    const bid = await repos.supplier.bids.getById(order.bidId);
    if (bid && bid.status === 'Selected') { bid.status = 'Superseded'; await repos.supplier.bids.save(bid); }
    return repos.supplier.orders.save(order);
  }
  throw new ApiError(400, 'VALIDATION', "action must be 'accept' or 'reject'");
}

export async function expireOrders(repos, now = new Date().toISOString()) {
  const expired = [];
  for (const order of await repos.supplier.orders.listAll()) {
    normalizeOrder(order);
    if (order.status === 'Pending Supplier Acceptance' && Date.parse(now) > Date.parse(order.acceptByAt)) {
      await expireOrderNow(repos, order, now);
      expired.push(order.id);
    }
  }
  return expired;
}

// ---------- delivery-location sharing (T-151, FR-SHR-001/002) ----------

export async function locationConsentFor(repos, shopId) {
  return await repos.supplier.consent.get(shopId) ?? true;
}

export async function setLocationConsent(repos, { actor, shopId, consent }) {
  retailerShopOf(actor, shopId);
  if (typeof consent !== 'boolean') throw new ApiError(400, 'VALIDATION', 'consent must be boolean');
  await repos.supplier.consent.set(shopId ?? actor.shopIds[0], consent);
  return { shopId: shopId ?? actor.shopIds[0], consent };
}

async function mintLocationGrant(repos, order, now) {
  const consent = await locationConsentFor(repos, order.retailerShopId);
  const precise = consent && order.preciseLocation ? order.preciseLocation : order.deliveryPoint;
  const grant = {
    orderId: order.id,
    retailerShopId: order.retailerShopId,
    supplierShopId: order.supplierShopId,
    location: precise,
    precision: consent && order.preciseLocation ? 'precise' : 'area',
    status: 'Active',
    grantedAt: now,
  };
  await repos.supplier.locationGrants.set(grant);
  return grant;
}

async function expireLocationGrant(repos, orderId, now) {
  const grant = await repos.supplier.locationGrants.get(orderId);
  if (grant && grant.status === 'Active') {
    grant.status = 'Expired';
    grant.expiredAt = now;
    await repos.supplier.locationGrants.set(grant);
  }
}

export async function getPreciseLocationForOrder(repos, { actor, orderId }) {
  const order = await orderForParty(repos, actor, orderId);
  if ((actor.shopIds ?? []).includes(order.retailerShopId)) {
    const consent = await locationConsentFor(repos, order.retailerShopId);
    return {
      orderId, access: 'owner',
      location: consent && order.preciseLocation ? order.preciseLocation : order.deliveryPoint,
      precision: consent && order.preciseLocation ? 'precise' : 'area',
    };
  }
  const grant = await repos.supplier.locationGrants.get(orderId);
  if (!grant || grant.status !== 'Active') throw errors.forbidden('Precise location is shared only with the selected supplier after acceptance');
  return { orderId, access: 'grantee', location: grant.location, precision: grant.precision };
}

export async function revokeLocationGrant(repos, { actor, orderId }, now = new Date().toISOString()) {
  const order = await orderForParty(repos, actor, orderId);
  if (!(actor.shopIds ?? []).includes(order.retailerShopId)) throw errors.forbidden('Only the retailer can revoke location sharing');
  const grant = await repos.supplier.locationGrants.get(orderId);
  if (!grant) throw errors.notFound(`No location grant for order ${orderId}`);
  if (grant.status !== 'Active') throw errors.invalidTransition(grant.status, 'Grant is not active');
  grant.status = 'Revoked';
  grant.revokedAt = now;
  return repos.supplier.locationGrants.set(grant);
}

export async function expireLocationGrants(repos, now = new Date().toISOString()) {
  const expired = [];
  for (const grant of await repos.supplier.locationGrants.listAll()) {
    if (grant.status !== 'Active') continue;
    const order = await repos.supplier.orders.getById(grant.orderId);
    if (order && TERMINAL_ORDER_STATUSES.includes(order.status)) {
      await expireLocationGrant(repos, grant.orderId, now);
      expired.push(grant.orderId);
    }
  }
  return expired;
}

// ---------- cancellations (T-111, FR-ORD-004/005/007, FR-DEL-008) ----------

export async function cancelOrder(repos, { actor, orderId, reason }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireNotSuspended(actor);
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  normalizeOrder(order);
  const isRetailer = (actor.shopIds ?? []).includes(order.retailerShopId);
  const isSupplier = (actor.shopIds ?? []).includes(order.supplierShopId);
  if (!isRetailer && !isSupplier) throw errors.forbidden('Order belongs to another party');
  if (TERMINAL_ORDER_STATUSES.includes(order.status)) throw errors.invalidTransition(order.status, 'Order is already closed');
  const side = isRetailer ? 'Retailer' : 'Supplier';
  if (actor.role && actor.role !== side) throw errors.forbidden(`Order cancellation requires the ${side} party`);

  const outstanding = order.items.map((i) => i.committedQty - i.receivedQty - i.cancelledQty);
  if (outstanding.every((q) => q <= 0)) throw errors.invalidTransition(order.status, 'Nothing outstanding to cancel');

  if (side === 'Supplier') {
    if (!['Accepted', 'PartiallyDispatched', 'Dispatched', 'PartiallyReceived'].includes(order.status)) {
      throw errors.invalidTransition(order.status, 'Supplier cancellation requires an Accepted order');
    }
    if (!reason?.trim()) throw new ApiError(400, 'VALIDATION', 'A cancellation reason is required');
    if (!SUPPLIER_CANCEL_REASONS.includes(reason)) {
      throw new ApiError(400, 'VALIDATION', `Reason must be one of: ${SUPPLIER_CANCEL_REASONS.join(', ')}`);
    }
  } else if (order.status !== 'Pending Supplier Acceptance' && !reason?.trim()) {
    // Retailer post-acceptance cancellation needs a reason (FR-ORD-004);
    // pre-acceptance cancellation is free-form.
    throw new ApiError(400, 'VALIDATION', 'A cancellation reason is required after acceptance');
  }

  const preAcceptance = order.status === 'Pending Supplier Acceptance';
  let adjustmentPaise = 0;
  order.items.forEach((item, idx) => {
    const rem = outstanding[idx];
    item.cancelledQty += rem;
    adjustmentPaise -= rem * item.unitPaise;
  });
  if (adjustmentPaise !== 0) {
    await pushPayableAdjustment(repos, order, { kind: 'remainder_cancellation', amountPaise: adjustmentPaise, reason: reason ?? null, actorShopId: side === 'Retailer' ? order.retailerShopId : order.supplierShopId }, now);
  }
  order.cancelledBy = side;
  order.cancelReason = reason ?? null;
  order.history.push({ from: order.status, to: order.status, actor: actor.userId, at: now, reason: `cancelled_by_${side.toLowerCase()}${reason ? `: ${reason}` : ''}` });
  if (preAcceptance) {
    const bid = await repos.supplier.bids.getById(order.bidId);
    if (bid && bid.status === 'Selected') { bid.status = 'Superseded'; await repos.supplier.bids.save(bid); }
  }
  order.updatedAt = now;
  refreshOrderStatus(order, actor.userId, now);
  return repos.supplier.orders.save(order);
}

// ---------- receipt confirmation (T-121, FR-DEL-003/004/005) ----------

export function fullReceiptLines(order) {
  normalizeOrder(order);
  return order.items
    .map((i) => ({ variantId: i.variantId, receivedQty: i.dispatchedQty - i.receivedQty }))
    .filter((l) => l.receivedQty > 0);
}

export async function confirmReceipt(repos, { actor, orderId, lines }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Retailer');
  requireNotSuspended(actor);
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  normalizeOrder(order);
  if (!(actor.shopIds ?? []).includes(order.retailerShopId)) throw errors.forbidden('Receipt is for another retailer');
  if (!['PartiallyDispatched', 'Dispatched', 'Accepted', 'PartiallyReceived'].includes(order.status)) {
    throw errors.invalidTransition(order.status, 'Receipt requires dispatched goods');
  }
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'VALIDATION', 'receipt lines are required');
  // Validate everything before applying (atomic commit, FR-DEL-005).
  const planned = new Map();
  for (const line of lines) {
    const item = order.items.find((i) => i.variantId === line.variantId);
    if (!item) throw new ApiError(400, 'VALIDATION', `variant ${line.variantId} is not on this order`);
    if (!Number.isInteger(line.receivedQty) || line.receivedQty < 0) throw new ApiError(400, 'VALIDATION', 'receivedQty must be a non-negative integer');
    if (line.damagedQty !== undefined && (!Number.isInteger(line.damagedQty) || line.damagedQty < 0)) {
      throw new ApiError(400, 'VALIDATION', 'damagedQty must be a non-negative integer');
    }
    const cum = planned.get(line.variantId) ?? 0;
    const newReceived = item.receivedQty + cum + line.receivedQty;
    const cap = item.committedQty - item.cancelledQty;
    if (newReceived > item.dispatchedQty && line.extra !== true) {
      throw new ApiError(400, 'VALIDATION', `received quantity exceeds dispatched for ${line.variantId}; use the extra-quantity flag`);
    }
    if (newReceived > cap && line.extra !== true) {
      throw new ApiError(400, 'VALIDATION', `received quantity exceeds committed for ${line.variantId}`);
    }
    planned.set(line.variantId, cum + line.receivedQty);
  }
  const receipt = {
    id: repos.supplier.nextId('rcpt'),
    orderId: order.id,
    retailerShopId: order.retailerShopId,
    lines: lines.map((l) => {
      const item = order.items.find((i) => i.variantId === l.variantId);
      const extraQty = Math.max(0, item.receivedQty + (planned.get(l.variantId) ?? 0) - item.dispatchedQty);
      return {
        variantId: l.variantId, receivedQty: l.receivedQty, damagedQty: l.damagedQty ?? 0,
        extraQty, extra: l.extra === true, note: l.note ?? null,
      };
    }),
    recordedBy: actor.userId,
    at: now,
  };
  for (const line of receipt.lines) {
    const item = order.items.find((i) => i.variantId === line.variantId);
    item.receivedQty += line.receivedQty;
    if (line.receivedQty > 0) {
      const movement = await appendMovement(repos.inventory, {
        shopId: order.retailerShopId, variantId: line.variantId, delta: line.receivedQty,
        type: 'VerifiedReceipt', source: 'DeliveryReceipt', actor: actor.userId, orderId: order.id,
      }, now);
      line.movementId = movement.id;
    }
  }
  order.receipts.push(receipt);
  // Agreed replacements (FR-DEL-007) are fulfilled by a verified receipt.
  for (const d of await repos.supplier.discrepancies.listAll()) {
    if (d.orderId === order.id && d.status === 'Resolved' && d.resolution?.remedyType === 'replace' && d.resolution?.remedyState === 'awaiting_receipt') {
      d.resolution.remedyState = 'fulfilled';
      d.resolution.replacementReceiptId = receipt.id;
      await repos.supplier.discrepancies.save(d);
    }
  }
  order.updatedAt = now;
  refreshOrderStatus(order, actor.userId, now);
  await repos.supplier.orders.save(order);
  return receipt;
}

// ---------- discrepancies (T-122, FR-DEL-006/007/008, BR-14) ----------

export const DISCREPANCY_TYPES = ['Missing', 'Damaged', 'Incorrect'];
export const DISCREPANCY_REMEDIES = ['replace', 'credit', 'accept_return', 'no_remedy'];

async function discrepancyForParty(repos, actor, discrepancyId) {
  requirePrincipal(actor);
  const d = await repos.supplier.discrepancies.getById(discrepancyId);
  if (!d) throw errors.notFound(`No discrepancy ${discrepancyId}`);
  const order = await repos.supplier.orders.getById(d.orderId);
  if (order) normalizeOrder(order);
  const shops = order ? [order.retailerShopId, order.supplierShopId] : [];
  if (!(actor.shopIds ?? []).some((s) => shops.includes(s))) throw errors.forbidden('Discrepancy belongs to another order');
  return { discrepancy: d, order };
}

export async function reportDiscrepancy(repos, { actor, orderId, variantId, type, expectedQty, actualQty, comment, photoRefs }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  requireRole(actor, 'Retailer');
  requireNotSuspended(actor);
  const order = await repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  normalizeOrder(order);
  if (!(actor.shopIds ?? []).includes(order.retailerShopId)) throw errors.forbidden('Discrepancies are reported by the order retailer');
  if (!order.receipts || order.receipts.length === 0) throw new ApiError(400, 'VALIDATION', 'A verified receipt must exist before reporting a discrepancy');
  if (!DISCREPANCY_TYPES.includes(type)) throw new ApiError(400, 'VALIDATION', `type must be one of: ${DISCREPANCY_TYPES.join(', ')}`);
  if (!order.items.some((i) => i.variantId === variantId)) throw new ApiError(400, 'VALIDATION', `variant ${variantId} is not on this order`);
  if (!Number.isInteger(expectedQty) || expectedQty <= 0) throw new ApiError(400, 'VALIDATION', 'expectedQty must be a positive integer');
  if (actualQty !== undefined && actualQty !== null && (!Number.isInteger(actualQty) || actualQty < 0)) {
    throw new ApiError(400, 'VALIDATION', 'actualQty must be a non-negative integer');
  }
  const d = {
    id: repos.supplier.nextId('disc'),
    orderId,
    receiptId: order.receipts[order.receipts.length - 1].id,
    retailerShopId: order.retailerShopId,
    supplierShopId: order.supplierShopId,
    variantId,
    type,
    expectedQty,
    actualQty: actualQty ?? null,
    comment: comment ?? null,
    photoRefs: Array.isArray(photoRefs) ? [...photoRefs] : [],
    status: 'Open',
    response: null,
    resolution: null,
    reportedBy: actor.userId,
    createdAt: now,
    history: [{ from: null, to: 'Open', actor: actor.userId, at: now, reason: null }],
  };
  await repos.supplier.discrepancies.insert(d);
  return d;
}

export async function respondDiscrepancy(repos, { actor, discrepancyId, response, proposedRemedy }, now = new Date().toISOString()) {
  const actorShop = supplierShopOf(actor, null);
  const { discrepancy: d, order } = await discrepancyForParty(repos, { ...actor, userId: actor.userId, shopIds: actor.shopIds }, discrepancyId);
  if (order.supplierShopId !== actorShop) throw errors.forbidden('Only the order supplier responds');
  if (d.status !== 'Open') throw errors.invalidTransition(d.status, 'Only an Open discrepancy can be responded to');
  if (!response?.trim()) throw new ApiError(400, 'VALIDATION', 'A response is required');
  d.response = { by: actor.userId, at: now, text: response, proposedRemedy: proposedRemedy ?? null };
  d.status = 'Responded';
  d.history.push({ from: 'Open', to: 'Responded', actor: actor.userId, at: now, reason: null });
  return repos.supplier.discrepancies.save(d);
}

export async function resolveDiscrepancy(repos, { actor, discrepancyId, remedyType, replacementReceiptId, payableAdjustmentPaise, qtyAdjustment, note }, now = new Date().toISOString()) {
  requireRole(actor, 'Retailer');
  const { discrepancy: d, order } = await discrepancyForParty(repos, actor, discrepancyId);
  if (order.retailerShopId !== actor.shopIds?.[0] && !(actor.shopIds ?? []).includes(order.retailerShopId)) {
    throw errors.forbidden('Only the order retailer confirms the outcome');
  }
  if (d.status !== 'Responded') throw errors.invalidTransition(d.status, 'Resolution requires a supplier response first');
  if (!DISCREPANCY_REMEDIES.includes(remedyType)) throw new ApiError(400, 'VALIDATION', `remedyType must be one of: ${DISCREPANCY_REMEDIES.join(', ')}`);
  const resolution = { remedyType, at: now, by: actor.userId, note: note ?? null, remedyState: null, replacementReceiptId: null };
  if (remedyType === 'replace') {
    if (replacementReceiptId) {
      if (!order.receipts.some((r) => r.id === replacementReceiptId)) {
        throw new ApiError(400, 'VALIDATION', 'replacementReceiptId must be a verified receipt on this order');
      }
      resolution.remedyState = 'fulfilled';
      resolution.replacementReceiptId = replacementReceiptId;
    } else {
      resolution.remedyState = 'awaiting_receipt';
    }
  }
  if (remedyType === 'credit') {
    if (!Number.isInteger(payableAdjustmentPaise) || payableAdjustmentPaise === 0) {
      throw new ApiError(400, 'VALIDATION', 'payableAdjustmentPaise (non-zero) is required for a credit remedy');
    }
    await pushPayableAdjustment(repos, order, { kind: 'discrepancy_credit', amountPaise: payableAdjustmentPaise, reason: note ?? `discrepancy ${d.id}`, actorShopId: order.retailerShopId }, now);
    resolution.payableAdjustmentPaise = payableAdjustmentPaise;
  }
  if (remedyType === 'accept_return') {
    if (qtyAdjustment !== undefined && qtyAdjustment !== null) {
      if (!Number.isInteger(qtyAdjustment) || qtyAdjustment <= 0) throw new ApiError(400, 'VALIDATION', 'qtyAdjustment must be a positive integer');
      const available = await repos.inventory.getProjection(order.retailerShopId, d.variantId);
      if (qtyAdjustment > available) throw new ApiError(400, 'VALIDATION', 'qtyAdjustment exceeds stocked quantity');
      await appendMovement(repos.inventory, {
        shopId: order.retailerShopId, variantId: d.variantId, delta: -qtyAdjustment,
        type: 'Adjustment', source: 'DiscrepancyResolution', reason: `discrepancy ${d.id}`, actor: actor.userId, orderId: order.id,
      }, now);
      resolution.qtyAdjustment = qtyAdjustment;
    }
    if (payableAdjustmentPaise) {
      if (!Number.isInteger(payableAdjustmentPaise)) throw new ApiError(400, 'VALIDATION', 'payableAdjustmentPaise must be an integer');
      await pushPayableAdjustment(repos, order, { kind: 'discrepancy_credit', amountPaise: payableAdjustmentPaise, reason: note ?? `discrepancy ${d.id}`, actorShopId: order.retailerShopId }, now);
      resolution.payableAdjustmentPaise = payableAdjustmentPaise;
    }
  }
  d.resolution = resolution;
  d.status = 'Resolved';
  d.history.push({ from: 'Responded', to: 'Resolved', actor: actor.userId, at: now, reason: remedyType });
  order.updatedAt = now;
  await repos.supplier.orders.save(order);
  return repos.supplier.discrepancies.save(d);
}

export async function escalateDiscrepancy(repos, { actor, discrepancyId, reason }, now = new Date().toISOString()) {
  requireRole(actor, 'Retailer');
  const { discrepancy: d, order } = await discrepancyForParty(repos, actor, discrepancyId);
  if (!(actor.shopIds ?? []).includes(order.retailerShopId)) throw errors.forbidden('Only the order retailer escalates');
  if (!['Open', 'Responded'].includes(d.status)) throw errors.invalidTransition(d.status, 'Only Open/Responded discrepancies can be escalated');
  d.status = 'Escalated';
  d.history.push({ from: d.history[d.history.length - 1].to, to: 'Escalated', actor: actor.userId, at: now, reason: reason ?? null });
  return repos.supplier.discrepancies.save(d);
}

export async function closeDiscrepancy(repos, { actor, discrepancyId }, now = new Date().toISOString()) {
  const { discrepancy: d } = await discrepancyForParty(repos, actor, discrepancyId);
  if (d.status !== 'Resolved') throw errors.invalidTransition(d.status, 'Only a Resolved discrepancy can be closed');
  d.status = 'Closed';
  d.history.push({ from: 'Resolved', to: 'Closed', actor: actor.userId, at: now, reason: null });
  return repos.supplier.discrepancies.save(d);
}

export async function listDiscrepanciesForOrder(repos, orderId) {
  return (await repos.supplier.discrepancies.listAll()).filter((d) => d.orderId === orderId);
}
