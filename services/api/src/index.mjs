// K-Assist API skeleton (T-012 / SDD §9-10, FR-XCU-001/002, NOT-004).
// Framework-free handler core so the same logic runs in Lambda (T-AWS-06) later:
// handle({method, path, headers, body, principal}) -> {status, body, requestId, replayed}
// principal is resolved upstream (Cognito JWT in AWS; injected object in tests).

export class ApiError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message); this.status = status; this.code = code; this.extra = extra;
  }
}
export const errors = {
  unauthenticated: (m = 'Authentication required') => new ApiError(401, 'UNAUTHENTICATED', m),
  forbidden: (m = 'Forbidden') => new ApiError(403, 'FORBIDDEN', m),
  notFound: (m = 'Not found') => new ApiError(404, 'NOT_FOUND', m),
  invalidTransition: (currentState, m = 'Invalid state transition') =>
    new ApiError(409, 'INVALID_TRANSITION', m, { currentState }),
  conflict: (m = 'Conflict') => new ApiError(409, 'CONFLICT', m),
  idempotencyRequired: () => new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for mutations'),
};

export function requirePrincipal(principal) {
  if (!principal || !principal.userId) throw errors.unauthenticated();
  return principal;
}
export function requireRole(principal, ...roles) {
  requirePrincipal(principal);
  if (!roles.includes(principal.role)) throw errors.forbidden(`Requires role: ${roles.join('|')}`);
  return principal;
}
// Shop-scope guard (SDD §10): principal must belong to the target shop.
export function requireShopScope(principal, shopId) {
  requirePrincipal(principal);
  if (principal.role === 'Admin') return principal;
  const shops = principal.shopIds ?? (principal.shopId ? [principal.shopId] : []);
  if (!shops.includes(shopId)) throw errors.forbidden('Outside shop scope');
  return principal;
}

// In-memory stores behind interfaces — swap for Aurora implementations (T-AWS-04) without handler changes.
export function createStores() {
  return {
    idempotency: new Map(), // `${scope}|${actor}|${key}` -> responseRef
    audit: [],              // {entityType, entityId, action, actor, requestId, at}
    outbox: [],             // {eventType, entityType, entityId, payload, idempotencyKey, requestId}
    commits: 0,
  };
}

let seq = 0;
export function createApp(stores = createStores()) {
  async function handle({ method, path, headers = {}, body = null, principal = null }) {
    const requestId = headers['x-request-id'] ?? `req-${++seq}-${Date.now()}`;
    try {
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
  if (method === 'GET' && path === '/health') {
    return { status: 200, body: { ok: true, service: 'kassist-api-skeleton' } };
  }
  if (method === 'GET' && path === '/me') {
    requirePrincipal(principal);
    return { status: 200, body: { userId: principal.userId, role: principal.role, shopIds: principal.shopIds ?? [] } };
  }
  if (method === 'GET' && path === '/admin/queues') {
    requireRole(principal, 'Admin');
    return { status: 200, body: { queues: ['verifications', 'catalogue-proposals', 'review-reports', 'discrepancy-escalations'] } };
  }
  if (method === 'POST' && path === '/commits/demo') {
    // Demonstrates the commit contract every real mutation will reuse (T-012):
    // auth + shop scope + Idempotency-Key + single audit/outbox on first apply, replay on retry (C-05).
    requirePrincipal(principal);
    const shopId = body?.shopId;
    if (!shopId) throw new ApiError(400, 'VALIDATION', 'shopId is required');
    requireShopScope(principal, shopId);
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
  throw errors.notFound(`No route ${method} ${path}`);
}
