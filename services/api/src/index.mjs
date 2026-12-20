// K-Assist API skeleton (T-012 / SDD §9-10, FR-XCU-001/002, NOT-004).
// Framework-free handler core so the same logic runs in Lambda (T-AWS-06) later:
// handle({method, path, headers, body, principal}) -> {status, body, requestId, replayed}
// principal is resolved upstream (Cognito JWT in AWS; injected object in tests).
// No Admin principal exists any more: the Admin login/pool was removed
// (T-AWS-03 revision) — shop verification is automatic (see verification.mjs).
import { evaluateShopVerification, evaluateShopVerificationAsync, createGspGstinPort, TEST_GSTIN_REGISTRY } from './verification.mjs';
import { createStaffStore, inviteStaffMember, acceptStaffMembership, removeStaffMember, setShelfLocation, searchForStaff, hasStaffPermission, activeShopIdsForStaff } from './staff.mjs';
import { createCatalogueStore, addProduct, addVariant, deactivateVariant, addAlias, proposeProvisionalVariant, setShopVariant, resolveCatalogue } from './catalogue.mjs';
import { appendMovement, latestMovements, reverseMovement, reconcileStock, evaluateLowStock } from './inventory.mjs';
import { createMemoryRepositories, createAuroraRepositories } from './repositories.mjs';
import { auroraConfigFromEnv, createAuroraClient } from './aurora-client.mjs';
import { createSupplierStore, upsertServiceArea, declareAvailability, visibleRequestsForSupplier, submitBid, editBid, withdrawBid, markDispatch, createProcurementRequest, publishRequest, closeRequest, rebidRequest, cancelRequest, createFollowUpRequest, setSellingPrice, listBidCards, selectBid, respondToOrder, expireOrders, cancelOrder, outstandingForOrder, confirmReceipt, reportDiscrepancy, respondDiscrepancy, resolveDiscrepancy, escalateDiscrepancy, closeDiscrepancy, getPreciseLocationForOrder, revokeLocationGrant, expireLocationGrants, setLocationConsent } from './supplier.mjs';
import { createPaymentsStore, recordPayment, acknowledgePayment, disputePayment, reversePaymentByAgreement, outstandingForOrder as payableForOrder, statementForCounterparty } from './payments.mjs';
import { createReviewsStore, submitReview, editReview, reportReview, refreshReputationSnapshot, computeReputationSnapshot } from './reviews.mjs';
import { parseDraftText } from './voice.mjs';
import { createNotifyStore, recordNotification, listNotifications, markNotificationsRead, dispatchOutbox, requireShopNotificationAccess } from './notify.mjs';
import { createRateLimiter } from './ratelimit.mjs';

export { evaluateShopVerification, TEST_GSTIN_REGISTRY };

// Shared authz chassis (T-AWS-06): canonical guards live in the Lambda
// layer module (kassist-chassis/authz); re-exported here for handler/tests.
import { ApiError, errors, requirePrincipal, requireShopScope, requireNotSuspended, requireVerifiedShop } from './authz.mjs';

export { ApiError, errors, requirePrincipal, requireRole, requireShopScope, requireNotSuspended, requireVerifiedShop } from './authz.mjs';

// In-memory stores behind interfaces — swap for Aurora implementations (T-AWS-04) without handler changes.
export function createStores(repositoriesOverride) {
  const supplier = createSupplierStore();
  const staff = createStaffStore();
  const paymentsStore = createPaymentsStore();
  const reviewsStore = createReviewsStore();
  const catalogueStore = createCatalogueStore();
  const notify = createNotifyStore();
  const backings = { staffStore: staff, paymentsStore, reviewsStore, catalogueStore, supplierStore: supplier, notifyStore: notify };
  // Persistence phase: Aurora repositories when operator env is present,
  // memory repositories (identical behaviour) otherwise.
  const repos = repositoriesOverride
    ?? ((process.env.AURORA_SECRET_ARN && process.env.AURORA_RESOURCE_ARN)
      ? createAuroraRepositories(createAuroraClient(auroraConfigFromEnv()), backings)
      : createMemoryRepositories(backings));
  return {
    idempotency: new Map(), // `${scope}|${actor}|${key}` -> responseRef
    audit: [],              // {entityType, entityId, action, actor, requestId, at}
    outbox: [],             // {eventType, entityType, entityId, payload, idempotencyKey, requestId}
    // Test GSTIN registry (mirrors gstin_registry seed until Aurora swap).
    gstinRegistry: new Map(TEST_GSTIN_REGISTRY.map((r) => [r.gstin, r])),
    // T-024/T-025 ports: GSP adapter only when operator env supplies the
    // provider URL/key; photo ports injected by tests/host wiring.
    gstinPort: (process.env.GSTIN_PROVIDER_URL && process.env.GSTIN_PROVIDER_API_KEY)
      ? createGspGstinPort({ baseUrl: process.env.GSTIN_PROVIDER_URL, apiKey: process.env.GSTIN_PROVIDER_API_KEY })
      : null,
    photoPorts: null,
    photoHashes: [],
    staff,       // T-023 ShopMembership skeleton store (memory backing)
    repos,       // async repositories over staff persistence (memory or Aurora)
    supplier, // T-090/T-101/T-120 skeleton store
    inventory: supplier, // T-050 ledger/projection share the supplier store shape
    catalogue: catalogueStore, // T-040/041/043 skeleton store
    payments: paymentsStore, // T-130/131/132 skeleton store
    reviews: reviewsStore,   // T-140/141 skeleton store
    notify, // T-160 inbox store (memory backing; repos.notifications is the access path)
    rateLimiter: createRateLimiter({ limit: Number(process.env.KASSIST_RATE_LIMIT_PER_MIN) > 0 ? Number(process.env.KASSIST_RATE_LIMIT_PER_MIN) : 600 }),
    commits: 0,
  };
}

let seq = 0;
export function createApp(stores = createStores(), repositories, options = {}) {
  if (repositories) stores.repos = repositories;
  if (options.gstinPort) stores.gstinPort = options.gstinPort;
  if (options.photoPorts) stores.photoPorts = options.photoPorts;
  if (options.photoHashes) stores.photoHashes = options.photoHashes;
  if (options.rateLimiter) stores.rateLimiter = options.rateLimiter;
  if (options.rateLimit) stores.rateLimiter = createRateLimiter(options.rateLimit);
  async function handle({ method, path, headers = {}, body = null, principal = null }) {
    const requestId = headers['x-request-id'] ?? `req-${++seq}-${Date.now()}`;
    try {
      if (path.split('?')[0] !== '/health' && stores.rateLimiter) {
        const verdict = stores.rateLimiter.check(principal?.userId ?? 'anon');
        if (!verdict.allowed) {
          throw new ApiError(429, 'RATE_LIMITED', 'Too many requests; retry after the window resets', { retryAfterMs: verdict.retryAfterMs });
        }
      }
      const out = await route({ method, path, headers, body, principal, requestId, stores });
      return { ...out, requestId, replayed: out.replayed ?? false };
    } catch (e) {
      if (e instanceof ApiError) {
        return { status: e.status, body: { error: { code: e.code, message: e.message, ...e.extra } }, requestId, replayed: false };
      }
      return { status: 500, body: { error: { code: 'INTERNAL', message: 'Internal error' } }, requestId, replayed: false };
    }
  }
  return { handle, stores };
}

