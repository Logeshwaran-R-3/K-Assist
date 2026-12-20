// Repository layer (Session A persistence phase). Domain modules depend
// on these async interfaces — never on Map stores or SQL directly.
// Memory repositories wrap the existing skeleton stores (identical
// behaviour, used in tests/dev); Aurora repositories implement the
// same contract against the 0001 schema over the Data API.
// Status mapping: skeleton 'Removed' <-> DB 'Revoked' on memberships.
import { param, rowsToObjects, rowToObject } from './aurora-client.mjs';
import { ApiError } from './authz.mjs';

const DB_STATUS = { Invited: 'Invited', Active: 'Active', Removed: 'Revoked' };
const SKEL_STATUS = { Invited: 'Invited', Active: 'Active', Revoked: 'Removed' };

function normalizeBackings(input) {
  // Legacy callers pass a bare staff store; new callers pass backings.
  if (input && input.memberships instanceof Map) return { staffStore: input };
  return input ?? {};
}

export function createMemoryRepositories(backingsOrStaffStore) {
  const b = normalizeBackings(backingsOrStaffStore);
  const staffStore = b.staffStore;
  const paymentsStore = b.paymentsStore;
  const reviewsStore = b.reviewsStore;
  const catalogueStore = b.catalogueStore;
  const supplierStore = b.supplierStore;
  const notifyStore = b.notifyStore;
  const repos = {};
  // Shop-row creation at onboarding (Batch 3): memory mode keeps the
  // client/principal-supplied shop id ('shop-1' in tests) — there are no
  // FK rows to satisfy. Aurora mode creates users/shops/membership rows.
  repos.shops = {
    async ensureOwnerShop({ desiredShopId, userRef }) { return desiredShopId || userRef; },
    // Memory mode has no shop registry (ids are principal-supplied);
    // name lookups resolve to null and clients fall back to party labels.
    async getById() { return null; },
  };
  if (staffStore) {
    repos.memberships = {
      nextId() { return `staff-${++staffStore.seq}`; },
      async getById(id) { return staffStore.memberships.get(id) ?? null; },
      async findByShopMobile(shopId, mobile) {
        for (const m of staffStore.memberships.values()) if (m.shopId === shopId && m.mobile === mobile) return m;
        return null;
      },
      async listByShop(shopId) {
        return [...staffStore.memberships.values()].filter((m) => m.shopId === shopId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      },
      async listActiveByUser(userId) {
        return [...staffStore.memberships.values()].filter((m) => m.userId === userId && m.status === 'Active');
      },
      async insert(record) { staffStore.memberships.set(record.id, record); return record; },
      async save(record) { staffStore.memberships.set(record.id, record); return record; },
    };
    repos.shelf = {
      history: staffStore.shelfHistory,
      async getLocation(shopId, variantId) {
        return staffStore.shelfLocations.get(`${shopId}|${variantId}`)?.location ?? null;
      },
      async put(record) {
        const key = `${record.shopId}|${record.variantId}`;
        const previous = staffStore.shelfLocations.get(key) ?? null;
        staffStore.shelfLocations.set(key, record);
        staffStore.shelfHistory.push({ shopId: record.shopId, variantId: record.variantId, from: previous?.location ?? null, to: record.location, by: record.updatedBy, at: record.updatedAt });
        return previous;
      },
    };
  }
  if (paymentsStore) {
    repos.payments = {
      nextId() { return `pay-${++paymentsStore.seq}`; },
      async getById(id) { return paymentsStore.payments.get(id) ?? null; },
      async listByOrder(orderId) {
        return [...paymentsStore.payments.values()].filter((p) => p.orderId === orderId).sort((a, c) => a.recordedAt.localeCompare(c.recordedAt));
      },
      async insert(record) { paymentsStore.payments.set(record.id, record); return record; },
      async save(record) { paymentsStore.payments.set(record.id, record); return record; },
    };
  }
  if (reviewsStore) {
    repos.reviews = {
      nextId() { return `rev-${++reviewsStore.seq}`; },
      async getById(id) { return reviewsStore.reviews.get(id) ?? null; },
      async listByToShop(shopId) { return [...reviewsStore.reviews.values()].filter((r) => r.toShopId === shopId); },
      async findByOrderAndFrom(orderId, fromShopId) {
        return [...reviewsStore.reviews.values()].find((r) => r.orderId === orderId && r.fromShopId === fromShopId) ?? null;
      },
      async insert(record) { reviewsStore.reviews.set(record.id, record); return record; },
      async save(record) { reviewsStore.reviews.set(record.id, record); return record; },
      async setSnapshot(shopId, snapshot) { reviewsStore.snapshots.set(shopId, snapshot); return snapshot; },
      async getSnapshot(shopId) { return reviewsStore.snapshots.get(shopId) ?? null; },
    };
  }
  if (catalogueStore) {
    repos.catalogue = {
      nextId(prefix) { return `${prefix}-${++catalogueStore.seq}`; },
      products: {
        async getById(id) { return catalogueStore.products.get(id) ?? null; },
        async listAll() { return [...catalogueStore.products.values()]; },
        async insert(record) { catalogueStore.products.set(record.id, record); return record; },
      },
      variants: {
        async getById(id) { return catalogueStore.variants.get(id) ?? null; },
        async listAll() { return [...catalogueStore.variants.values()]; },
        async insert(record) { catalogueStore.variants.set(record.id, record); return record; },
        async save(record) { catalogueStore.variants.set(record.id, record); return record; },
      },
      aliases: {
        async listAll() { return [...catalogueStore.aliases.values()]; },
        async insert(record) { catalogueStore.aliases.set(record.id, record); return record; },
      },
      shopVariants: {
        async get(shopId, variantId) { return catalogueStore.shopVariants.get(`${shopId}|${variantId}`) ?? null; },
        async set(shopId, variantId, record) { catalogueStore.shopVariants.set(`${shopId}|${variantId}`, record); return record; },
        async listByShop(shopId) {
          return [...catalogueStore.shopVariants.entries()]
            .filter(([k]) => k.startsWith(`${shopId}|`))
            .map(([k, record]) => ({ variantId: k.split('|')[1], ...record }));
        },
      },
    };
  }
  if (supplierStore) {
    repos.inventory = {
      nextId(prefix = 'mov') { return `${prefix}-${++supplierStore.seq}`; },
      async listMovements({ shopId, variantId } = {}) {
        return supplierStore.movements.filter((m) => m.shopId === shopId && (!variantId || m.variantId === variantId));
      },
      async getProjection(shopId, variantId) { return supplierStore.stock.get(`${shopId}|${variantId}`) ?? 0; },
      async listProjectionKeys(shopId) {
        return [...supplierStore.stock.keys()].filter((k) => k.startsWith(`${shopId}|`)).map((k) => k.split('|')[1]);
      },
      // Movement insert + projection upsert as one step (SDD §11).
      async appendMovementRecord(record) {
        supplierStore.movements.push(record);
        supplierStore.stock.set(`${record.shopId}|${record.variantId}`, record.balance);
        return record;
      },
      async getMovement(id) { return supplierStore.movements.find((m) => m.id === id) ?? null; },
      async saveMovement(record) {
        const i = supplierStore.movements.findIndex((m) => m.id === record.id);
        if (i >= 0) supplierStore.movements[i] = record; else supplierStore.movements.push(record);
        return record;
      },
      async getLowStockFlags(shopId) {
        const state = supplierStore.lowStockState ?? (supplierStore.lowStockState = new Map());
        const out = new Map();
        for (const [k, flag] of state.entries()) {
          if (k.startsWith(`${shopId}|`)) out.set(k.split('|').slice(1).join('|'), flag);
        }
        return out;
      },
      async setLowStockFlag(shopId, variantId, flag) {
        const state = supplierStore.lowStockState ?? (supplierStore.lowStockState = new Map());
        const key = `${shopId}|${variantId}`;
        if (flag === null) state.delete(key); else state.set(key, flag);
        return flag;
      },
      async addReconciliationSession(session) { (supplierStore.reconciliationSessions ??= []).push(session); return session; },
      async listReconciliationSessions() { return [...(supplierStore.reconciliationSessions ?? [])]; },
      lowStockState: supplierStore.lowStockState ?? (supplierStore.lowStockState = new Map()),
    };
    repos.supplier = {
      nextId(prefix) { return `${prefix}-${++supplierStore.seq}`; },
      areas: {
        async listByShop(shopId) { return [...(supplierStore.areas.get(shopId) ?? [])]; },
        async setForShop(shopId, list) { supplierStore.areas.set(shopId, list); return list; },
        async listAll() { return [...supplierStore.areas.entries()].map(([shopId, areas]) => ({ shopId, areas })); },
      },
      availability: {
        async get(shopId, variantId) { return supplierStore.availability.get(`${shopId}|${variantId}`) ?? null; },
        async set(record) { supplierStore.availability.set(`${record.shopId}|${record.variantId}`, record); return record; },
      },
      requests: {
        async getById(id) { return supplierStore.requests.get(id) ?? null; },
        async listAll() { return [...supplierStore.requests.values()]; },
        async insert(record) { supplierStore.requests.set(record.id, record); return record; },
        async save(record) { supplierStore.requests.set(record.id, record); return record; },
      },
      bids: {
        async getById(id) { return supplierStore.bids.get(id) ?? null; },
        async listAll() { return [...supplierStore.bids.values()]; },
        async insert(record) { supplierStore.bids.set(record.id, record); return record; },
        async save(record) { supplierStore.bids.set(record.id, record); return record; },
      },
      orders: {
        async getById(id) { return supplierStore.orders.get(id) ?? null; },
        async listAll() { return [...supplierStore.orders.values()]; },
        async insert(record) { supplierStore.orders.set(record.id, record); return record; },
        async save(record) { supplierStore.orders.set(record.id, record); return record; },
      },
      discrepancies: {
        async getById(id) { return supplierStore.discrepancies.get(id) ?? null; },
        async listByOrder(orderId) { return [...supplierStore.discrepancies.values()].filter((d) => d.orderId === orderId); },
        async listAll() { return [...supplierStore.discrepancies.values()]; },
        async insert(record) { supplierStore.discrepancies.set(record.id, record); return record; },
        async save(record) { supplierStore.discrepancies.set(record.id, record); return record; },
      },
      locationGrants: {
        async get(orderId) { return supplierStore.locationGrants.get(orderId) ?? null; },
        async set(grant) { supplierStore.locationGrants.set(grant.orderId, grant); return grant; },
        async listAll() { return [...supplierStore.locationGrants.values()]; },
      },
      consent: {
        async get(shopId) { return supplierStore.locationConsent.get(shopId) ?? null; },
        async set(shopId, value) { supplierStore.locationConsent.set(shopId, value); return value; },
      },
      sellingPrices: {
        async get(shopId, variantId) { return supplierStore.sellingPrices.get(`${shopId}|${variantId}`) ?? null; },
        async set(shopId, variantId, paise) { supplierStore.sellingPrices.set(`${shopId}|${variantId}`, paise); return paise; },
      },
      catalogueSeed: {
        async get(variantId) { return supplierStore.catalogue.get(variantId) ?? null; },
      },
    };
  }
  if (notifyStore) {
    repos.notifications = {
      nextId() { return `ntf-${++notifyStore.seq}`; },
      async insert(record) { notifyStore.notifications.push(record); return record; },
      async listByShop(shopId, { unreadOnly = false, limit = 50 } = {}) {
        return notifyStore.notifications
          .filter((n) => n.shopId === shopId && (!unreadOnly || !n.read))
          .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
          .slice(0, limit);
      },
      async markRead(shopId, ids) {
        let updated = 0;
        for (const n of notifyStore.notifications) {
          if (n.shopId !== shopId || n.read) continue;
          if (ids && !ids.includes(n.id)) continue;
          n.read = true;
          updated += 1;
        }
        return updated;
      },
    };
  }
  // Push token registrations (T-AWS-12): token-keyed upsert so re-registering
  // the same device never duplicates rows.
  const pushTokenRows = new Map();
  repos.pushTokens = {
    async upsert(rec) {
      const existing = pushTokenRows.get(rec.token);
      if (existing) { Object.assign(existing, rec); return existing; }
      pushTokenRows.set(rec.token, { ...rec });
      return rec;
    },
    async listByShop(shopId) {
      return [...pushTokenRows.values()].filter((r) => r.shopId === shopId);
    },
  };
  return repos;
}

function membershipFromRow(row) {
  return {
    id: row.id,
    shopId: row.shop_id,
    userId: row.user_id ?? null,
    mobile: row.mobile_e164 ?? null,
    name: null, // 0001 users has no display-name column (schema gap noted)
    perms: (() => { try { const v = Array.isArray(row.permissions) ? row.permissions : JSON.parse(row.permissions ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })(),
    status: SKEL_STATUS[row.status] ?? row.status,
    invitedBy: row.invited_by ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

export function createAuroraRepositories(client, backings = {}) {
  const uuid = () => globalThis.crypto?.randomUUID?.() ?? `uuid-${Date.now()}-${Math.random()}`;
  async function userIdForMobile(mobileE164) {
    const existing = await client.execute(
      'SELECT id FROM users WHERE mobile_e164 = :mobile',
      [param('mobile', mobileE164)],
    );
    if (existing.records?.length) return rowToObject(existing).id;
    const id = uuid();
    await client.execute(
      'INSERT INTO users (id, mobile_e164) VALUES (:id, :mobile)',
      [param('id', id), param('mobile', mobileE164)],
    );
    return id;
  }
  const MEMBERSHIP_SELECT = `
    SELECT m.id, m.shop_id, m.user_id, u.mobile_e164, m.permissions, m.status, m.created_at, m.updated_at
    FROM shop_memberships m JOIN users u ON u.id = m.user_id`;
  // Aurora-backed for every aggregate (T-AWS-04 completion, Batch 1):
  // no memory fallback remains in this factory — a missing parent row or
  // unconfigured client fails loudly instead of silently keeping state
  // in-process. Memory repositories are selected only when Aurora env is
  // absent (createStores in index.mjs). Parent rows (users/shops/
  // supplier_profiles/products/variants) are owned by onboarding +
  // catalogue flows; inserts FK-reference them (seeded explicitly in
  // integration tests).
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
  // Client-supplied variantIds must be catalogue UUIDs before they reach a
  // uuid column insert: a local seed slug (v-oil) otherwise surfaces as a
  // cryptic Aurora 42804 (text→uuid) instead of a clean validation error.
  function assertUuidVariantId(variantId) {
    if (!isUuid(variantId)) throw new ApiError(400, 'VALIDATION', `unknown variantId: ${variantId ?? ''} is not a catalogue variant`);
  }
  const jparse = (v, dflt) => {
    if (v == null) return dflt;
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return dflt; }
  };
  async function q(sql, params = [], txId) {
    return client.execute(sql, params, txId ? { transactionId: txId } : {});
  }
  async function one(sql, params = [], txId) {
    const res = await q(sql, params, txId);
    return res.records?.length ? rowToObject(res) : null;
  }
  async function many(sql, params = [], txId) {
    return rowsToObjects(await q(sql, params, txId));
  }
  const tx = (fn) => client.withTransaction((txId) => fn(txId));
  async function resolveUserUuid(ref, txId) {
    if (!ref) return null;
    const row = await one('SELECT id FROM users WHERE cognito_sub = :r OR id::text = :r LIMIT 1', [param('r', ref)], txId);
    return row ? row.id : null;
  }
  const profileCache = new Map();
  async function profileIdForShop(shopId, txId) {
    if (!shopId) return null;
    if (!txId && profileCache.has(shopId)) return profileCache.get(shopId);
    const shop = await one(
      'SELECT id, supplier_profile_id, owner_user_id, name FROM shops WHERE id::text = :shopId',
      [param('shopId', shopId)], txId,
    );
    if (!shop) return null;
    let pid = shop.supplier_profile_id;
    if (!pid) {
      pid = uuid();
      await q(
        'INSERT INTO supplier_profiles (id, user_id, business_name) VALUES (:id, :uid, :name)',
        [param('id', pid), param('uid', shop.owner_user_id), param('name', shop.name || 'Supplier')], txId,
      );
      await q('UPDATE shops SET supplier_profile_id = :pid WHERE id::text = :id', [param('pid', pid), param('id', shop.id)], txId);
    }
    if (!txId) profileCache.set(shopId, pid);
    return pid;
  }
  async function shopIdForProfile(profileId) {
    if (!profileId) return null;
    const row = await one('SELECT id FROM shops WHERE supplier_profile_id::text = :pid LIMIT 1', [param('pid', profileId)]);
    return row ? row.id : null;
  }
  function productFromRow(row) {
    return { id: row.id, name: row.name ?? row.canonical_code, brand: row.brand ?? null, category: row.category, status: row.status };
  }
  function variantStatusToDb(status) {
    if (status === 'Inactive') return 'Deprecated';
    if (status === 'Provisional') return 'Provisional';
    return 'Active';
  }
  function variantFromRow(row) {
    return {
      id: row.id, productId: row.product_id, packSize: row.pack_size_value, packUnit: row.pack_size_unit,
      status: row.status === 'Deprecated' ? 'Inactive' : row.status,
      provisional: row.status === 'Provisional',
      ownerShopId: row.owner_shop_id ?? null,
      displayName: row.display_name ?? undefined,
    };
  }
  function movementFromRow(row) {
    return {
      id: row.id, shopId: row.shop_id, variantId: row.variant_id, delta: Number(row.qty_delta),
      type: row.movement_type, source: row.source_type, reason: row.reason,
      actor: row.actor_user_id, orderId: row.source_id,
      balance: Number(row.resulting_balance_after ?? 0), negativeStock: row.negative_stock_flag ?? false,
      at: row.created_at, reverses: row.reverses_movement_id ?? null, reversedBy: undefined,
    };
  }
  const PAY_STATUS_FROM_DB = { Recorded: 'Recorded', Acknowledged: 'Acknowledged', Disputed: 'Disputed', 'Reversed-by-Agreement': 'Reversed' };
  function paymentStatusToDb(status) {
    return status === 'Reversed' ? 'Reversed-by-Agreement' : (status ?? 'Recorded');
  }
  function paymentFromRow(row) {
    return {
      id: row.id, orderId: row.order_id, fromShopId: row.from_shop_id, toShopId: row.to_shop_id,
      amountPaise: Number(row.amount_paise), method: row.mode, note: row.reference_text,
      status: PAY_STATUS_FROM_DB[row.status] ?? row.status, kind: row.kind ?? 'Payment',
      reversesId: row.reverses_id ?? null, recordedBy: row.recorded_by, recorderShopId: row.recorder_shop_id,
      recordedAt: row.paid_at ?? row.created_at, acknowledgedBy: row.acknowledged_by,
      acknowledgedAt: row.acknowledged_at, disputeReason: row.dispute_reason,
      disputedBy: undefined, disputedAt: undefined,
    };
  }
  async function assembleReview(row) {
    const versions = await many(
      'SELECT * FROM review_versions WHERE review_id::text = :id ORDER BY version_no ASC',
      [param('id', row.id)],
    );
    const report = await one(
      'SELECT * FROM review_reports WHERE review_id::text = :id ORDER BY created_at DESC LIMIT 1',
      [param('id', row.id)],
    );
    return {
      id: row.id, orderId: row.order_id, authorUserId: row.author_user_id,
      fromShopId: row.from_shop_id, toShopId: row.target_ref, direction: row.author_role,
      ratings: jparse(row.ratings, {}), comment: row.comment,
      discrepancyId: row.discrepancy_id ?? null,
      version: row.current_version, status: row.moderation_status,
      history: versions.map((v) => ({ version: v.version_no, ratings: jparse(v.ratings, {}), comment: v.comment, at: v.created_at })),
      reportedBy: report?.reporter_user_id ?? null,
      reportReason: report?.reason ?? null,
      reportedAt: report?.created_at ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  function areaFromRow(row, shopId) {
    return {
      id: row.id, shopId, label: row.label ?? null,
      lat: Number(row.lat), lng: Number(row.lng), radiusKm: Number(row.radius_km),
      updatedAt: row.updated_at,
    };
  }
  async function insertArea(txId, profileId, area) {
    await q(
      `INSERT INTO supplier_service_areas (id, supplier_profile_id, label, lat, lng, radius_km, created_at, updated_at)
       VALUES (:id, :pid, :label, :lat, :lng, :radiusKm, :at, :at)`,
      [param('id', isUuid(area.id) ? area.id : uuid()), param('pid', profileId),
       param('label', area.label ?? null), param('lat', area.lat), param('lng', area.lng),
       param('radiusKm', area.radiusKm), param('at', area.updatedAt ?? null)],
      txId,
    );
  }
  async function assembleGrant(row) {
    const order = await one('SELECT retailer_shop_id, supplier_profile_id FROM orders WHERE id::text = :id', [param('id', row.order_id)]);
    return {
      orderId: row.order_id,
      retailerShopId: order?.retailer_shop_id ?? null,
      supplierShopId: order ? await shopIdForProfile(order.supplier_profile_id) : null,
      location: { lat: row.location_lat, lng: row.location_lng },
      precision: row.precision ?? null,
      scope: row.scope,
      status: row.grant_status ?? 'Active',
      grantedAt: row.granted_at,
      expiredAt: row.revoked_at ?? null,
    };
  }
  const REQUEST_STATUS_TO_DB = {
    Draft: 'Draft', Open: 'Open for Bids', Closed: 'Closed (Bidding Ended)',
    Cancelled: 'Cancelled', Awarded: 'Awarded (Order Created)', Completed: 'Completed',
  };
  const REQUEST_STATUS_FROM_DB = {
    Draft: 'Draft', 'Open for Bids': 'Open', 'Closed (Bidding Ended)': 'Closed',
    Cancelled: 'Cancelled', 'Awarded (Order Created)': 'Awarded', Completed: 'Completed',
  };
  function requestStatusToDb(status) { return REQUEST_STATUS_TO_DB[status] ?? 'Draft'; }
  function requestSkeleton(request) {
    return {
      title: request.title ?? null, preciseLocation: request.preciseLocation ?? null,
      originRequestId: request.originRequestId ?? null, createdBy: request.createdBy ?? null,
      history: request.history ?? [],
    };
  }
  async function insertRequestItems(txId, request) {
    for (const item of request.items ?? []) {
      assertUuidVariantId(item.variantId);
      await q(
        'INSERT INTO procurement_request_items (id, request_id, variant_id, requested_qty, brand_required_text) VALUES (:id, :requestId, :variantId, :qty, NULL)',
        [param('id', uuid()), param('requestId', request.id), param('variantId', item.variantId), param('qty', item.qty)],
        txId,
      );
    }
  }
  async function resolveRoundId(requestId, roundNo, txId, fallback = {}) {
    const existing = await one(
      'SELECT id FROM bidding_rounds WHERE request_id::text = :requestId AND round_no = :roundNo',
      [param('requestId', requestId), param('roundNo', roundNo)], txId,
    );
    if (existing) return existing.id;
    const id = uuid();
    const deadline = fallback.bidDeadline ?? fallback.acceptDeadline ?? new Date(Date.now() + 24 * 3600e3).toISOString();
    await q(
      `INSERT INTO bidding_rounds (id, request_id, round_no, bid_deadline_at, acceptance_deadline_at, status)
       VALUES (:id, :requestId, :roundNo, :bidDeadline, :acceptDeadline, 'Open')`,
      [param('id', id), param('requestId', requestId), param('roundNo', roundNo),
       param('bidDeadline', deadline), param('acceptDeadline', fallback.acceptDeadline ?? deadline)],
      txId,
    );
    return id;
  }
  async function assembleRequest(row) {
    const items = await many(
      'SELECT * FROM procurement_request_items WHERE request_id::text = :id ORDER BY id ASC',
      [param('id', row.id)],
    );
    const rounds = await many(
      'SELECT * FROM bidding_rounds WHERE request_id::text = :id ORDER BY round_no ASC',
      [param('id', row.id)],
    );
    const current = rounds.length ? rounds[rounds.length - 1] : null;
    const sk = jparse(row.skeleton_json, {});
    return {
      id: row.id, retailerShopId: row.retailer_shop_id, title: sk.title ?? null,
      items: items.map((i) => ({ variantId: i.variant_id, qty: Number(i.requested_qty) })),
      deliveryPoint: { lat: row.delivery_lat, lng: row.delivery_lng },
      preciseLocation: sk.preciseLocation ?? null,
      closesAt: current?.bid_deadline_at ?? row.created_at,
      acceptByAt: current?.acceptance_deadline_at ?? null,
      status: REQUEST_STATUS_FROM_DB[row.status] ?? row.status,
      round: current?.round_no ?? 1,
      originRequestId: sk.originRequestId ?? null,
      createdAt: row.created_at, createdBy: sk.createdBy ?? row.created_by ?? null,
      history: sk.history ?? [],
    };
  }
  function bidStatusToDb(status) {
    if (status === 'Selected' || status === 'Withdrawn' || status === 'Expired') return status;
    return 'Submitted'; // Current + Superseded are version-derived on read
  }
  function latestFromRows(rows) {
    const latest = new Map();
    for (const row of rows) {
      const key = `${row.round_id}|${row.supplier_profile_id}`;
      latest.set(key, Math.max(latest.get(key) ?? 0, row.version_no ?? 1));
    }
    return latest;
  }
  async function latestBidVersions() {
    return latestFromRows(await many('SELECT round_id, supplier_profile_id, version_no FROM supplier_bids'));
  }
  async function insertBidItems(txId, bid) {
    for (const item of bid.items ?? []) {
      await q(
        'INSERT INTO supplier_bid_items (id, bid_id, variant_id, qty_available, unit_price_paise) VALUES (:id, :bidId, :variantId, :qty, :price)',
        [param('id', uuid()), param('bidId', bid.id), param('variantId', item.variantId),
         param('qty', item.availQty), param('price', item.unitPaise)],
        txId,
      );
    }
  }
  async function assembleBid(row, latest) {
    const items = await many('SELECT * FROM supplier_bid_items WHERE bid_id::text = :id ORDER BY id ASC', [param('id', row.id)]);
    const reqItems = await many('SELECT variant_id, requested_qty FROM procurement_request_items WHERE request_id::text = :id', [param('id', row.request_id)]);
    const wanted = new Map(reqItems.map((i) => [i.variant_id, Number(i.requested_qty)]));
    const key = `${row.round_id}|${row.supplier_profile_id}`;
    const isLatest = (latest.get(key) ?? row.version_no) === row.version_no;
    return {
      id: row.id, requestId: row.request_id, round: row.round_no,
      supplierShopId: await shopIdForProfile(row.supplier_profile_id),
      version: row.version_no,
      status: row.status === 'Selected' ? 'Selected'
        : row.status === 'Withdrawn' ? 'Withdrawn'
        : row.status === 'Expired' ? 'Expired'
        : (isLatest ? 'Current' : 'Superseded'),
      items: items.map((i) => ({
        variantId: i.variant_id, availQty: Number(i.qty_available), unitPaise: Number(i.unit_price_paise),
        overRequested: Number(i.qty_available) > (wanted.get(i.variant_id) ?? 0),
      })),
      deliveryEstimateAt: row.delivery_estimate_text,
      validUntilAt: row.acceptance_deadline_at,
      submittedBy: row.submitted_by, createdAt: row.created_at,
    };
  }
  function orderSkeleton(order) {
    return {
      round: order.round ?? null, unfulfilledItems: order.unfulfilledItems ?? [],
      deliveryPoint: order.deliveryPoint ?? null, preciseLocation: order.preciseLocation ?? null,
      deliveryEstimateAt: order.deliveryEstimateAt ?? null, acceptByAt: order.acceptByAt ?? null,
      cancelledBy: order.cancelledBy ?? null,
    };
  }
  async function insertOrderItems(txId, order) {
    for (const item of order.items ?? []) {
      await q(
        `INSERT INTO order_items (id, order_id, variant_id, committed_qty, unit_price_paise,
           dispatched_cum, received_verified_cum, cancelled_adjusted_cum)
         VALUES (:id, :orderId, :variantId, :committed, :price, :dispatched, :received, :cancelled)`,
        [param('id', uuid()), param('orderId', order.id), param('variantId', item.variantId),
         param('committed', item.committedQty), param('price', item.unitPaise),
         param('dispatched', item.dispatchedQty ?? 0), param('received', item.receivedQty ?? 0),
         param('cancelled', item.cancelledQty ?? 0)],
        txId,
      );
    }
  }
  async function insertHistoryRows(txId, order, offset, actors) {
    const entries = (order.history ?? []).slice(offset);
    for (let i = 0; i < entries.length; i++) {
      const h = entries[i];
      await q(
        `INSERT INTO order_status_history (id, order_id, from_status, to_status, actor_user_id, reason, created_at)
         VALUES (:id, :orderId, :from, :to, :actor, :reason, :at)`,
        [param('id', uuid()), param('orderId', order.id), param('from', h.from ?? null), param('to', h.to),
         param('actor', actors[i] ?? null), param('reason', h.reason ?? null), param('at', h.at)],
        txId,
      );
    }
  }
  async function countRows(table, orderId) {
    const row = await one(`SELECT COUNT(*) AS n FROM ${table} WHERE order_id::text = :id`, [param('id', orderId)]);
    return Number(row?.n ?? 0);
  }
  async function syncDispatches(txId, order) {
    const existing = await countRows('deliveries', order.id);
    const dispatches = order.dispatches ?? [];
    for (let i = existing; i < dispatches.length; i++) {
      const d = dispatches[i];
      const deliveryId = uuid();
      await q(
        `INSERT INTO deliveries (id, order_id, supplier_dispatch_ref, delay_note, status, dispatched_at)
         VALUES (:id, :orderId, :ref, :delayNote, 'Dispatched', :at)`,
        [param('id', deliveryId), param('orderId', order.id), param('ref', d.personnelRef ?? null),
         param('delayNote', d.delayNote ?? null), param('at', d.at ?? order.updatedAt)],
        txId,
      );
      for (const load of d.loads ?? []) {
        await q(
          'INSERT INTO delivery_items (id, delivery_id, variant_id, dispatched_qty) VALUES (:id, :deliveryId, :variantId, :qty)',
          [param('id', uuid()), param('deliveryId', deliveryId), param('variantId', load.variantId), param('qty', load.qty)],
          txId,
        );
      }
    }
  }
  async function syncAdjustments(txId, order, adjActors) {
    for (const adj of order.adjustments ?? []) {
      await q(
        `INSERT INTO payable_adjustments (id, order_id, delta_paise, source_ref, reason, actor_user_id, created_at)
         VALUES (:id, :orderId, :delta, :kind, :reason, :actor, :at)
         ON CONFLICT (id) DO NOTHING`,
        [param('id', isUuid(adj.id) ? adj.id : uuid()), param('orderId', order.id),
         param('delta', adj.amountPaise), param('kind', adj.kind ?? null), param('reason', adj.reason ?? null),
         param('actor', adjActors.get(adj.id) ?? null), param('at', adj.at)],
        txId,
      );
    }
  }
  async function syncReceipts(txId, order, receiptActors) {
    const outstanding = (order.items ?? []).reduce((s, i) => s + ((i.committedQty ?? 0) - (i.receivedQty ?? 0) - (i.cancelledQty ?? 0)), 0);
    const receiptKind = outstanding === 0 ? 'Full' : 'Partial';
    for (const receipt of order.receipts ?? []) {
      const existing = await one('SELECT id FROM delivery_receipts WHERE id::text = :id', [param('id', receipt.id)], txId);
      if (existing) continue;
      let delivery = await one('SELECT id FROM deliveries WHERE order_id::text = :orderId ORDER BY dispatched_at DESC, id DESC LIMIT 1', [param('orderId', order.id)], txId);
      if (!delivery) {
        const id = uuid();
        await q(
          `INSERT INTO deliveries (id, order_id, supplier_dispatch_ref, delay_note, status, dispatched_at)
           VALUES (:id, :orderId, NULL, NULL, 'Dispatched', :at)`,
          [param('id', id), param('orderId', order.id), param('at', receipt.at)],
          txId,
        );
        delivery = { id };
      }
      await q(
        `INSERT INTO delivery_receipts (id, delivery_id, order_id, received_by, received_at, receipt_kind, extra_qty_flag, idempotency_key)
         VALUES (:id, :deliveryId, :orderId, :receivedBy, :at, :kind, :extraFlag, :idemKey)`,
        [param('id', receipt.id), param('deliveryId', delivery.id), param('orderId', order.id), param('receivedBy', receiptActors.get(receipt.id) ?? null),
         param('at', receipt.at), param('kind', receiptKind),
         param('extraFlag', (receipt.lines ?? []).some((l) => l.extra)), param('idemKey', receipt.id)],
        txId,
      );
      const dispatchedByVariant = new Map((order.items ?? []).map((i) => [i.variantId, i.dispatchedQty ?? 0]));
      for (const line of receipt.lines ?? []) {
        await q(
          `INSERT INTO delivery_receipt_items
             (id, receipt_id, variant_id, verified_received_qty, damaged_qty, extra_qty, dispatched_qty_snapshot, movement_id, note)
           VALUES (:id, :receiptId, :variantId, :received, :damaged, :extra, :snapshot, :movementId, :note)`,
          [param('id', uuid()), param('receiptId', receipt.id), param('variantId', line.variantId),
           param('received', line.receivedQty ?? 0), param('damaged', line.damagedQty ?? 0),
           param('extra', line.extraQty ?? 0), param('snapshot', dispatchedByVariant.get(line.variantId) ?? 0),
           param('movementId', isUuid(line.movementId) ? line.movementId : null), param('note', line.note ?? null)],
          txId,
        );
      }
    }
  }
  async function assembleOrder(row) {
    const sk = jparse(row.skeleton_json, {});
    const itemRows = await many('SELECT * FROM order_items WHERE order_id::text = :id ORDER BY id ASC', [param('id', row.id)]);
    const reqItems = row.request_id
      ? await many('SELECT variant_id, requested_qty FROM procurement_request_items WHERE request_id::text = :id', [param('id', row.request_id)])
      : [];
    const requested = new Map(reqItems.map((i) => [i.variant_id, Number(i.requested_qty)]));
    const historyRows = await many('SELECT * FROM order_status_history WHERE order_id::text = :id ORDER BY created_at ASC, id ASC', [param('id', row.id)]);
    const deliveryRows = await many('SELECT * FROM deliveries WHERE order_id::text = :id ORDER BY dispatched_at ASC, id ASC', [param('id', row.id)]);
    const dispatches = [];
    const delayNotes = [];
    for (const d of deliveryRows) {
      const loads = await many('SELECT * FROM delivery_items WHERE delivery_id::text = :id ORDER BY id ASC', [param('id', d.id)]);
      dispatches.push({
        at: d.dispatched_at,
        loads: loads.map((l) => ({ variantId: l.variant_id, qty: Number(l.dispatched_qty ?? 0) })),
        delayNote: d.delay_note ?? null, personnelRef: d.supplier_dispatch_ref ?? null,
      });
      if (d.delay_note) delayNotes.push(d.delay_note);
    }
    const receiptRows = await many('SELECT * FROM delivery_receipts WHERE delivery_id IN (SELECT id FROM deliveries WHERE order_id::text = :id) ORDER BY received_at ASC, id ASC', [param('id', row.id)]);
    const receipts = [];
    for (const r of receiptRows) {
      const lines = await many('SELECT * FROM delivery_receipt_items WHERE receipt_id::text = :id ORDER BY id ASC', [param('id', r.id)]);
      receipts.push({
        id: r.id, orderId: row.id, retailerShopId: row.retailer_shop_id,
        lines: lines.map((l) => ({
          variantId: l.variant_id, receivedQty: Number(l.verified_received_qty ?? 0), damagedQty: Number(l.damaged_qty ?? 0),
          extraQty: Number(l.extra_qty ?? 0), extra: Number(l.extra_qty ?? 0) > 0, note: l.note,
          movementId: l.movement_id ?? undefined,
        })),
        recordedBy: r.received_by, at: r.received_at,
      });
    }
    const adjRows = await many('SELECT * FROM payable_adjustments WHERE order_id::text = :id ORDER BY created_at ASC, id ASC', [param('id', row.id)]);
    return {
      id: row.id, requestId: row.request_id, round: sk.round ?? null, bidId: row.bid_id,
      retailerShopId: row.retailer_shop_id,
      supplierShopId: await shopIdForProfile(row.supplier_profile_id),
      status: row.status,
      items: itemRows.map((i) => ({
        variantId: i.variant_id, committedQty: Number(i.committed_qty), unitPaise: Number(i.unit_price_paise),
        requestedQty: requested.get(i.variant_id) ?? Number(i.committed_qty),
        shortfallQty: (requested.get(i.variant_id) ?? Number(i.committed_qty)) - Number(i.committed_qty),
        dispatchedQty: Number(i.dispatched_cum ?? 0), receivedQty: Number(i.received_verified_cum ?? 0),
        cancelledQty: Number(i.cancelled_adjusted_cum ?? 0),
      })),
      unfulfilledItems: sk.unfulfilledItems ?? [],
      deliveryPoint: sk.deliveryPoint ?? null, preciseLocation: sk.preciseLocation ?? null,
      deliveryEstimateAt: sk.deliveryEstimateAt ?? null, acceptByAt: sk.acceptByAt ?? null,
      basisPaise: Number(row.total_payable_basis_paise ?? 0),
      adjustments: adjRows.map((a) => ({
        id: a.id, orderId: row.id, kind: a.source_ref, amountPaise: Number(a.delta_paise),
        reason: a.reason, actorShopId: a.actor_user_id, at: a.created_at,
      })),
      dispatches, delayNotes, receipts,
      history: historyRows.map((h) => ({ from: h.from_status, to: h.to_status, actor: h.actor_user_id, at: h.created_at, reason: h.reason })),
      cancelledBy: sk.cancelledBy ?? null, cancelReason: row.cancel_reason ?? null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
  const DISC_EVENT_STATUS = { Reported: 'Open', Responded: 'Responded', Resolved: 'Resolved', Escalated: 'Escalated', Closed: 'Closed' };
  async function insertDiscrepancyEvents(txId, disc, actors) {
    const history = disc.history ?? [];
    for (let i = 0; i < history.length; i++) {
      const entry = history[i];
      const eventType = i === 0 ? 'Reported' : (DISC_EVENT_STATUS[entry.to] ? entry.to : 'Reported');
      const isResponded = eventType === 'Responded' && disc.response;
      const isResolved = eventType === 'Resolved' && disc.resolution;
      await q(
        `INSERT INTO discrepancy_events
           (id, discrepancy_id, event, actor_user_id, note, remedy_type, remedy_qty, remedy_amount_paise,
            proposed_remedy, remedy_state, replacement_receipt_id, created_at)
         VALUES (:id, :discId, :eventType, :actor, :note, :remedyType, :remedyQty, :remedyAmount,
                 :proposedRemedy, :remedyState, :replacementReceiptId, :at)`,
        [param('id', uuid()), param('discId', disc.id), param('eventType', eventType),
         param('actor', actors[i] ?? null),
         param('note', isResponded ? (disc.response.text ?? null) : isResolved ? (disc.resolution.note ?? entry.reason ?? null) : (entry.reason ?? null)),
         param('remedyType', isResolved ? (disc.resolution.remedyType ?? null) : null),
         param('remedyQty', isResolved ? (disc.resolution.qtyAdjustment ?? null) : null),
         param('remedyAmount', isResolved ? (disc.resolution.payableAdjustmentPaise ?? null) : null),
         param('proposedRemedy', isResponded ? (disc.response.proposedRemedy ?? null) : null),
         param('remedyState', isResolved ? (disc.resolution.remedyState ?? null) : null),
         param('replacementReceiptId', isResolved && isUuid(disc.resolution.replacementReceiptId) ? disc.resolution.replacementReceiptId : null),
         param('at', entry.at)],
        txId,
      );
    }
  }
  async function assembleDiscrepancy(row) {
    const items = await many('SELECT * FROM discrepancy_items WHERE discrepancy_id::text = :id ORDER BY id ASC', [param('id', row.id)]);
    const events = await many('SELECT * FROM discrepancy_events WHERE discrepancy_id::text = :id ORDER BY created_at ASC, id ASC', [param('id', row.id)]);
    const order = await one('SELECT retailer_shop_id, supplier_profile_id FROM orders WHERE id::text = :id', [param('id', row.order_id)]);
    const first = items[0] ?? null;
    const responded = [...events].reverse().find((e) => e.event === 'Responded') ?? null;
    const resolved = [...events].reverse().find((e) => e.event === 'Resolved') ?? null;
    return {
      id: row.id, orderId: row.order_id, receiptId: row.receipt_id,
      retailerShopId: order?.retailer_shop_id ?? null,
      supplierShopId: order ? await shopIdForProfile(order.supplier_profile_id) : null,
      variantId: first?.variant_id ?? null, type: row.dtype,
      expectedQty: first ? Number(first.expected_qty ?? 0) : null,
      actualQty: first ? Number(first.actual_qty ?? 0) : null,
      comment: row.comment, photoRefs: jparse(row.photo_refs, []),
      status: row.status,
      response: responded ? { by: responded.actor_user_id, at: responded.created_at, text: responded.note, proposedRemedy: responded.proposed_remedy } : null,
      resolution: resolved ? {
        remedyType: resolved.remedy_type, at: resolved.created_at, by: resolved.actor_user_id, note: resolved.note,
        remedyState: resolved.remedy_state, replacementReceiptId: resolved.replacement_receipt_id,
        qtyAdjustment: resolved.remedy_qty == null ? undefined : Number(resolved.remedy_qty),
        payableAdjustmentPaise: resolved.remedy_amount_paise == null ? undefined : Number(resolved.remedy_amount_paise),
      } : null,
      reportedBy: row.reported_by, createdAt: row.created_at,
      history: events.map((e, i) => ({
        from: i === 0 ? null : DISC_EVENT_STATUS[events[i - 1].event],
        to: DISC_EVENT_STATUS[e.event], actor: e.actor_user_id, at: e.created_at, reason: null,
      })),
    };
  }
  return {
    memberships: {
      nextId() { return uuid(); },
      async getById(id) {
        const res = await client.execute(`${MEMBERSHIP_SELECT} WHERE m.id::text = :id`, [param('id', id)]);
        return res.records?.length ? membershipFromRow(rowToObject(res)) : null;
      },
      async findByShopMobile(shopId, mobile) {
        const res = await client.execute(
          `${MEMBERSHIP_SELECT} WHERE m.shop_id::text = :shopId AND u.mobile_e164 = :mobile ORDER BY m.created_at DESC LIMIT 1`,
          [param('shopId', shopId), param('mobile', mobile)],
        );
        return res.records?.length ? membershipFromRow(rowToObject(res)) : null;
      },
      async listByShop(shopId) {
        const res = await client.execute(
          `${MEMBERSHIP_SELECT} WHERE m.shop_id::text = :shopId ORDER BY m.created_at ASC`,
          [param('shopId', shopId)],
        );
        return rowsToObjects(res).map(membershipFromRow);
      },
      async listActiveByUser(userId) {
        const res = await client.execute(
          `${MEMBERSHIP_SELECT} WHERE (u.cognito_sub = :uid OR u.id::text = :uid) AND m.status = 'Active'`,
          [param('uid', userId)],
        );
        return rowsToObjects(res).map(membershipFromRow);
      },
      async insert(record) {
        const userId = record.userId ?? await userIdForMobile(record.mobile);
        await client.execute(
          `INSERT INTO shop_memberships (id, shop_id, user_id, role, permissions, status)
           VALUES (:id, :shopId, :userId, 'Staff', :perms, :status)`,
          [param('id', record.id), param('shopId', record.shopId), param('userId', userId),
           param('perms', JSON.stringify(record.perms)), param('status', DB_STATUS[record.status] ?? record.status)],
        );
        return { ...record, userId: record.userId ?? userId };
      },
      async save(record) {
        // record.userId may be the actor's Cognito sub (set on accept), but
        // shop_memberships.user_id references users(id). Resolve sub ->
        // internal users.id, linking cognito_sub on the mobile-resolved row
        // created at invite time so listActiveByUser(sub) matches.
        let uid = record.userId;
        if (uid) {
          const bySub = await client.execute('SELECT id::text AS id FROM users WHERE cognito_sub = :sub', [param('sub', uid)]);
          if (bySub.records?.length) {
            uid = rowToObject(bySub).id;
          } else {
            const byId = await client.execute('SELECT id::text AS id FROM users WHERE id::text = :id', [param('id', uid)]);
            if (byId.records?.length) {
              uid = rowToObject(byId).id;
            } else if (record.mobile) {
              const byMobile = await client.execute('SELECT id::text AS id FROM users WHERE mobile_e164 = :mobile', [param('mobile', record.mobile)]);
              if (byMobile.records?.length) {
                uid = rowToObject(byMobile).id;
                await client.execute('UPDATE users SET cognito_sub = :sub WHERE id::text = :id', [param('sub', record.userId), param('id', uid)]);
              }
            }
          }
        }
        await client.execute(
          `UPDATE shop_memberships SET user_id = :userId, permissions = :perms, status = :status, updated_at = now()
           WHERE id::text = :id`,
          [param('id', record.id), param('userId', uid), param('perms', JSON.stringify(record.perms)),
           param('status', DB_STATUS[record.status] ?? record.status)],
        );
        return { ...record, userId: uid ?? record.userId };
      },
    },
    shelf: {
      history: null, // Aurora table is append-only; history is intrinsic
      async getLocation(shopId, variantId) {
        const res = await client.execute(
          `SELECT location_text FROM shelf_locations WHERE shop_id::text = :shopId AND variant_id::text = :variantId
           ORDER BY created_at DESC LIMIT 1`,
          [param('shopId', shopId), param('variantId', variantId)],
        );
        return res.records?.length ? rowToObject(res).location_text : null;
      },
      async put(record) {
        assertUuidVariantId(record.variantId);
        const previous = await this.getLocation(record.shopId, record.variantId);
        await client.execute(
          `INSERT INTO shelf_locations (id, shop_id, variant_id, location_text, rack, shelf)
           VALUES (:id, :shopId, :variantId, :location, :rack, :shelf)`,
          [param('id', uuid()), param('shopId', record.shopId), param('variantId', record.variantId),
           param('location', record.location), param('rack', record.rack ?? null), param('shelf', record.shelf ?? null)],
        );
        return previous;
      },
    },
    catalogue: {
      nextId() { return uuid(); },
      products: {
        async getById(id) {
          const row = await one('SELECT * FROM products WHERE id::text = :id', [param('id', id)]);
          return row ? productFromRow(row) : null;
        },
        async listAll() {
          return (await many('SELECT * FROM products ORDER BY created_at ASC, id ASC')).map(productFromRow);
        },
        async insert(record) {
          await q(
            `INSERT INTO products (id, canonical_code, category, base_unit, status, name, brand)
             VALUES (:id, :code, :category, 'ea', :status, :name, :brand)`,
            [param('id', record.id), param('code', `${record.name}|${record.brand ?? ''}`),
             param('category', record.category ?? 'General'),
             param('status', record.status === 'Provisional' ? 'Provisional' : 'Active'),
             param('name', record.name), param('brand', record.brand ?? null)],
          );
          return record;
        },
      },
      variants: {
        async getById(id) {
          const row = await one('SELECT * FROM product_variants WHERE id::text = :id', [param('id', id)]);
          return row ? variantFromRow(row) : null;
        },
        async listAll() {
          return (await many('SELECT * FROM product_variants ORDER BY created_at ASC, id ASC')).map(variantFromRow);
        },
        async insert(record) {
          const product = await one('SELECT brand FROM products WHERE id::text = :id', [param('id', record.productId)]);
          await q(
            `INSERT INTO product_variants (id, product_id, brand, variant_type, pack_size_value, pack_size_unit, uom, sku_code, status, display_name, owner_shop_id)
             VALUES (:id, :productId, :brand, '', :packSize, :packUnit, :packUnit, :sku, :status, :displayName, :ownerShopId)`,
            [param('id', record.id), param('productId', record.productId),
             param('brand', product?.brand ?? ''), param('packSize', record.packSize),
             param('packUnit', record.packUnit), param('sku', `SKU-${record.id}`),
             param('status', variantStatusToDb(record.status)), param('displayName', record.displayName ?? null),
             param('ownerShopId', record.ownerShopId ?? null)],
          );
          return record;
        },
        async save(record) {
          await q(
            `UPDATE product_variants SET status = :status, display_name = :displayName, owner_shop_id = :ownerShopId WHERE id::text = :id`,
            [param('id', record.id), param('status', variantStatusToDb(record.status)),
             param('displayName', record.displayName ?? null), param('ownerShopId', record.ownerShopId ?? null)],
          );
          return record;
        },
      },
      aliases: {
        async listAll() {
          return (await many('SELECT * FROM product_aliases ORDER BY created_at ASC, id ASC')).map((row) => ({
            id: row.id, variantId: row.variant_id, alias: row.alias_text, aliasNorm: row.alias_norm,
            language: row.language, status: row.status === 'Active' ? 'Approved' : row.status,
          }));
        },
        async insert(record) {
          await q(
            `INSERT INTO product_aliases (id, product_id, variant_id, alias_text, alias_norm, language, status)
             VALUES (:id, NULL, :variantId, :alias, :aliasNorm, :language, :status)`,
            [param('id', record.id), param('variantId', record.variantId), param('alias', record.alias),
             param('aliasNorm', record.aliasNorm), param('language', record.language ?? 'en'),
             param('status', record.status === 'Approved' ? 'Active' : (record.status ?? 'Active'))],
          );
          return record;
        },
      },
      shopVariants: {
        async get(shopId, variantId) {
          const row = await one(
            'SELECT selling_price_paise, low_stock_threshold_qty, provisional FROM shop_variants WHERE shop_id::text = :shopId AND variant_id::text = :variantId',
            [param('shopId', shopId), param('variantId', variantId)],
          );
          return row ? { pricePaise: row.selling_price_paise ?? null, threshold: row.low_stock_threshold_qty ?? 0, provisional: row.provisional ?? false } : null;
        },
        async set(shopId, variantId, record) {
          assertUuidVariantId(variantId);
          await q(
            `INSERT INTO shop_variants (id, shop_id, variant_id, selling_price_paise, low_stock_threshold_qty, provisional)
             VALUES (:id, :shopId, :variantId, :price, :threshold, :provisional)
             ON CONFLICT (shop_id, variant_id) DO UPDATE SET
               selling_price_paise = EXCLUDED.selling_price_paise,
               low_stock_threshold_qty = EXCLUDED.low_stock_threshold_qty,
               provisional = EXCLUDED.provisional`,
            [param('id', uuid()), param('shopId', shopId), param('variantId', variantId),
             param('price', record.pricePaise ?? null), param('threshold', record.threshold ?? 0),
             param('provisional', record.provisional ?? false)],
          );
          return record;
        },
        async listByShop(shopId) {
          return (await many(
            'SELECT variant_id, selling_price_paise, low_stock_threshold_qty, provisional FROM shop_variants WHERE shop_id::text = :shopId',
            [param('shopId', shopId)],
          )).map((row) => ({ variantId: row.variant_id, pricePaise: row.selling_price_paise ?? null, threshold: row.low_stock_threshold_qty ?? 0, provisional: row.provisional ?? false }));
        },
      },
    },
    inventory: {
      nextId() { return uuid(); },
      async addReconciliationSession(session) {
        const actorUuid = await resolveUserUuid(session.actor);
        await q(
          `INSERT INTO reconciliation_sessions (id, shop_id, started_by, started_at, completed_at, lines_json)
           VALUES (:id, :shopId, :actor, :at, :at, :lines)`,
          [param('id', session.id), param('shopId', session.shopId), param('actor', actorUuid),
           param('at', session.at), param('lines', JSON.stringify(session.lines ?? []))],
        );
        return session;
      },
      async listReconciliationSessions() {
        return (await many('SELECT * FROM reconciliation_sessions ORDER BY started_at ASC, id ASC')).map((row) => ({
          id: row.id, shopId: row.shop_id, actor: row.started_by, at: row.started_at, lines: jparse(row.lines_json, []),
        }));
      },
      async appendMovementRecord(record) {
        assertUuidVariantId(record.variantId);
        const actorUuid = await resolveUserUuid(record.actor);
        await tx(async (txId) => {
          await q(
            `INSERT INTO inventory_movements
               (id, shop_id, variant_id, qty_delta, movement_type, source_type, source_id, reverses_movement_id,
                reason, negative_stock_flag, actor_user_id, idempotency_key, resulting_balance_after, created_at)
             VALUES (:id, :shopId, :variantId, :delta, :type, :source, :orderId, :reverses,
                     :reason, :negative, :actor, :idemKey, :balance, :at)`,
            [param('id', record.id), param('shopId', record.shopId), param('variantId', record.variantId),
             param('delta', record.delta), param('type', record.type), param('source', record.source ?? null),
             param('orderId', isUuid(record.orderId) ? record.orderId : null),
             param('reverses', isUuid(record.reverses) ? record.reverses : null),
             param('reason', record.reason ?? null), param('negative', record.negativeStock ?? false),
             param('actor', actorUuid), param('idemKey', record.id),
             param('balance', record.balance ?? 0), param('at', record.at)],
            txId,
          );
          await q(
            `INSERT INTO inventory_projection (shop_id, variant_id, qty_on_hand, updated_at)
             VALUES (:shopId, :variantId, :balance, now())
             ON CONFLICT (shop_id, variant_id) DO UPDATE SET
               qty_on_hand = EXCLUDED.qty_on_hand, updated_at = now()`,
            [param('shopId', record.shopId), param('variantId', record.variantId), param('balance', record.balance ?? 0)],
            txId,
          );
        });
        return record;
      },
      async getProjection(shopId, variantId) {
        const row = await one(
          'SELECT qty_on_hand FROM inventory_projection WHERE shop_id::text = :shopId AND variant_id::text = :variantId',
          [param('shopId', shopId), param('variantId', variantId)],
        );
        return row ? Number(row.qty_on_hand) : 0;
      },
      async listProjectionKeys(shopId) {
        return (await many('SELECT variant_id FROM inventory_projection WHERE shop_id::text = :shopId', [param('shopId', shopId)])).map((r) => r.variant_id);
      },
      async listMovements(arg1, arg2) {
        // Contract matches the memory repo: listMovements({ shopId, variantId }).
        // (Positional form kept as fallback; the object form is what
        // inventory.mjs calls — a drift here silently returned no rows live.)
        const { shopId, variantId } = (arg1 && typeof arg1 === 'object') ? arg1 : { shopId: arg1, variantId: arg2 };
        const clauses = ['shop_id::text = :shopId'];
        const params = [param('shopId', shopId)];
        if (variantId) { clauses.push('variant_id::text = :variantId'); params.push(param('variantId', variantId)); }
        const rows = await many(`SELECT * FROM inventory_movements WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC`, params);
        const movements = rows.map(movementFromRow);
        const byId = new Map(movements.map((m) => [m.id, m]));
        for (const m of movements) if (m.reverses && byId.has(m.reverses)) byId.get(m.reverses).reversedBy = m.id;
        return movements;
      },
      async getMovement(id) {
        const row = await one('SELECT * FROM inventory_movements WHERE id::text = :id', [param('id', id)]);
        return row ? movementFromRow(row) : null;
      },
      async saveMovement(record) {
        await q(
          'UPDATE inventory_movements SET reverses_movement_id = :reverses, reason = :reason WHERE id::text = :id',
          [param('id', record.id), param('reverses', isUuid(record.reverses) ? record.reverses : null), param('reason', record.reason ?? null)],
        );
        return record;
      },
      async getLowStockFlags(shopId) {
        const rows = await many('SELECT variant_id, flag FROM low_stock_state WHERE shop_id::text = :shopId', [param('shopId', shopId)]);
        return new Map(rows.map((r) => [r.variant_id, r.flag]));
      },
      async setLowStockFlag(shopId, variantId, flag) {
        if (flag === null) {
          await q('DELETE FROM low_stock_state WHERE shop_id::text = :shopId AND variant_id::text = :variantId',
            [param('shopId', shopId), param('variantId', variantId)]);
        } else {
          await q(
            `INSERT INTO low_stock_state (shop_id, variant_id, flag, updated_at) VALUES (:shopId, :variantId, :flag, now())
             ON CONFLICT (shop_id, variant_id) DO UPDATE SET flag = EXCLUDED.flag, updated_at = now()`,
            [param('shopId', shopId), param('variantId', variantId), param('flag', flag)],
          );
        }
        return flag;
      },
    },
    payments: {
      nextId() { return uuid(); },
      async getById(id) {
        const row = await one('SELECT * FROM payment_transactions WHERE id::text = :id', [param('id', id)]);
        return row ? paymentFromRow(row) : null;
      },
      async listByOrder(orderId) {
        const rows = await many(
          'SELECT * FROM payment_transactions WHERE order_id::text = :orderId ORDER BY paid_at ASC, id ASC',
          [param('orderId', orderId)],
        );
        return rows.map(paymentFromRow).sort((a, b) => a.recordedAt.localeCompare(b.recordedAt));
      },
      async insert(payment) {
        const recordedByUuid = await resolveUserUuid(payment.recordedBy);
        const ackUuid = await resolveUserUuid(payment.acknowledgedBy);
        await tx(async (txId) => {
          await q(
            `INSERT INTO payment_transactions
               (id, order_id, from_shop_id, to_shop_id, recorder_shop_id, amount_paise, mode, paid_at,
                recorded_by, recorder_role, reference_text, status, acknowledged_by, acknowledged_at,
                dispute_reason, kind, reverses_id, idempotency_key, created_at, updated_at)
             VALUES (:id, :orderId, :fromShopId, :toShopId, :recorderShopId, :amount, :mode, :paidAt,
                     :recordedBy, NULL, :note, :status, :ackBy, :ackAt,
                     :disputeReason, :kind, :reversesId, :idemKey, :recordedAt, :recordedAt)`,
            [param('id', payment.id), param('orderId', payment.orderId),
             param('fromShopId', payment.fromShopId ?? null), param('toShopId', payment.toShopId ?? null),
             param('recorderShopId', payment.recorderShopId ?? null), param('amount', payment.amountPaise),
             param('mode', payment.method), param('paidAt', payment.recordedAt),
             param('recordedBy', recordedByUuid), param('note', payment.note ?? null),
             param('status', paymentStatusToDb(payment.status)), param('ackBy', ackUuid),
             param('ackAt', payment.acknowledgedAt ?? null), param('disputeReason', payment.disputeReason ?? null),
             param('kind', payment.kind ?? 'Payment'), param('reversesId', payment.reversesId ?? null),
             param('idemKey', payment.id), param('recordedAt', payment.recordedAt)],
            txId,
          );
          await q(
            `INSERT INTO payment_events (id, payment_id, from_status, to_status, actor_user_id, reason, created_at)
             VALUES (:id, :paymentId, NULL, :toStatus, :actor, :reason, :at)`,
            [param('id', uuid()), param('paymentId', payment.id), param('toStatus', paymentStatusToDb(payment.status)),
             param('actor', recordedByUuid),
             param('reason', payment.kind === 'Reversal' ? `reverses:${payment.reversesId}` : null),
             param('at', payment.recordedAt)],
            txId,
          );
        });
        return payment;
      },
      async save(payment) {
        const prev = await one('SELECT status FROM payment_transactions WHERE id::text = :id', [param('id', payment.id)]);
        const ackUuid = await resolveUserUuid(payment.acknowledgedBy ?? payment.recordedBy);
        await tx(async (txId) => {
          await q(
            `UPDATE payment_transactions SET status = :status, acknowledged_by = :ackBy, acknowledged_at = :ackAt,
               dispute_reason = :disputeReason, updated_at = now() WHERE id::text = :id`,
            [param('id', payment.id), param('status', paymentStatusToDb(payment.status)),
             param('ackBy', ackUuid), param('ackAt', payment.acknowledgedAt ?? null),
             param('disputeReason', payment.disputeReason ?? null)],
            txId,
          );
          const at = payment.acknowledgedAt ?? payment.recordedAt ?? new Date().toISOString();
          await q(
            `INSERT INTO payment_events (id, payment_id, from_status, to_status, actor_user_id, reason, created_at)
             VALUES (:id, :paymentId, :fromStatus, :toStatus, :actor, :reason, :at)`,
            [param('id', uuid()), param('paymentId', payment.id),
             param('fromStatus', prev ? prev.status : null), param('toStatus', paymentStatusToDb(payment.status)),
             param('actor', ackUuid), param('reason', payment.disputeReason ?? null), param('at', at)],
            txId,
          );
        });
        return payment;
      },
    },
    reviews: {
      nextId() { return uuid(); },
      async getById(id) {
        const row = await one('SELECT * FROM reviews WHERE id::text = :id', [param('id', id)]);
        return row ? assembleReview(row) : null;
      },
      async listByToShop(shopId) {
        const rows = await many('SELECT * FROM reviews WHERE target_ref = :shopId ORDER BY created_at ASC, id ASC', [param('shopId', shopId)]);
        const out = [];
        for (const row of rows) out.push(await assembleReview(row));
        return out;
      },
      async findByOrderAndFrom(orderId, fromShopId) {
        const row = await one(
          'SELECT * FROM reviews WHERE order_id::text = :orderId AND from_shop_id::text = :fromShopId LIMIT 1',
          [param('orderId', orderId), param('fromShopId', fromShopId)],
        );
        return row ? assembleReview(row) : null;
      },
      async insert(review) {
        const authorUuid = await resolveUserUuid(review.authorUserId);
        await tx(async (txId) => {
          await q(
            `INSERT INTO reviews (id, order_id, author_user_id, author_role, target_ref, ratings, comment,
               moderation_status, current_version, discrepancy_id, from_shop_id, created_at, updated_at)
             VALUES (:id, :orderId, :author, :role, :target, :ratings, :comment,
                     :status, :version, :discrepancyId, :fromShopId, :createdAt, :updatedAt)`,
            [param('id', review.id), param('orderId', review.orderId), param('author', authorUuid),
             param('role', review.direction), param('target', review.toShopId),
             param('ratings', JSON.stringify(review.ratings ?? {})), param('comment', review.comment ?? null),
             param('status', review.status), param('version', review.version ?? 1),
             param('discrepancyId', isUuid(review.discrepancyId) ? review.discrepancyId : null),
             param('fromShopId', review.fromShopId ?? null),
             param('createdAt', review.createdAt), param('updatedAt', review.updatedAt)],
            txId,
          );
          for (const h of review.history ?? []) {
            await q(
              `INSERT INTO review_versions (id, review_id, version_no, ratings, comment, author_user_id, created_at)
               VALUES (:id, :reviewId, :versionNo, :ratings, :comment, :author, :at)`,
              [param('id', uuid()), param('reviewId', review.id), param('versionNo', h.version),
               param('ratings', JSON.stringify(h.ratings ?? {})), param('comment', h.comment ?? null),
               param('author', authorUuid), param('at', h.at)],
              txId,
            );
          }
        });
        return review;
      },
      async save(review) {
        const authorUuid = await resolveUserUuid(review.authorUserId);
        const reporterUuid = await resolveUserUuid(review.reportedBy);
        await tx(async (txId) => {
          await q(
            `UPDATE reviews SET ratings = :ratings, comment = :comment, moderation_status = :status,
               current_version = :version, updated_at = :updatedAt WHERE id::text = :id`,
            [param('id', review.id), param('ratings', JSON.stringify(review.ratings ?? {})),
             param('comment', review.comment ?? null), param('status', review.status),
             param('version', review.version ?? 1), param('updatedAt', review.updatedAt)],
            txId,
          );
          await q('DELETE FROM review_versions WHERE review_id::text = :id', [param('id', review.id)], txId);
          for (const h of review.history ?? []) {
            await q(
              `INSERT INTO review_versions (id, review_id, version_no, ratings, comment, author_user_id, created_at)
               VALUES (:id, :reviewId, :versionNo, :ratings, :comment, :author, :at)`,
              [param('id', uuid()), param('reviewId', review.id), param('versionNo', h.version),
               param('ratings', JSON.stringify(h.ratings ?? {})), param('comment', h.comment ?? null),
               param('author', authorUuid), param('at', h.at)],
              txId,
            );
          }
          if (review.reportedBy) {
            await q('DELETE FROM review_reports WHERE review_id::text = :id', [param('id', review.id)], txId);
            await q(
              `INSERT INTO review_reports (id, review_id, reporter_user_id, reason, status, created_at)
               VALUES (:id, :reviewId, :reporter, :reason, 'Open', :at)`,
              [param('id', uuid()), param('reviewId', review.id), param('reporter', reporterUuid),
               param('reason', review.reportReason ?? null), param('at', review.reportedAt ?? review.updatedAt)],
              txId,
            );
          }
        });
        return review;
      },
      async setSnapshot(shopId, snapshot) {
        const profileId = await profileIdForShop(shopId);
        await q(
          `INSERT INTO supplier_reputation_snapshots (id, supplier_profile_id, avg_rating, review_count, fulfilment_facts)
           VALUES (:id, :profileId, :avg, :count, :facts)`,
          [param('id', uuid()), param('profileId', profileId), param('avg', snapshot.avgOverall ?? null),
           param('count', snapshot.publishedReviewCount ?? 0),
           param('facts', JSON.stringify({
             categoryAverages: snapshot.categoryAverages ?? {}, facts: snapshot.facts ?? null,
             ratingsAvailable: snapshot.ratingsAvailable ?? false, computedAt: snapshot.computedAt ?? null,
           }))],
        );
        return snapshot;
      },
      async getSnapshot(shopId) {
        const profileId = await profileIdForShop(shopId);
        if (!profileId) return null;
        const row = await one(
          'SELECT * FROM supplier_reputation_snapshots WHERE supplier_profile_id::text = :pid ORDER BY created_at DESC LIMIT 1',
          [param('pid', profileId)],
        );
        if (!row) return null;
        const facts = jparse(row.fulfilment_facts, {});
        return {
          supplierShopId: shopId,
          avgOverall: row.avg_rating == null ? null : Number(row.avg_rating),
          publishedReviewCount: row.review_count ?? 0,
          ratingsAvailable: facts.ratingsAvailable ?? (row.review_count ?? 0) > 0,
          categoryAverages: facts.categoryAverages ?? {},
          facts: facts.facts ?? null,
          computedAt: facts.computedAt ?? row.created_at,
        };
      },
    },
    notifications: {
      nextId() { return uuid(); },
      async insert(record) {
        const owner = await one('SELECT owner_user_id FROM shops WHERE id::text = :shopId', [param('shopId', record.shopId)]);
        if (!owner) throw new ApiError(503, 'CONFIG', `Aurora notifications require a shops row for ${record.shopId}`);
        await q(
          `INSERT INTO notifications (id, recipient_user_id, event_key, ntype, payload_refs, event_at)
           VALUES (:id, :uid, :eventKey, :ntype, :payload, :at)
           ON CONFLICT (recipient_user_id, event_key) DO NOTHING`,
          [param('id', record.id), param('uid', owner.owner_user_id),
           param('eventKey', `${record.eventType ?? record.kind}:${record.id}`),
           param('ntype', record.kind),
           param('payload', JSON.stringify({
             title: record.title, body: record.body, kind: record.kind,
             eventType: record.eventType, entityId: record.entityId, shopId: record.shopId,
           })), param('at', record.at)],
        );
        return record;
      },
      async listByShop(shopId, { unreadOnly = false, limit = 50 } = {}) {
        const rows = await many(
          `SELECT n.* FROM notifications n JOIN shops s ON s.owner_user_id = n.recipient_user_id
           WHERE s.id::text = :shopId ${unreadOnly ? 'AND n.read_at IS NULL' : ''}
           ORDER BY n.event_at DESC, n.id DESC LIMIT :limit`,
          [param('shopId', shopId), param('limit', limit)],
        );
        return rows.map((row) => {
          const p = jparse(row.payload_refs, {});
          return {
            id: row.id, shopId, title: p.title ?? '', body: p.body ?? '', kind: p.kind ?? row.ntype,
            eventType: p.eventType ?? null, entityId: p.entityId ?? null,
            read: row.read_at != null, at: row.event_at,
          };
        });
      },
      async markRead(shopId, ids) {
        const owner = await one('SELECT owner_user_id FROM shops WHERE id::text = :shopId', [param('shopId', shopId)]);
        if (!owner) return 0;
        let updated = 0;
        if (ids && ids.length) {
          for (const id of ids) {
            const res = await q(
              'UPDATE notifications SET read_at = now() WHERE recipient_user_id::text = :uid AND id::text = :id AND read_at IS NULL',
              [param('uid', owner.owner_user_id), param('id', id)],
            );
            updated += res.updatedRecordCount ?? 0;
          }
        } else {
          const res = await q(
            'UPDATE notifications SET read_at = now() WHERE recipient_user_id::text = :uid AND read_at IS NULL',
            [param('uid', owner.owner_user_id)],
          );
          updated = res.updatedRecordCount ?? 0;
        }
        return updated;
      },
    },
    pushTokens: {
      async upsert(rec) {
        const uid = await resolveUserUuid(rec.userId);
        await q(
          `INSERT INTO device_push_tokens (id, user_id, shop_id, token, platform, endpoint_arn, updated_at)
           VALUES (:id, :uid, :shopId, :token, :platform, :endpointArn, now())
           ON CONFLICT (token) DO UPDATE SET
             user_id = EXCLUDED.user_id, shop_id = EXCLUDED.shop_id,
             platform = EXCLUDED.platform, updated_at = now()`,
          [param('id', uuid()), param('uid', uid), param('shopId', rec.shopId ?? null),
           param('token', rec.token), param('platform', rec.platform ?? 'android'),
           param('endpointArn', rec.endpointArn ?? null)],
        );
        return rec;
      },
      async listByShop(shopId) {
        const rows = await many(
          'SELECT * FROM device_push_tokens WHERE shop_id::text = :shopId ORDER BY created_at DESC',
          [param('shopId', shopId)],
        );
        return rows.map((r) => ({
          id: r.id, userId: r.user_id, shopId: r.shop_id, token: r.token,
          platform: r.platform, endpointArn: r.endpoint_arn ?? null,
          createdAt: r.created_at, updatedAt: r.updated_at,
        }));
      },
    },
    supplier: {
      nextId() { return uuid(); },
      areas: {
        async listByShop(shopId) {
          const profileId = await profileIdForShop(shopId);
          if (!profileId) return [];
          return (await many(
            'SELECT * FROM supplier_service_areas WHERE supplier_profile_id::text = :pid ORDER BY created_at ASC, id ASC',
            [param('pid', profileId)],
          )).map((row) => areaFromRow(row, shopId));
        },
        async setForShop(shopId, list) {
          const profileId = await profileIdForShop(shopId);
          if (!profileId) throw new ApiError(503, 'CONFIG', `Aurora service areas require a shops row for ${shopId}`);
          await tx(async (txId) => {
            await q('DELETE FROM supplier_service_areas WHERE supplier_profile_id::text = :pid', [param('pid', profileId)], txId);
            for (const area of list) await insertArea(txId, profileId, area);
          });
          return list;
        },
        async listAll() {
          const rows = await many(
            `SELECT a.*, s.id AS shop_id FROM supplier_service_areas a
             JOIN shops s ON s.supplier_profile_id = a.supplier_profile_id
             ORDER BY s.id ASC, a.created_at ASC, a.id ASC`,
          );
          const out = [];
          const byShop = new Map();
          for (const row of rows) {
            if (!byShop.has(row.shop_id)) { const entry = { shopId: row.shop_id, areas: [] }; byShop.set(row.shop_id, entry); out.push(entry); }
            byShop.get(row.shop_id).areas.push(areaFromRow(row, row.shop_id));
          }
          return out;
        },
      },
      availability: {
        async get(shopId, variantId) {
          const profileId = await profileIdForShop(shopId);
          if (!profileId) return null;
          const row = await one(
            'SELECT * FROM supplier_availability WHERE supplier_profile_id::text = :pid AND variant_id::text = :variantId LIMIT 1',
            [param('pid', profileId), param('variantId', variantId)],
          );
          return row ? { shopId, variantId, typicalQty: row.typical_qty, note: row.note ?? null, updatedAt: row.updated_at } : null;
        },
        async set(decl) {
          assertUuidVariantId(decl.variantId);
          const profileId = await profileIdForShop(decl.shopId);
          if (!profileId) throw new ApiError(503, 'CONFIG', `Aurora availability requires a shops row for ${decl.shopId}`);
          const res = await q(
            `UPDATE supplier_availability SET typical_qty = :qty, note = :note, updated_at = :at
             WHERE supplier_profile_id::text = :pid AND variant_id::text = :variantId`,
            [param('qty', decl.typicalQty ?? null), param('note', decl.note ?? null), param('at', decl.updatedAt ?? null),
             param('pid', profileId), param('variantId', decl.variantId)],
          );
          if (!res.updatedRecordCount) {
            await q(
              `INSERT INTO supplier_availability (id, supplier_profile_id, variant_id, typical_qty, note, updated_at)
               VALUES (:id, :pid, :variantId, :qty, :note, :at)`,
              [param('id', uuid()), param('pid', profileId), param('variantId', decl.variantId),
               param('qty', decl.typicalQty ?? null), param('note', decl.note ?? null), param('at', decl.updatedAt ?? null)],
            );
          }
          return decl;
        },
      },
      sellingPrices: {
        async get(shopId, variantId) {
          const row = await one(
            'SELECT selling_price_paise FROM shop_variants WHERE shop_id::text = :shopId AND variant_id::text = :variantId',
            [param('shopId', shopId), param('variantId', variantId)],
          );
          return row ? row.selling_price_paise ?? null : null;
        },
        async set(shopId, variantId, paise) {
          await q(
            `INSERT INTO shop_variants (id, shop_id, variant_id, selling_price_paise)
             VALUES (:id, :shopId, :variantId, :price)
             ON CONFLICT (shop_id, variant_id) DO UPDATE SET selling_price_paise = EXCLUDED.selling_price_paise`,
            [param('id', uuid()), param('shopId', shopId), param('variantId', variantId), param('price', paise)],
          );
          return paise;
        },
      },
      consent: {
        async get(shopId) {
          const row = await one('SELECT location_consent FROM shops WHERE id::text = :shopId', [param('shopId', shopId)]);
          return row ? (row.location_consent ?? null) : null;
        },
        async set(shopId, value) {
          await q('UPDATE shops SET location_consent = :value WHERE id::text = :shopId',
            [param('value', value ? true : false), param('shopId', shopId)]);
          return value;
        },
      },
      locationGrants: {
        async get(orderId) {
          const row = await one(
            'SELECT * FROM order_location_grants WHERE order_id::text = :orderId ORDER BY granted_at DESC LIMIT 1',
            [param('orderId', orderId)],
          );
          return row ? assembleGrant(row) : null;
        },
        async set(grant) {
          const owner = await one('SELECT owner_user_id FROM shops WHERE id::text = :shopId', [param('shopId', grant.supplierShopId)]);
          const grantee = owner?.owner_user_id ?? null;
          const revokedAt = grant.status === 'Expired' ? (grant.expiredAt ?? null) : null;
          const res = await q(
            `UPDATE order_location_grants SET scope = :scope, location_lat = :lat, location_lng = :lng,
               precision = :precision, grant_status = :status, granted_at = :grantedAt, revoked_at = :revokedAt
             WHERE order_id::text = :orderId AND grantee_user_id::text = :grantee AND revoked_at IS NULL`,
            [param('scope', 'Supplier'), param('lat', grant.location?.lat ?? null), param('lng', grant.location?.lng ?? null),
             param('precision', grant.precision ?? null), param('status', grant.status ?? 'Active'),
             param('grantedAt', grant.grantedAt ?? null), param('revokedAt', revokedAt),
             param('orderId', grant.orderId), param('grantee', grantee)],
          );
          if (!res.updatedRecordCount) {
            await q(
              `INSERT INTO order_location_grants (id, order_id, grantee_user_id, scope, location_lat, location_lng,
                 precision, grant_status, granted_at, revoked_at)
               VALUES (:id, :orderId, :grantee, 'Supplier', :lat, :lng, :precision, :status, :grantedAt, :revokedAt)`,
              [param('id', uuid()), param('orderId', grant.orderId), param('grantee', grantee),
               param('lat', grant.location?.lat ?? null), param('lng', grant.location?.lng ?? null),
               param('precision', grant.precision ?? null), param('status', grant.status ?? 'Active'),
               param('grantedAt', grant.grantedAt ?? null), param('revokedAt', revokedAt)],
            );
          }
          return grant;
        },
        async listAll() {
          const rows = await many('SELECT * FROM order_location_grants ORDER BY granted_at ASC, id ASC');
          const out = [];
          for (const row of rows) out.push(await assembleGrant(row));
          return out;
        },
      },
      catalogueSeed: {
        async get(variantId) {
          const row = await one(
            `SELECT v.id, v.product_id, v.brand AS variant_brand, v.pack_size_value, v.pack_size_unit, v.status AS variant_status,
                    p.name, p.brand AS product_brand, p.category
             FROM product_variants v JOIN products p ON p.id = v.product_id
             WHERE v.id::text = :id`,
            [param('id', variantId)],
          );
          if (!row) return null;
          return {
            variantId: row.id, id: row.id, productId: row.product_id,
            name: row.name, brand: row.variant_brand || row.product_brand,
            packSize: row.pack_size_value, packUnit: row.pack_size_unit,
            category: row.category, provisional: row.variant_status === 'Provisional',
          };
        },
      },
      requests: {
        async getById(id) {
          const row = await one('SELECT * FROM procurement_requests WHERE id::text = :id', [param('id', id)]);
          return row ? assembleRequest(row) : null;
        },
        async listAll() {
          const rows = await many('SELECT * FROM procurement_requests ORDER BY created_at ASC, id ASC');
          const out = [];
          for (const row of rows) out.push(await assembleRequest(row));
          return out;
        },
        async insert(request) {
          const createdByUuid = await resolveUserUuid(request.createdBy);
          await tx(async (txId) => {
            await q(
              `INSERT INTO procurement_requests
                 (id, retailer_shop_id, delivery_lat, delivery_lng, delivery_address_text, urgency, notes,
                  status, created_by, skeleton_json, created_at, updated_at)
               VALUES (:id, :shopId, :lat, :lng, NULL, 'Normal', NULL,
                       :status, :createdBy, :skeleton, :createdAt, :createdAt)`,
              [param('id', request.id), param('shopId', request.retailerShopId),
               param('lat', request.deliveryPoint?.lat ?? null), param('lng', request.deliveryPoint?.lng ?? null),
               param('status', requestStatusToDb(request.status)), param('createdBy', createdByUuid),
               param('skeleton', JSON.stringify(requestSkeleton(request))), param('createdAt', request.createdAt)],
              txId,
            );
            await insertRequestItems(txId, request);
            await q(
              `INSERT INTO bidding_rounds (id, request_id, round_no, opens_at, bid_deadline_at, acceptance_deadline_at, status, closed_at)
               VALUES (:id, :requestId, :roundNo, :opensAt, :closesAt, :acceptByAt, :status, :closedAt)`,
              [param('id', uuid()), param('requestId', request.id), param('roundNo', request.round ?? 1),
               param('opensAt', request.createdAt), param('closesAt', request.closesAt ?? request.createdAt),
               param('acceptByAt', request.acceptByAt ?? request.closesAt ?? request.createdAt),
               param('status', request.status === 'Open' ? 'Open' : 'Closed'),
               param('closedAt', request.status === 'Open' ? null : request.createdAt)],
              txId,
            );
          });
          return request;
        },
        async save(request) {
          await tx(async (txId) => {
            await q(
              `UPDATE procurement_requests SET status = :status, skeleton_json = :skeleton, updated_at = now()
               WHERE id::text = :id`,
              [param('id', request.id), param('status', requestStatusToDb(request.status)),
               param('skeleton', JSON.stringify(requestSkeleton(request)))],
              txId,
            );
            await q('DELETE FROM procurement_request_items WHERE request_id::text = :id', [param('id', request.id)], txId);
            await insertRequestItems(txId, request);
            const currentRound = request.round ?? 1;
            for (let roundNo = 1; roundNo <= currentRound; roundNo++) {
              const isCurrent = roundNo === currentRound;
              await q(
                `INSERT INTO bidding_rounds (id, request_id, round_no, bid_deadline_at, acceptance_deadline_at, status)
                 VALUES (:id, :requestId, :roundNo, :closesAt, :acceptByAt, :status)
                 ON CONFLICT (request_id, round_no) DO UPDATE SET
                   bid_deadline_at = CASE WHEN :isCurrent THEN EXCLUDED.bid_deadline_at ELSE bidding_rounds.bid_deadline_at END,
                   acceptance_deadline_at = CASE WHEN :isCurrent THEN EXCLUDED.acceptance_deadline_at ELSE bidding_rounds.acceptance_deadline_at END,
                   status = EXCLUDED.status`,
                [param('id', uuid()), param('requestId', request.id), param('roundNo', roundNo),
                 param('closesAt', request.closesAt ?? request.createdAt), param('acceptByAt', request.acceptByAt ?? request.closesAt ?? request.createdAt),
                 param('status', !isCurrent ? 'Superseded' : (request.status === 'Open' ? 'Open' : 'Closed')),
                 param('isCurrent', isCurrent)],
                txId,
              );
            }
          });
          return request;
        },
      },
      bids: {
        async getById(id) {
          const row = await one(
            `SELECT b.*, r.round_no, r.request_id, r.acceptance_deadline_at FROM supplier_bids b
             JOIN bidding_rounds r ON r.id = b.round_id WHERE b.id::text = :id`,
            [param('id', id)],
          );
          return row ? assembleBid(row, await latestBidVersions()) : null;
        },
        async listAll() {
          const rows = await many(
            `SELECT b.*, r.round_no, r.request_id, r.acceptance_deadline_at FROM supplier_bids b
             JOIN bidding_rounds r ON r.id = b.round_id ORDER BY b.created_at ASC, b.id ASC`,
          );
          const latest = latestFromRows(rows);
          const out = [];
          for (const row of rows) out.push(await assembleBid(row, latest));
          return out;
        },
        async insert(bid) {
          const profileId = await profileIdForShop(bid.supplierShopId);
          if (!profileId) throw new ApiError(503, 'CONFIG', `Aurora bids require a shops row for ${bid.supplierShopId}`);
          await tx(async (txId) => {
            const roundId = await resolveRoundId(bid.requestId, bid.round ?? 1, txId, { bidDeadline: bid.validUntilAt, acceptDeadline: bid.validUntilAt });
            await q(
              `INSERT INTO supplier_bids
                 (id, round_id, supplier_profile_id, status, version_no, delivery_estimate_text,
                  submitted_by, submitted_at, created_at)
               VALUES (:id, :roundId, :profileId, :status, :versionNo, :deliveryEstimate,
                       :submittedBy, :createdAt, :createdAt)`,
              [param('id', bid.id), param('roundId', roundId), param('profileId', profileId),
               param('status', bidStatusToDb(bid.status)), param('versionNo', bid.version ?? 1),
               param('deliveryEstimate', bid.deliveryEstimateAt ?? null), param('submittedBy', bid.submittedBy ?? null),
               param('createdAt', bid.createdAt)],
              txId,
            );
            await insertBidItems(txId, bid);
          });
          return bid;
        },
        async save(bid) {
          await tx(async (txId) => {
            await q(
              'UPDATE supplier_bids SET status = :status, delivery_estimate_text = :deliveryEstimate WHERE id::text = :id',
              [param('id', bid.id), param('status', bidStatusToDb(bid.status)), param('deliveryEstimate', bid.deliveryEstimateAt ?? null)],
              txId,
            );
            await q('DELETE FROM supplier_bid_items WHERE bid_id::text = :id', [param('id', bid.id)], txId);
            await insertBidItems(txId, bid);
          });
          return bid;
        },
      },
      orders: {
        async getById(id) {
          const row = await one('SELECT * FROM orders WHERE id::text = :id', [param('id', id)]);
          return row ? assembleOrder(row) : null;
        },
        async listAll() {
          const rows = await many('SELECT * FROM orders ORDER BY created_at ASC, id ASC');
          const out = [];
          for (const row of rows) out.push(await assembleOrder(row));
          return out;
        },
        async listByRequest(requestId) {
          return (await many(
            'SELECT * FROM orders WHERE request_id::text = :requestId ORDER BY created_at ASC, id ASC',
            [param('requestId', requestId)],
          )).reduce(async (acc, row) => { acc.push(await assembleOrder(row)); return acc; }, Promise.resolve([]));
        },
        async insert(order) {
          const historyActors = await Promise.all((order.history ?? []).map((h) => resolveUserUuid(h.actor)));
          const receiptActors = new Map();
          for (const r of order.receipts ?? []) receiptActors.set(r.id, await resolveUserUuid(r.recordedBy));
          const adjActors = new Map();
          for (const a of order.adjustments ?? []) adjActors.set(a.id, await resolveUserUuid(a.actorShopId));
          await tx(async (txId) => {
            const profileId = await profileIdForShop(order.supplierShopId, txId);
            const roundId = order.requestId
              ? await resolveRoundId(order.requestId, order.round ?? 1, txId, { bidDeadline: order.acceptByAt, acceptDeadline: order.acceptByAt })
              : null;
            await q(
              `INSERT INTO orders
                 (id, request_id, round_id, bid_id, retailer_shop_id, supplier_profile_id, status,
                  total_payable_basis_paise, current_payable_paise, cancel_reason, skeleton_json, created_at, updated_at)
               VALUES (:id, :requestId, :roundId, :bidId, :retailerShopId, :profileId, :status,
                       :basis, :basis, :cancelReason, :skeleton, :createdAt, :updatedAt)`,
              [param('id', order.id), param('requestId', order.requestId ?? null), param('roundId', roundId),
               param('bidId', isUuid(order.bidId) ? order.bidId : null), param('retailerShopId', order.retailerShopId),
               param('profileId', profileId), param('status', order.status), param('basis', order.basisPaise ?? 0),
               param('cancelReason', order.cancelReason ?? null), param('skeleton', JSON.stringify(orderSkeleton(order))),
               param('createdAt', order.createdAt), param('updatedAt', order.updatedAt)],
              txId,
            );
            await insertOrderItems(txId, order);
            await insertHistoryRows(txId, order, 0, historyActors);
            await syncDispatches(txId, order);
            await syncReceipts(txId, order, receiptActors);
            await syncAdjustments(txId, order, adjActors);
          });
          return order;
        },
        async save(order) {
          const freshHistory = (order.history ?? []).slice(await countRows('order_status_history', order.id));
          const freshActors = await Promise.all(freshHistory.map((h) => resolveUserUuid(h.actor)));
          const receiptActors = new Map();
          for (const r of order.receipts ?? []) receiptActors.set(r.id, await resolveUserUuid(r.recordedBy));
          const adjActors = new Map();
          for (const a of order.adjustments ?? []) adjActors.set(a.id, await resolveUserUuid(a.actorShopId));
          const currentPayable = (order.basisPaise ?? 0) + (order.adjustments ?? []).reduce((s, a) => s + (a.amountPaise ?? 0), 0);
          await tx(async (txId) => {
            await q(
              `UPDATE orders SET status = :status, total_payable_basis_paise = :basis,
                 current_payable_paise = :currentPayable, cancel_reason = :cancelReason,
                 skeleton_json = :skeleton, updated_at = :updatedAt WHERE id::text = :id`,
              [param('id', order.id), param('status', order.status), param('basis', order.basisPaise ?? 0),
               param('currentPayable', currentPayable), param('cancelReason', order.cancelReason ?? null),
               param('skeleton', JSON.stringify(orderSkeleton(order))), param('updatedAt', order.updatedAt ?? null)],
              txId,
            );
            for (const item of order.items ?? []) {
              await q(
                `UPDATE order_items SET dispatched_cum = :dispatched, received_verified_cum = :received, cancelled_adjusted_cum = :cancelled
                 WHERE order_id::text = :orderId AND variant_id::text = :variantId`,
                [param('orderId', order.id), param('variantId', item.variantId),
                 param('dispatched', item.dispatchedQty ?? 0), param('received', item.receivedQty ?? 0),
                 param('cancelled', item.cancelledQty ?? 0)],
                txId,
              );
            }
            if (freshHistory.length) await insertHistoryRows(txId, { id: order.id, history: freshHistory }, 0, freshActors);
            await syncDispatches(txId, order);
            await syncReceipts(txId, order, receiptActors);
            await syncAdjustments(txId, order, adjActors);
          });
          return order;
        },
      },
      discrepancies: {
        async getById(id) {
          const row = await one('SELECT * FROM delivery_discrepancies WHERE id::text = :id', [param('id', id)]);
          return row ? assembleDiscrepancy(row) : null;
        },
        async listAll() {
          const rows = await many('SELECT * FROM delivery_discrepancies ORDER BY created_at ASC, id ASC');
          const out = [];
          for (const row of rows) out.push(await assembleDiscrepancy(row));
          return out;
        },
        async listByOrder(orderId) {
          const rows = await many(
            'SELECT * FROM delivery_discrepancies WHERE order_id::text = :orderId ORDER BY created_at ASC, id ASC',
            [param('orderId', orderId)],
          );
          const out = [];
          for (const row of rows) out.push(await assembleDiscrepancy(row));
          return out;
        },
        async insert(disc) {
          const reporterUuid = await resolveUserUuid(disc.reportedBy);
          const eventActors = await Promise.all((disc.history ?? []).map((h) => resolveUserUuid(h.actor)));
          await tx(async (txId) => {
            const delivery = await one(
              'SELECT id FROM deliveries WHERE order_id::text = :orderId ORDER BY dispatched_at DESC, id DESC LIMIT 1',
              [param('orderId', disc.orderId)], txId,
            );
            await q(
              `INSERT INTO delivery_discrepancies
                 (id, order_id, delivery_id, receipt_id, reported_by, dtype, status, comment, photo_refs, created_at, updated_at)
               VALUES (:id, :orderId, :deliveryId, :receiptId, :reportedBy, :type, :status, :comment, :photoRefs, :createdAt, :createdAt)`,
              [param('id', disc.id), param('orderId', disc.orderId), param('deliveryId', delivery?.id ?? null),
               param('receiptId', isUuid(disc.receiptId) ? disc.receiptId : null), param('reportedBy', reporterUuid),
               param('type', disc.type), param('status', disc.status), param('comment', disc.comment ?? null),
               param('photoRefs', JSON.stringify(disc.photoRefs ?? [])), param('createdAt', disc.createdAt)],
              txId,
            );
            await q(
              `INSERT INTO discrepancy_items (id, discrepancy_id, variant_id, expected_qty, actual_qty)
               VALUES (:id, :discId, :variantId, :expected, :actual)`,
              [param('id', uuid()), param('discId', disc.id), param('variantId', disc.variantId ?? null),
               param('expected', disc.expectedQty ?? null), param('actual', disc.actualQty ?? null)],
              txId,
            );
            await insertDiscrepancyEvents(txId, disc, eventActors);
          });
          return disc;
        },
        async save(disc) {
          const eventActors = await Promise.all((disc.history ?? []).map((h) => resolveUserUuid(
            h.to === 'Resolved' ? (disc.resolution?.by ?? h.actor) : h.to === 'Responded' ? (disc.response?.by ?? h.actor) : h.actor,
          )));
          await tx(async (txId) => {
            await q(
              'UPDATE delivery_discrepancies SET status = :status, comment = :comment, updated_at = now() WHERE id::text = :id',
              [param('id', disc.id), param('status', disc.status), param('comment', disc.comment ?? null)],
              txId,
            );
            await q('DELETE FROM discrepancy_events WHERE discrepancy_id::text = :id', [param('id', disc.id)], txId);
            await insertDiscrepancyEvents(txId, disc, eventActors);
          });
          return disc;
        },
      },
    },
    // Onboarding shop rows (Batch 3): the verification route's shop must
    // exist as real users/shops/shop_memberships/business_verifications
    // rows or every FK-referencing aggregate insert fails loudly.
    shops: {
      async ensureOwnerShop({ userRef, mobile, shopName, category, address, lat, lng, gstin, status, reasons, desiredShopId }) {
        return tx(async (txId) => {
          let user = await one('SELECT id FROM users WHERE cognito_sub = :r LIMIT 1', [param('r', userRef)], txId);
          if (!user) {
            if (!mobile) throw new ApiError(503, 'CONFIG', 'Shop creation needs the signed-in mobile number (phone_number claim)');
            const uid = uuid();
            await q('INSERT INTO users (id, cognito_sub, mobile_e164) VALUES (:id::uuid, :sub, :mob)', [param('id', uid), param('sub', userRef), param('mob', mobile)], txId);
            user = { id: uid };
          }
          const shopId = isUuid(desiredShopId) ? desiredShopId : uuid();
          const existing = await one('SELECT id FROM shops WHERE id::text = :id LIMIT 1', [param('id', shopId)], txId);
          if (!existing) {
            const cat = ['Grocery', 'Pharmacy', 'Others'].includes(category) ? category : 'Others';
            await q(
              `INSERT INTO shops (id, owner_user_id, name, category, address_text, lat, lng, regulatory_gate)
               VALUES (:id::uuid, :uid::uuid, :name, :cat, :addr, :lat, :lng, :gate)`,
              [param('id', shopId), param('uid', user.id), param('name', shopName?.trim() ? shopName : 'Shop'), param('cat', cat), param('addr', address || null), param('lat', lat ?? null), param('lng', lng ?? null), param('gate', cat === 'Pharmacy')],
              txId,
            );
            await q(
              `INSERT INTO shop_memberships (id, shop_id, user_id, role, permissions, status)
               VALUES (:id::uuid, :shop::uuid, :uid::uuid, 'Owner', '[]'::jsonb, 'Active')`,
              [param('id', uuid()), param('shop', shopId), param('uid', user.id)],
              txId,
            );
          }
          const dbStatus = status === 'Verified' ? 'Verified' : 'Requires Review';
          await q(
            `INSERT INTO business_verifications (id, shop_id, gstin, status, review_reason)
             VALUES (:id::uuid, :shop::uuid, :gstin, :status, :reason)`,
            [param('id', uuid()), param('shop', shopId), param('gstin', gstin || null), param('status', dbStatus), param('reason', (reasons ?? []).join(',') || null)],
            txId,
          );
          return shopId;
        });
      },
      async getById(id) {
        const row = await one('SELECT id, name FROM shops WHERE id::text = :id', [param('id', id)]);
        return row ? { id: row.id, name: row.name } : null;
      },
    },
    // Cross-cutting ops persistence (T-AWS-04): idempotency responses,
    // audit events and the transactional outbox, used by mutation() and
    // dispatchOutbox when Aurora repos are selected. Memory mode keeps the
    // in-process Map/arrays in index.mjs (ops absent there).
    ops: {
      enabled: true,
      async idempotencyGet(scope, actor, key) {
        const row = await one(
          'SELECT response_ref FROM idempotency_keys WHERE scope = :scope AND actor_id = :actor AND key = :key',
          [param('scope', scope), param('actor', actor), param('key', key)],
        );
        return row ? jparse(row.response_ref, null) : null;
      },
      async idempotencySet(scope, actor, key, body, txId) {
        await q(
          `INSERT INTO idempotency_keys (scope, actor_id, key, response_ref)
           VALUES (:scope, :actor, :key, :body)
           ON CONFLICT (scope, actor_id, key) DO NOTHING`,
          [param('scope', scope), param('actor', actor), param('key', key), param('body', JSON.stringify(body ?? null))],
          txId,
        );
      },
      async auditInsert({ entityType, entityId, action, actor, actorRole, requestId }, txId) {
        const actorUuid = await resolveUserUuid(actor, txId);
        await q(
          `INSERT INTO audit_events (id, actor_user_id, actor_ref, actor_role, entity_type, entity_id, action, request_id)
           VALUES (:id, :actorUuid, :actorRef, :actorRole, :entityType, :entityId, :action, :requestId)`,
          [param('id', uuid()), param('actorUuid', actorUuid), param('actorRef', actor ?? null),
           param('actorRole', actorRole ?? null), param('entityType', entityType ?? null),
           param('entityId', entityId == null ? '' : String(entityId)),
           param('action', action ?? null), param('requestId', requestId ?? null)],
          txId,
        );
      },
      async outboxInsert({ eventType, entityType, entityId, payload, idempotencyKey }, txId) {
        await q(
          `INSERT INTO outbox_events (id, event_type, entity_type, entity_id, payload, idempotency_key)
           VALUES (:id, :eventType, :entityType, :entityId, :payload, :idemKey)
           ON CONFLICT (idempotency_key) DO NOTHING`,
          [param('id', uuid()), param('eventType', eventType), param('entityType', entityType ?? null),
           param('entityId', isUuid(entityId) ? entityId : null),
           param('payload', JSON.stringify(payload ?? null)), param('idemKey', idempotencyKey ?? uuid())],
          txId,
        );
      },
      // Batch 2 hardening: the idempotency/audit/outbox triple commits in
      // ONE transaction, so a crash can no longer record the response
      // without its event (or vice versa). The domain apply() still runs
      // in its own earlier transaction — claim-first single-transaction
      // mutations are the documented staging gate (batch-2 report §3).
      async recordMutation({ scope, actor, actorRole, key, body, audit, event, idemKey, requestId }) {
        const self = this;
        await tx(async (txId) => {
          await self.idempotencySet(scope, actor, key, body, txId);
          await self.auditInsert({ ...audit, actor, actorRole: actorRole ?? null, requestId }, txId);
          await self.outboxInsert({ ...event, payload: event.payload ?? body, idempotencyKey: idemKey }, txId);
        });
      },
      async outboxPending() {
        const rows = await many(
          "SELECT * FROM outbox_events WHERE dispatch_status = 'Pending' ORDER BY created_at ASC, id ASC",
        );
        return rows.map((r) => ({
          id: r.id, eventType: r.event_type, entityType: r.entity_type, entityId: r.entity_id,
          payload: jparse(r.payload, {}), idempotencyKey: r.idempotency_key,
          dispatchStatus: r.dispatch_status, attempts: r.attempts ?? 0,
          nextAttemptAt: r.next_attempt_at ?? null, createdAt: r.created_at,
        }));
      },
      async outboxUpdate(id, { dispatchStatus, attempts, nextAttemptAt, sentAt }) {
        await q(
          `UPDATE outbox_events SET dispatch_status = :status, attempts = :attempts,
             next_attempt_at = :nextAttemptAt, sent_at = :sentAt,
             published_at = CASE WHEN :status = 'Sent' THEN :sentAt ELSE published_at END
           WHERE id::text = :id`,
          [param('id', id), param('status', dispatchStatus), param('attempts', attempts ?? 0),
           param('nextAttemptAt', nextAttemptAt ?? null), param('sentAt', sentAt ?? null)],
        );
      },
    },
  };
}