async function route({ method, path, headers, body, principal, requestId, stores }) {
  const pathname = path.split('?')[0];
  const query = new URLSearchParams(path.split('?')[1] ?? '');
  if (method === 'GET' && path === '/health') {
    return { status: 200, body: { ok: true, service: 'kassist-api-skeleton' } };
  }
  if (method === 'GET' && path === '/me') {
    requirePrincipal(principal);
    return { status: 200, body: { userId: principal.userId, role: principal.role, shopIds: principal.shopIds ?? [] } };
  }
  if (method === 'POST' && path === '/shops/verification') {
    // Automatic verification result (revised workflow steps 3-4) through
    // the shared C-05 mutation contract: auth + Idempotency-Key, single
    // audit/outbox on first apply, replay on retry. No administrator acts.
    // Batch 3: a successful evaluation also persists the shop rows
    // (repos.shops.ensureOwnerShop — real rows in Aurora mode) and returns
    // the shopId every later shop-scoped call must use.
    return mutation(stores, { headers, principal, scope: 'shop-verification', requestId }, async () => {
      if (principal.role && !['Retailer', 'Supplier'].includes(principal.role)) {
        throw errors.forbidden('Shop verification requires a Retailer/Supplier shop owner');
      }
      if (body?.shopId) requireShopScope(principal, body.shopId);
      const result = await evaluateShopVerificationAsync(body ?? {}, {
        registry: stores.gstinRegistry, gstinPort: stores.gstinPort,
        photoPorts: stores.photoPorts, existingPhotoHashes: stores.photoHashes,
      });
      const shopId = await stores.repos.shops.ensureOwnerShop({
        userRef: principal.userId,
        mobile: principal.mobile || body?.mobile || null,
        type: principal.role || body?.type || 'Retailer',
        shopName: body?.shopName ?? body?.name ?? null,
        category: body?.category ?? null,
        address: body?.address ?? null,
        lat: body?.lat ?? null,
        lng: body?.lng ?? null,
        gstin: result.gstin ?? body?.gstin ?? null,
        status: result.status,
        reasons: result.reasons,
        desiredShopId: body?.shopId ?? principal.shopIds?.[0] ?? null,
      });
      const responseBody = { ...result, shopId };
      return {
        status: 201,
        body: responseBody,
        audit: { entityType: 'ShopVerification', entityId: shopId, action: 'verification.auto_evaluated' },
        event: { eventType: 'shop.verification_evaluated', entityType: 'ShopVerification', entityId: shopId, payload: responseBody },
      };
    });
  }
  if (method === 'POST' && path === '/commits/demo') {
    // Demonstrates the commit contract every real mutation will reuse (T-012):
    // auth + shop scope + Idempotency-Key + single audit/outbox on first apply, replay on retry (C-05).
    requirePrincipal(principal);
    const shopId = body?.shopId;
    if (!shopId) throw new ApiError(400, 'VALIDATION', 'shopId is required');
    requireShopScope(principal, shopId);
    requireNotSuspended(principal);
    requireVerifiedShop(principal);
    const key = headers['idempotency-key'];
    if (!key) throw errors.idempotencyRequired();
    const idemKey = `demo-commit|${principal.userId}|${key}`;
    const existing = stores.idempotency.get(idemKey);
    if (existing) {
      return { status: 200, body: { ref: existing, replayed: true }, replayed: true };
    }
    stores.commits += 1;
    const ref = `commit-${stores.commits}`;
    stores.idempotency.set(idemKey, ref);
    stores.audit.push({ entityType: 'DemoCommit', entityId: ref, action: 'created', actor: principal.userId, requestId, at: new Date().toISOString() });
    stores.outbox.push({ eventType: 'demo.commit_recorded', entityType: 'DemoCommit', entityId: ref, payload: { shopId }, idempotencyKey: idemKey, requestId });
    return { status: 201, body: { ref, shopId } };
  }
  if (method === 'POST' && path === '/staff/invite') {
    return mutation(stores, { headers, principal, scope: 'staff-invite', requestId }, async () => {
      if (!body?.shopId) throw new ApiError(400, 'VALIDATION', 'shopId is required');
      const { membership, created } = await inviteStaffMember(stores.repos, { actor: principal, shopId: body.shopId, mobile: body.mobile, name: body.name, perms: body.perms });
      return {
        status: created ? 201 : 200, body: { ...membership },
        audit: { entityType: 'ShopMembership', entityId: membership.id, action: created ? 'staff.invited' : 'staff.invite_duplicate' },
        event: { eventType: 'staff.invited', entityType: 'ShopMembership', entityId: membership.id, payload: { ...membership } },
      };
    });
  }
  if (method === 'POST' && path === '/staff/accept') {
    return mutation(stores, { headers, principal, scope: 'staff-accept', requestId }, async () => {
      if (!body?.membershipId) throw new ApiError(400, 'VALIDATION', 'membershipId is required');
      const m = await acceptStaffMembership(stores.repos, { actor: principal, membershipId: body.membershipId });
      return {
        status: 200, body: { ...m },
        audit: { entityType: 'ShopMembership', entityId: m.id, action: 'staff.accepted' },
        event: { eventType: 'staff.accepted', entityType: 'ShopMembership', entityId: m.id, payload: { ...m } },
      };
    });
  }
  if (method === 'POST' && path === '/staff/remove') {
    return mutation(stores, { headers, principal, scope: 'staff-remove', requestId }, async () => {
      if (!body?.shopId || !body?.membershipId) throw new ApiError(400, 'VALIDATION', 'shopId and membershipId are required');
      const m = await removeStaffMember(stores.repos, { actor: principal, shopId: body.shopId, membershipId: body.membershipId });
      return {
        status: 200, body: { ...m },
        audit: { entityType: 'ShopMembership', entityId: m.id, action: 'staff.removed' },
        event: { eventType: 'staff.removed', entityType: 'ShopMembership', entityId: m.id, payload: { ...m } },
      };
    });
  }
  if (method === 'POST' && path === '/supplier/service-area') {
    return mutation(stores, { headers, principal, scope: 'supplier-area', requestId }, async () => {
      const area = await upsertServiceArea(stores.repos, { actor: principal, area: body ?? {} });
      return {
        status: 201, body: { ...area },
        audit: { entityType: 'SupplierServiceArea', entityId: area.id, action: 'supplier.service_area_upserted' },
        event: { eventType: 'supplier.service_area_upserted', entityType: 'SupplierServiceArea', entityId: area.id, payload: { ...area } },
      };
    });
  }
  if (method === 'POST' && path === '/supplier/availability') {
    return mutation(stores, { headers, principal, scope: 'supplier-availability', requestId }, async () => {
      const decl = await declareAvailability(stores.repos, { actor: principal, variantId: body?.variantId, typicalQty: body?.typicalQty, note: body?.note });
      return {
        status: 201, body: { ...decl },
        audit: { entityType: 'SupplierAvailability', entityId: `${decl.shopId}|${decl.variantId}`, action: 'supplier.availability_declared' },
        event: { eventType: 'supplier.availability_declared', entityType: 'SupplierAvailability', entityId: `${decl.shopId}|${decl.variantId}`, payload: { ...decl } },
      };
    });
  }
  if (method === 'GET' && path === '/supplier/requests') {
    requirePrincipal(principal);
    requireVerifiedShop(principal);
    const requests = await visibleRequestsForSupplier(stores.repos, { actor: principal });
    return { status: 200, body: { requests } };
  }
  // Batch 5 P1-D3: retailer-side list reads (app Buy/Orders screens need
  // server truth across sessions/devices; writes still go through mutations).
  if (method === 'GET' && path === '/requests') {
    requirePrincipal(principal);
    const mine = (principal.shopIds ?? []).length
      ? (await stores.repos.supplier.requests.listAll()).filter((r) => (principal.shopIds ?? []).includes(r.retailerShopId))
      : [];
    mine.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { status: 200, body: { requests: mine } };
  }
  if (method === 'GET' && path === '/orders') {
    requirePrincipal(principal);
    const mine = (principal.shopIds ?? []).length
      ? (await stores.repos.supplier.orders.listAll()).filter((o) => (principal.shopIds ?? []).includes(o.retailerShopId) || (principal.shopIds ?? []).includes(o.supplierShopId))
      : [];
    const orders = [];
    for (const o of mine) {
      const payments = await stores.repos.payments.listByOrder(o.id).catch(() => []);
      let retailerName = null; let supplierName = null;
      try { retailerName = (await stores.repos.shops?.getById?.(o.retailerShopId))?.name ?? null; } catch { retailerName = null; }
      try { supplierName = (await stores.repos.shops?.getById?.(o.supplierShopId))?.name ?? null; } catch { supplierName = null; }
      orders.push({ ...o, retailerName, supplierName, payments });
    }
    orders.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return { status: 200, body: { orders } };
  }
  if (method === 'POST' && path === '/bids') {
    return mutation(stores, { headers, principal, scope: 'bid-submit', requestId }, async () => {
      const bid = await submitBid(stores.repos, { actor: principal, requestId: body?.requestId, items: body?.items, deliveryEstimateAt: body?.deliveryEstimateAt });
      return {
        status: 201, body: { ...bid },
        audit: { entityType: 'SupplierBid', entityId: bid.id, action: 'bid.submitted' },
        event: { eventType: 'bid.submitted', entityType: 'SupplierBid', entityId: bid.id, payload: { ...bid } },
      };
    });
  }
  if (method === 'POST' && path === '/bids/edit') {
    return mutation(stores, { headers, principal, scope: 'bid-edit', requestId }, async () => {
      const bid = await editBid(stores.repos, { actor: principal, requestId: body?.requestId, items: body?.items, deliveryEstimateAt: body?.deliveryEstimateAt });
      return {
        status: 200, body: { ...bid },
        audit: { entityType: 'SupplierBid', entityId: bid.id, action: 'bid.edited' },
        event: { eventType: 'bid.edited', entityType: 'SupplierBid', entityId: bid.id, payload: { ...bid } },
      };
    });
  }
  if (method === 'POST' && path === '/bids/withdraw') {
    return mutation(stores, { headers, principal, scope: 'bid-withdraw', requestId }, async () => {
      const bid = await withdrawBid(stores.repos, { actor: principal, bidId: body?.bidId });
      return {
        status: 200, body: { ...bid },
        audit: { entityType: 'SupplierBid', entityId: bid.id, action: 'bid.withdrawn' },
        event: { eventType: 'bid.withdrawn', entityType: 'SupplierBid', entityId: bid.id, payload: { ...bid } },
      };
    });
  }
  if (method === 'POST' && path === '/orders/dispatch') {
    return mutation(stores, { headers, principal, scope: 'order-dispatch', requestId }, async () => {
      const result = await markDispatch(stores.repos, { actor: principal, orderId: body?.orderId, loads: body?.loads, delayNote: body?.delayNote, personnelRef: body?.personnelRef });
      return {
        status: 200, body: { ...result },
        audit: { entityType: 'Order', entityId: result.orderId, action: 'order.dispatched' },
        event: { eventType: 'order.dispatched', entityType: 'Order', entityId: result.orderId, payload: { ...result } },
      };
    });
  }
  if (method === 'POST' && path === '/shelf-locations') {
    return mutation(stores, { headers, principal, scope: 'shelf-set', requestId }, async () => {
      const rec = await setShelfLocation(stores.repos, { actor: principal, shopId: body?.shopId, variantId: body?.variantId, location: body?.location, rack: body?.rack, shelf: body?.shelf });
      return {
        status: 200, body: { ...rec },
        audit: { entityType: 'ShopShelfLocation', entityId: `${rec.shopId}|${rec.variantId}`, action: 'shelf_location.updated' },
        event: { eventType: 'shelf_location.updated', entityType: 'ShopShelfLocation', entityId: `${rec.shopId}|${rec.variantId}`, payload: { ...rec } },
      };
    });
  }
  if (method === 'POST' && path === '/staff/search') {
    const productsById = new Map((await stores.repos.catalogue.products.listAll()).map((p) => [p.id, p]));
    const aliasesByVariant = new Map();
    for (const a of await stores.repos.catalogue.aliases.listAll()) {
      if (!aliasesByVariant.has(a.variantId)) aliasesByVariant.set(a.variantId, []);
      aliasesByVariant.get(a.variantId).push(a.alias);
    }
    const catalogue = (await stores.repos.catalogue.variants.listAll()).map((v) => {
      const p = productsById.get(v.productId) ?? {};
      return { variantId: v.id, name: v.displayName ?? p.name ?? null, brand: p.brand ?? null, category: p.category ?? null, aliases: aliasesByVariant.get(v.id) ?? [] };
    });
    const stock = new Map();
    for (const variantId of await stores.repos.inventory.listProjectionKeys(body?.shopId)) {
      stock.set(`${body?.shopId}|${variantId}`, await stores.repos.inventory.getProjection(body?.shopId, variantId));
    }
    const results = await searchForStaff(stores.repos, {
      principal, shopId: body?.shopId, query: body?.query,
      catalogue, stock,
    });
    return { status: 200, body: { results } };
  }
  if (method === 'POST' && path === '/requests') {
    return mutation(stores, { headers, principal, scope: 'request-create', requestId }, async () => {
      const req = await createProcurementRequest(stores.repos, { actor: principal, items: body?.items, deliveryPoint: body?.deliveryPoint, preciseLocation: body?.preciseLocation, closesAt: body?.closesAt, acceptByAt: body?.acceptByAt, title: body?.title });
      return {
        status: 201, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.created' },
        event: { eventType: 'request.created', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/requests/publish') {
    return mutation(stores, { headers, principal, scope: 'request-publish', requestId }, async () => {
      const req = await publishRequest(stores.repos, { actor: principal, requestId: body?.requestId });
      return {
        status: 200, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.published' },
        event: { eventType: 'request.published', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/requests/close') {
    return mutation(stores, { headers, principal, scope: 'request-close', requestId }, async () => {
      const req = await closeRequest(stores.repos, { actor: principal, requestId: body?.requestId });
      return {
        status: 200, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.closed' },
        event: { eventType: 'request.closed', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/requests/rebid') {
    return mutation(stores, { headers, principal, scope: 'request-rebid', requestId }, async () => {
      const req = await rebidRequest(stores.repos, { actor: principal, requestId: body?.requestId, closesAt: body?.closesAt });
      return {
        status: 200, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.rebid' },
        event: { eventType: 'request.published', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/requests/cancel') {
    return mutation(stores, { headers, principal, scope: 'request-cancel', requestId }, async () => {
      const req = await cancelRequest(stores.repos, { actor: principal, requestId: body?.requestId });
      return {
        status: 200, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.cancelled' },
        event: { eventType: 'request.cancelled', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/requests/follow-up') {
    return mutation(stores, { headers, principal, scope: 'request-followup', requestId }, async () => {
      const req = await createFollowUpRequest(stores.repos, { actor: principal, requestId: body?.requestId, bidId: body?.bidId, closesAt: body?.closesAt });
      return {
        status: 201, body: { ...req },
        audit: { entityType: 'ProcurementRequest', entityId: req.id, action: 'request.follow_up_created' },
        event: { eventType: 'request.created', entityType: 'ProcurementRequest', entityId: req.id, payload: { ...req } },
      };
    });
  }
  if (method === 'POST' && path === '/shop-prices') {
    return mutation(stores, { headers, principal, scope: 'shop-price', requestId }, async () => {
      const price = await setSellingPrice(stores.repos, { actor: principal, variantId: body?.variantId, unitPaise: body?.unitPaise });
      return {
        status: 201, body: { ...price },
        audit: { entityType: 'ShopSellingPrice', entityId: `${price.shopId}|${price.variantId}`, action: 'selling_price.set' },
        event: { eventType: 'selling_price.set', entityType: 'ShopSellingPrice', entityId: `${price.shopId}|${price.variantId}`, payload: { ...price } },
      };
    });
  }
  if (method === 'GET' && pathname === '/bid-cards') {
    const requestId = query.get('requestId');
    const reputationBySupplier = new Map();
    for (const bid of await stores.repos.supplier.bids.listAll()) {
      if (bid.requestId === requestId && !reputationBySupplier.has(bid.supplierShopId)) {
        reputationBySupplier.set(bid.supplierShopId, await computeReputationSnapshot(stores.repos.reviews, bid.supplierShopId, (await stores.repos.supplier.orders.listAll()), (await stores.repos.supplier.discrepancies.listAll())));
      }
    }
    return { status: 200, body: await listBidCards(stores.repos, { actor: principal, requestId, reputationBySupplier }) };
  }
  if (method === 'POST' && path === '/requests/select') {
    return mutation(stores, { headers, principal, scope: 'request-select', requestId }, async () => {
      const order = await selectBid(stores.repos, { actor: principal, requestId: body?.requestId, bidId: body?.bidId, mode: body?.mode, acceptByAt: body?.acceptByAt, consentToSplit: body?.consentToSplit });
      return {
        status: 201, body: { ...order },
        audit: { entityType: 'Order', entityId: order.id, action: 'order.created' },
        event: { eventType: 'order.created', entityType: 'Order', entityId: order.id, payload: { ...order } },
      };
    });
  }
  if (method === 'POST' && path === '/orders/respond') {
    return mutation(stores, { headers, principal, scope: 'order-respond', requestId }, async () => {
      const order = await respondToOrder(stores.repos, { actor: principal, orderId: body?.orderId, action: body?.action, reason: body?.reason });
      const accepted = body?.action === 'accept';
      return {
        status: 200, body: { ...order },
        audit: { entityType: 'Order', entityId: order.id, action: accepted ? 'order.accepted' : 'order.rejected' },
        event: { eventType: accepted ? 'order.accepted' : 'order.rejected', entityType: 'Order', entityId: order.id, payload: { ...order } },
      };
    });
  }
  if (method === 'POST' && path === '/orders/cancel') {
    return mutation(stores, { headers, principal, scope: 'order-cancel', requestId }, async () => {
      const order = await cancelOrder(stores.repos, { actor: principal, orderId: body?.orderId, reason: body?.reason });
      return {
        status: 200, body: { ...order },
        audit: { entityType: 'Order', entityId: order.id, action: 'order.cancelled' },
        event: { eventType: 'order.cancelled', entityType: 'Order', entityId: order.id, payload: { ...order } },
      };
    });
  }
  if (method === 'POST' && path === '/orders/expire-sweep') {
    return mutation(stores, { headers, principal, scope: 'order-expire-sweep', requestId }, async () => {
      const expiredOrderIds = await expireOrders(stores.repos);
      const expiredGrantOrderIds = await expireLocationGrants(stores.repos);
      return {
        status: 200, body: { expiredOrderIds, expiredGrantOrderIds },
        audit: { entityType: 'Order', entityId: 'sweep', action: 'orders.expired_sweep' },
        event: { eventType: 'orders.expired_sweep', entityType: 'Order', entityId: 'sweep', payload: { expiredOrderIds, expiredGrantOrderIds } },
      };
    });
  }
  if (method === 'GET' && pathname === '/orders/outstanding') {
    requirePrincipal(principal);
    const order = await loadOrder(stores, query.get('orderId'));
    if (!(principal.shopIds ?? []).includes(order.retailerShopId) && !(principal.shopIds ?? []).includes(order.supplierShopId)) {
      throw errors.forbidden('Order belongs to another party');
    }
    return { status: 200, body: { orderId: order.id, status: order.status, items: outstandingForOrder(order) } };
  }
  if (method === 'POST' && path === '/orders/receipt') {
    return mutation(stores, { headers, principal, scope: 'order-receipt', requestId }, async () => {
      const receipt = await confirmReceipt(stores.repos, { actor: principal, orderId: body?.orderId, lines: body?.lines });
      return {
        status: 201, body: { ...receipt },
        audit: { entityType: 'DeliveryReceipt', entityId: receipt.id, action: 'order.receipt_confirmed' },
        event: { eventType: 'order.receipt_confirmed', entityType: 'DeliveryReceipt', entityId: receipt.id, payload: { ...receipt } },
      };
    });
  }
  if (method === 'POST' && path === '/discrepancies') {
    return mutation(stores, { headers, principal, scope: 'discrepancy-report', requestId }, async () => {
      const d = await reportDiscrepancy(stores.repos, { actor: principal, orderId: body?.orderId, variantId: body?.variantId, type: body?.type, expectedQty: body?.expectedQty, actualQty: body?.actualQty, comment: body?.comment, photoRefs: body?.photoRefs });
      return {
        status: 201, body: { ...d },
        audit: { entityType: 'DeliveryDiscrepancy', entityId: d.id, action: 'discrepancy.opened' },
        event: { eventType: 'discrepancy.opened', entityType: 'DeliveryDiscrepancy', entityId: d.id, payload: { ...d } },
      };
    });
  }
  if (method === 'POST' && path === '/discrepancies/respond') {
    return mutation(stores, { headers, principal, scope: 'discrepancy-respond', requestId }, async () => {
      const d = await respondDiscrepancy(stores.repos, { actor: principal, discrepancyId: body?.discrepancyId, response: body?.response, proposedRemedy: body?.proposedRemedy });
      return {
        status: 200, body: { ...d },
        audit: { entityType: 'DeliveryDiscrepancy', entityId: d.id, action: 'discrepancy.responded' },
        event: { eventType: 'discrepancy.responded', entityType: 'DeliveryDiscrepancy', entityId: d.id, payload: { ...d } },
      };
    });
  }
  if (method === 'POST' && path === '/discrepancies/resolve') {
    return mutation(stores, { headers, principal, scope: 'discrepancy-resolve', requestId }, async () => {
      const d = await resolveDiscrepancy(stores.repos, { actor: principal, discrepancyId: body?.discrepancyId, remedyType: body?.remedyType, replacementReceiptId: body?.replacementReceiptId, payableAdjustmentPaise: body?.payableAdjustmentPaise, qtyAdjustment: body?.qtyAdjustment, note: body?.note });
      return {
        status: 200, body: { ...d },
        audit: { entityType: 'DeliveryDiscrepancy', entityId: d.id, action: 'discrepancy.resolved' },
        event: { eventType: 'discrepancy.resolved', entityType: 'DeliveryDiscrepancy', entityId: d.id, payload: { ...d } },
      };
    });
  }
  if (method === 'POST' && path === '/discrepancies/escalate') {
    return mutation(stores, { headers, principal, scope: 'discrepancy-escalate', requestId }, async () => {
      const d = await escalateDiscrepancy(stores.repos, { actor: principal, discrepancyId: body?.discrepancyId, reason: body?.reason });
      return {
        status: 200, body: { ...d },
        audit: { entityType: 'DeliveryDiscrepancy', entityId: d.id, action: 'discrepancy.escalated' },
        event: { eventType: 'discrepancy.escalated', entityType: 'DeliveryDiscrepancy', entityId: d.id, payload: { ...d } },
      };
    });
  }
  if (method === 'POST' && path === '/discrepancies/close') {
    return mutation(stores, { headers, principal, scope: 'discrepancy-close', requestId }, async () => {
      const d = await closeDiscrepancy(stores.repos, { actor: principal, discrepancyId: body?.discrepancyId });
      return {
        status: 200, body: { ...d },
        audit: { entityType: 'DeliveryDiscrepancy', entityId: d.id, action: 'discrepancy.closed' },
        event: { eventType: 'discrepancy.closed', entityType: 'DeliveryDiscrepancy', entityId: d.id, payload: { ...d } },
      };
    });
  }
  if (method === 'GET' && pathname === '/orders/location') {
    return { status: 200, body: await getPreciseLocationForOrder(stores.repos, { actor: principal, orderId: query.get('orderId') }) };
  }
  if (method === 'POST' && path === '/orders/location/revoke') {
    return mutation(stores, { headers, principal, scope: 'location-revoke', requestId }, async () => {
      const grant = await revokeLocationGrant(stores.repos, { actor: principal, orderId: body?.orderId });
      return {
        status: 200, body: { ...grant },
        audit: { entityType: 'LocationGrant', entityId: grant.orderId, action: 'location.grant_revoked' },
        event: { eventType: 'location.grant_revoked', entityType: 'LocationGrant', entityId: grant.orderId, payload: { ...grant } },
      };
    });
  }
  if (method === 'POST' && path === '/location-consent') {
    return mutation(stores, { headers, principal, scope: 'location-consent', requestId }, async () => {
      const result = await setLocationConsent(stores.repos, { actor: principal, shopId: body?.shopId, consent: body?.consent });
      return {
        status: 200, body: { ...result },
        audit: { entityType: 'Shop', entityId: result.shopId, action: 'location.consent_updated' },
        event: { eventType: 'location.consent_updated', entityType: 'Shop', entityId: result.shopId, payload: { ...result } },
      };
    });
  }
  if (method === 'POST' && path === '/payments') {
    return mutation(stores, { headers, principal, scope: 'payment-record', requestId }, async () => {
      const order = await loadOrder(stores, body?.orderId);
      const payment = await recordPayment(stores.repos, { actor: principal, order, fromShopId: body?.fromShopId, toShopId: body?.toShopId, amountPaise: body?.amountPaise, method: body?.method, note: body?.note });
      return {
        status: 201, body: { ...payment },
        audit: { entityType: 'Payment', entityId: payment.id, action: 'payment.recorded' },
        event: { eventType: 'payment.recorded', entityType: 'Payment', entityId: payment.id, payload: { ...payment } },
      };
    });
  }
  if (method === 'POST' && path === '/payments/acknowledge') {
    return mutation(stores, { headers, principal, scope: 'payment-ack', requestId }, async () => {
      const payment = await acknowledgePayment(stores.repos, { actor: principal, paymentId: body?.paymentId });
      return {
        status: 200, body: { ...payment },
        audit: { entityType: 'Payment', entityId: payment.id, action: 'payment.acknowledged' },
        event: { eventType: 'payment.acknowledged', entityType: 'Payment', entityId: payment.id, payload: { ...payment } },
      };
    });
  }
  if (method === 'POST' && path === '/payments/dispute') {
    return mutation(stores, { headers, principal, scope: 'payment-dispute', requestId }, async () => {
      const payment = await disputePayment(stores.repos, { actor: principal, paymentId: body?.paymentId, reason: body?.reason });
      return {
        status: 200, body: { ...payment },
        audit: { entityType: 'Payment', entityId: payment.id, action: 'payment.disputed' },
        event: { eventType: 'payment.disputed', entityType: 'Payment', entityId: payment.id, payload: { ...payment } },
      };
    });
  }
  if (method === 'POST' && path === '/payments/reverse') {
    return mutation(stores, { headers, principal, scope: 'payment-reverse', requestId }, async () => {
      const reversal = await reversePaymentByAgreement(stores.repos, { actor: principal, paymentId: body?.paymentId });
      return {
        status: 201, body: { ...reversal },
        audit: { entityType: 'Payment', entityId: reversal.id, action: 'payment.reversed' },
        event: { eventType: 'payment.reversed', entityType: 'Payment', entityId: reversal.id, payload: { ...reversal } },
      };
    });
  }
  if (method === 'GET' && pathname === '/orders/payable') {
    requirePrincipal(principal);
    const order = await loadOrder(stores, query.get('orderId'));
    if (!(principal.shopIds ?? []).includes(order.retailerShopId) && !(principal.shopIds ?? []).includes(order.supplierShopId)) {
      throw errors.forbidden('Order belongs to another party');
    }
    return { status: 200, body: await payableForOrder(stores.repos, order) };
  }
  if (method === 'GET' && pathname === '/counterparties/statement') {
    const statement = await statementForCounterparty(stores.repos, (await stores.repos.supplier.orders.listAll()), { actor: principal, counterpartyShopId: query.get('counterpartyShopId') });
    return { status: 200, body: statement };
  }
  if (method === 'POST' && path === '/reviews') {
    return mutation(stores, { headers, principal, scope: 'review-create', requestId }, async () => {
      const order = await loadOrder(stores, body?.orderId);
      const review = await submitReview(stores.repos.reviews, { actor: principal, order, ratings: body?.ratings, comment: body?.comment, discrepancyId: body?.discrepancyId });
      return {
        status: 201, body: { ...review },
        audit: { entityType: 'Review', entityId: review.id, action: 'review.published' },
        event: { eventType: 'review.published', entityType: 'Review', entityId: review.id, payload: { ...review } },
      };
    });
  }
  if (method === 'POST' && path === '/reviews/edit') {
    return mutation(stores, { headers, principal, scope: 'review-edit', requestId }, async () => {
      const review = await editReview(stores.repos.reviews, { actor: principal, reviewId: body?.reviewId, ratings: body?.ratings, comment: body?.comment });
      return {
        status: 200, body: { ...review },
        audit: { entityType: 'Review', entityId: review.id, action: 'review.edited' },
        event: { eventType: 'review.edited', entityType: 'Review', entityId: review.id, payload: { ...review } },
      };
    });
  }
  if (method === 'POST' && path === '/reviews/report') {
    return mutation(stores, { headers, principal, scope: 'review-report', requestId }, async () => {
      const review = await reportReview(stores.repos.reviews, { actor: principal, reviewId: body?.reviewId, reason: body?.reason });
      return {
        status: 200, body: { ...review },
        audit: { entityType: 'Review', entityId: review.id, action: 'review.flagged' },
        event: { eventType: 'review.flagged', entityType: 'Review', entityId: review.id, payload: { ...review } },
      };
    });
  }
  if (method === 'GET' && pathname === '/suppliers/reputation') {
    requirePrincipal(principal);
    const snapshot = await refreshReputationSnapshot(stores.repos.reviews, query.get('supplierShopId'), (await stores.repos.supplier.orders.listAll()), (await stores.repos.supplier.discrepancies.listAll()));
    return { status: 200, body: snapshot };
  }
  if (method === 'POST' && path === '/catalogue/products') {
    return mutation(stores, { headers, principal, scope: 'catalogue-product', requestId }, async () => {
      const product = await addProduct(stores.repos.catalogue, { name: body?.name, brand: body?.brand, category: body?.category });
      return {
        status: 201, body: { ...product },
        audit: { entityType: 'CatalogueProduct', entityId: product.id, action: 'catalogue.product_created' },
        event: { eventType: 'catalogue.product_created', entityType: 'CatalogueProduct', entityId: product.id, payload: { ...product } },
      };
    });
  }
  if (method === 'POST' && path === '/catalogue/variants') {
    return mutation(stores, { headers, principal, scope: 'catalogue-variant', requestId }, async () => {
      const variant = await addVariant(stores.repos.catalogue, { productId: body?.productId, packSize: body?.packSize, packUnit: body?.packUnit });
      return {
        status: 201, body: { ...variant },
        audit: { entityType: 'CatalogueVariant', entityId: variant.id, action: 'catalogue.variant_created' },
        event: { eventType: 'catalogue.variant_created', entityType: 'CatalogueVariant', entityId: variant.id, payload: { ...variant } },
      };
    });
  }
  if (method === 'POST' && path === '/catalogue/variants/deactivate') {
    return mutation(stores, { headers, principal, scope: 'catalogue-deactivate', requestId }, async () => {
      const variant = await deactivateVariant(stores.repos.catalogue, body?.variantId);
      return {
        status: 200, body: { ...variant },
        audit: { entityType: 'CatalogueVariant', entityId: variant.id, action: 'catalogue.variant_deactivated' },
        event: { eventType: 'catalogue.variant_deactivated', entityType: 'CatalogueVariant', entityId: variant.id, payload: { ...variant } },
      };
    });
  }
  if (method === 'POST' && path === '/catalogue/aliases') {
    return mutation(stores, { headers, principal, scope: 'catalogue-alias', requestId }, async () => {
      const alias = await addAlias(stores.repos.catalogue, { variantId: body?.variantId, alias: body?.alias, language: body?.language });
      return {
        status: 201, body: { ...alias },
        audit: { entityType: 'CatalogueAlias', entityId: alias.id, action: 'catalogue.alias_added' },
        event: { eventType: 'catalogue.alias_added', entityType: 'CatalogueAlias', entityId: alias.id, payload: { ...alias } },
      };
    });
  }
  if (method === 'POST' && path === '/catalogue/proposals') {
    return mutation(stores, { headers, principal, scope: 'catalogue-proposal', requestId }, async () => {
      const shopId = body?.shopId ?? principal.shopIds?.[0];
      if (!shopId || !(principal.shopIds ?? []).includes(shopId)) throw errors.forbidden('Proposals are for your own shop');
      const variant = await proposeProvisionalVariant(stores.repos.catalogue, { shopId, name: body?.name, packSize: body?.packSize, packUnit: body?.packUnit, brand: body?.brand });
      return {
        status: 201, body: { ...variant },
        audit: { entityType: 'CatalogueVariant', entityId: variant.id, action: 'catalogue.provisional_proposed' },
        event: { eventType: 'catalogue.provisional_proposed', entityType: 'CatalogueVariant', entityId: variant.id, payload: { ...variant } },
      };
    });
  }
  if (method === 'POST' && path === '/shop-variants') {
    return mutation(stores, { headers, principal, scope: 'shop-variant', requestId }, async () => {
      const shopId = body?.shopId ?? principal.shopIds?.[0];
      if (!shopId || !(principal.shopIds ?? []).includes(shopId)) throw errors.forbidden('Shop variants are your own shop only');
      const binding = await setShopVariant(stores.repos.catalogue, { shopId, variantId: body?.variantId, pricePaise: body?.pricePaise, threshold: body?.threshold });
      return {
        status: 200, body: { ...binding },
        audit: { entityType: 'ShopVariant', entityId: `${binding.shopId}|${binding.variantId}`, action: 'shop_variant.updated' },
        event: { eventType: 'shop_variant.updated', entityType: 'ShopVariant', entityId: `${binding.shopId}|${binding.variantId}`, payload: { ...binding } },
      };
    });
  }
  if (method === 'POST' && path === '/voice/draft') {
    requirePrincipal(principal);
    requireNotSuspended(principal);
    const shopId = body?.shopId ?? principal.shopIds?.[0];
    const isOwner = ['Retailer', 'Supplier'].includes(principal.role) && (principal.shopIds ?? []).includes(shopId);
    const isHelper = await hasStaffPermission(stores.repos, { userId: principal.userId, shopId, permission: 'inventoryHelp' });
    if (!isOwner && !isHelper) throw errors.forbidden('Draft building requires the shop owner or permitted staff');
    const lines = await parseDraftText(body?.text ?? '', stores.repos.catalogue, { shopId, brand: body?.brandHint });
    return { status: 200, body: { lines } };
  }
  if (method === 'POST' && path === '/catalogue/resolve') {
    requirePrincipal(principal);
    return { status: 200, body: await resolveCatalogue(stores.repos.catalogue, { text: body?.text, hints: body?.hints ?? {} }) };
  }
  if (method === 'POST' && path === '/inventory/movements') {
    return mutation(stores, { headers, principal, scope: 'inventory-movement', requestId }, async () => {
      await guardInventoryWrite(stores, principal, body?.shopId, 'inventoryHelp');
      const movement = await appendMovement(stores.repos.inventory, {
        shopId: body?.shopId, variantId: body?.variantId, delta: body?.delta, type: body?.type ?? 'Purchase',
        source: 'Manual', reason: body?.reason ?? null, actor: principal.userId,
      });
      return {
        status: 201, body: { ...movement },
        audit: { entityType: 'StockMovement', entityId: movement.id, action: 'inventory.movement_recorded' },
        event: { eventType: 'inventory.movement_recorded', entityType: 'StockMovement', entityId: movement.id, payload: { ...movement } },
      };
    });
  }
  if (method === 'GET' && pathname === '/inventory/latest') {
    requirePrincipal(principal);
    const shopId = query.get('shopId');
    await guardInventoryRead(stores, principal, shopId);
    const limit = Math.min(Math.max(parseInt(query.get('limit') ?? '5', 10) || 5, 1), 50);
    return { status: 200, body: { movements: await latestMovements(stores.repos.inventory, { shopId, variantId: query.get('variantId') ?? undefined, limit }) } };
  }
  if (method === 'POST' && path === '/inventory/reverse') {
    return mutation(stores, { headers, principal, scope: 'inventory-reverse', requestId }, async () => {
      const orig = await stores.repos.inventory.getMovement(body?.movementId);
      if (!orig) throw errors.notFound(`No movement ${body?.movementId}`);
      await guardInventoryWrite(stores, principal, orig.shopId, 'inventoryHelp');
      const reversal = await reverseMovement(stores.repos.inventory, { movementId: orig.id, reason: body?.reason, actor: principal.userId });
      return {
        status: 201, body: { ...reversal },
        audit: { entityType: 'StockMovement', entityId: reversal.id, action: 'inventory.movement_reversed' },
        event: { eventType: 'inventory.movement_reversed', entityType: 'StockMovement', entityId: reversal.id, payload: { ...reversal } },
      };
    });
  }
  if (method === 'GET' && pathname === '/inventory/low-stock') {
    requirePrincipal(principal);
    const shopId = query.get('shopId');
    await guardInventoryRead(stores, principal, shopId);
    const thresholds = new Map();
    for (const binding of await stores.repos.catalogue.shopVariants.listByShop(shopId)) {
      thresholds.set(binding.variantId, binding.threshold ?? 0);
    }
    const { rows, events } = await evaluateLowStock(stores.repos.inventory, { shopId, thresholds });
    for (const ev of events) {
      if (ev.to === 'Low' || ev.to === 'Out') {
        await recordNotification(stores.repos, { shopId, title: `Low stock: ${ev.variantId}`, body: `${ev.variantId} is ${ev.to} (qty ${ev.qty}, threshold ${ev.threshold})`, kind: 'warn', eventType: 'lowstock.entered', entityId: ev.variantId });
      }
    }
    return { status: 200, body: { shopId, rows, transitions: events } };
  }
  // Batch 3 live-read: the app's Stock/Buy pickers need the shop's real
  // catalogue variants (server UUIDs) — seed/demo ids do not exist server-side.
  if (method === 'GET' && /^\/shops\/[^/]+\/variants$/.test(pathname)) {
    requirePrincipal(principal);
    const shopId = decodeURIComponent(pathname.split('/')[2]);
    await guardInventoryRead(stores, principal, shopId);
    const bindings = await stores.repos.catalogue.shopVariants.listByShop(shopId);
    const variants = [];
    const seen = new Set();
    const pushRow = async (v, b) => {
      if (!v || seen.has(v.id)) return;
      seen.add(v.id);
      const prod = await stores.repos.catalogue.products.getById(v.productId);
      const qty = Number((await stores.repos.inventory.getProjection(shopId, v.id)) ?? 0);
      const provisional = Boolean(b?.provisional ?? v.provisional);
      const base = provisional ? (v.displayName ?? prod?.name) : (prod?.name ?? v.displayName);
      variants.push({
        variantId: v.id,
        productId: v.productId,
        name: `${base ?? v.id} ${v.packSize} ${v.packUnit}`.trim(),
        brand: prod?.brand ?? null,
        pack: `${v.packSize} ${v.packUnit}`,
        pricePaise: b?.pricePaise ?? null,
        threshold: b?.threshold ?? 0,
        qty,
        provisional,
      });
    };
    for (const b of bindings) await pushRow(await stores.repos.catalogue.variants.getById(b.variantId), b);
    // Union with the active catalogue (minus other shops' provisionals):
    // pickers must offer server UUIDs even before a shop binds a variant,
    // otherwise clients fall back to local seed ids and Aurora uuid
    // columns reject the first mutation (42804, live-found 2026-12-20).
    for (const v of await stores.repos.catalogue.variants.listAll()) {
      if (seen.has(v.id) || v.provisional || v.status === 'Inactive') continue;
      await pushRow(v, null);
    }
    variants.sort((a, z) => a.name.localeCompare(z.name));
    return { status: 200, body: { shopId, variants } };
  }
  if (method === 'POST' && path === '/inventory/reconciliation') {
    return mutation(stores, { headers, principal, scope: 'inventory-reconciliation', requestId }, async () => {
      await guardInventoryWrite(stores, principal, body?.shopId, 'inventoryHelp');
      const session = await reconcileStock(stores.repos.inventory, { shopId: body?.shopId, lines: body?.lines, actor: principal.userId });
      return {
        status: 201, body: { ...session },
        audit: { entityType: 'ReconciliationSession', entityId: session.id, action: 'inventory.reconciled' },
        event: { eventType: 'inventory.reconciled', entityType: 'ReconciliationSession', entityId: session.id, payload: { ...session } },
      };
    });
  }
  if (method === 'GET' && pathname === '/notifications') {
    requirePrincipal(principal);
    const shopId = query.get('shopId');
    requireShopNotificationAccess(principal, shopId, await activeShopIdsForStaff(stores.repos, principal.userId));
    const notifications = await listNotifications(stores.repos, shopId, { unreadOnly: query.get('unreadOnly') === '1' });
    return { status: 200, body: { shopId, notifications } };
  }
  if (method === 'POST' && path === '/notifications/read') {
    return mutation(stores, { headers, principal, scope: 'notifications-read', requestId }, async () => {
      const shopId = body?.shopId;
      requireShopNotificationAccess(principal, shopId, await activeShopIdsForStaff(stores.repos, principal.userId));
      const updated = await markNotificationsRead(stores.repos, { shopId, ids: body?.ids });
      return {
        status: 200, body: { shopId, updated },
        audit: { entityType: 'Notification', entityId: shopId, action: 'notifications.marked_read' },
        event: { eventType: 'notifications.marked_read', entityType: 'Notification', entityId: shopId, payload: { shopId, updated } },
      };
    });
  }
  if (method === 'POST' && path === '/notifications/dispatch') {
    return mutation(stores, { headers, principal, scope: 'notifications-dispatch', requestId }, async () => {
      const summary = await dispatchOutbox(stores, {});
      return {
        status: 200, body: { ...summary },
        audit: { entityType: 'Outbox', entityId: 'dispatch', action: 'outbox.dispatched' },
        event: { eventType: 'outbox.dispatched', entityType: 'Outbox', entityId: 'dispatch', payload: { ...summary } },
      };
    });
  }
  if (method === 'POST' && path === '/devices/push-tokens') {
    return mutation(stores, { headers, principal, scope: 'push-token-register', requestId }, async () => {
      requirePrincipal(principal);
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      if (!token) throw new ApiError(400, 'VALIDATION', 'token is required');
      const shopId = body?.shopId && (principal.shopIds ?? []).includes(body.shopId)
        ? body.shopId
        : (principal.shopIds ?? [])[0] ?? null;
      const platform = body?.platform === 'ios' ? 'ios' : 'android';
      await stores.repos.pushTokens.upsert({ userId: principal.userId, shopId, token, platform, endpointArn: null });
      return {
        status: 201, body: { registered: true, shopId, platform },
        audit: { entityType: 'PushToken', entityId: shopId ?? principal.userId, action: 'push_token.registered' },
        event: { eventType: 'push_token.registered', entityType: 'PushToken', entityId: shopId ?? principal.userId, payload: { shopId, platform } },
      };
    });
  }
  throw errors.notFound(`No route ${method} ${path}`);
}

async function guardInventoryWrite(stores, principal, shopId, staffPermission) {
  const isOwner = ['Retailer', 'Supplier'].includes(principal.role) && (principal.shopIds ?? []).includes(shopId);
  const isHelper = await hasStaffPermission(stores.repos, { userId: principal.userId, shopId, permission: staffPermission });
  if (!isOwner && !isHelper) throw errors.forbidden('Inventory writes require the shop owner or permitted staff');
}

async function guardInventoryRead(stores, principal, shopId) {
  const isOwner = ['Retailer', 'Supplier'].includes(principal.role) && (principal.shopIds ?? []).includes(shopId);
  const canView = await hasStaffPermission(stores.repos, { userId: principal.userId, shopId, permission: 'stockView' });
  if (!isOwner && !canView) throw errors.forbidden('Inventory reads require the shop owner or stock-view staff');
}

async function loadOrder(stores, orderId) {
  const order = await stores.repos.supplier.orders.getById(orderId);
  if (!order) throw errors.notFound(`No order ${orderId}`);
  return order;
}

// Shared C-05 mutation contract for the T-023/T-090/T-101/T-120 routes:
// auth + not-suspended + Idempotency-Key, single audit/outbox on first
// apply, replay on retry. Domain guards run inside apply() before any
// recording, so rejected mutations never consume the idempotency key.
async function mutation(stores, { headers, principal, scope, requestId }, apply) {
  requirePrincipal(principal);
  requireNotSuspended(principal);
  const key = headers['idempotency-key'];
  if (!key) throw errors.idempotencyRequired();
  const idemKey = `${scope}|${principal.userId}|${key}`;
  if (stores.repos?.ops) {
    const ops = stores.repos.ops;
    const existing = await ops.idempotencyGet(scope, principal.userId, key);
    if (existing) return { status: 200, body: { ...existing, replayed: true }, replayed: true };
    const { status, body, audit, event } = await apply();
    if (typeof ops.recordMutation === 'function') {
      // Single-transaction ops triple (Batch 2 hardening).
      await ops.recordMutation({ scope, actor: principal.userId, actorRole: principal.role ?? null, key, body, audit, event, idemKey, requestId });
    } else {
      await ops.idempotencySet(scope, principal.userId, key, body);
      await ops.auditInsert({ entityType: audit.entityType, entityId: audit.entityId, action: audit.action, actor: principal.userId, actorRole: principal.role ?? null, requestId });
      await ops.outboxInsert({ eventType: event.eventType, entityType: event.entityType, entityId: event.entityId, payload: event.payload ?? body, idempotencyKey: idemKey });
    }
    return { status, body };
  }
  const existing = stores.idempotency.get(idemKey);
  if (existing) return { status: 200, body: { ...existing, replayed: true }, replayed: true };
  const { status, body, audit, event } = await apply();
  stores.idempotency.set(idemKey, body);
  stores.audit.push({ entityType: audit.entityType, entityId: audit.entityId, action: audit.action, actor: principal.userId, requestId, at: new Date().toISOString() });
  stores.outbox.push({ eventType: event.eventType, entityType: event.entityType, entityId: event.entityId, payload: event.payload ?? body, idempotencyKey: idemKey, requestId });
  return { status, body };
}
