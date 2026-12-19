// Lambda adapter for the framework-free API core (T-AWS-06 chassis).
// API Gateway REST proxy event -> handle() -> API GW response.
// Principal: resolved from the Cognito authorizer claims (Business pool).
// Aurora membership/verification/suspension resolution replaces the claim
// hints when domain Lambdas land (SDD §10) — claims here are advisory
// (account_type, primary_shop_id) exactly as the SDD specifies; guards in
// authz.mjs remain the enforcement point. Staff shop scope is unioned
// from active ShopMembership rows (T-023/T-020 slice): a staff JWT
// carries no primary shop, so memberships are the scope source.
// Stores: Aurora Data API repositories (incl. idempotency/audit/outbox)
// when AURORA_DATA_API_* env is configured (T-AWS-04 Batch 1); in-memory
// repositories otherwise (local/dev). Handler code is identical either way.
import { createApp } from './index.mjs';
import { activeShopIdsForStaff } from './staff.mjs';

// T-162 response hardening: API payloads are never cached and never
// sniffed as another content type.
export const SECURITY_HEADERS = {
  'content-type': 'application/json',
  'x-content-type-options': 'nosniff',
  'cache-control': 'no-store',
};

let app;
function getApp() {
  app ??= createApp();
  return app;
}

export function resolvePrincipal(event) {
  const claims = event?.requestContext?.authorizer?.claims
    ?? event?.requestContext?.authorizer?.jwt?.claims
    ?? {};
  if (!claims.sub) return null;
  const primaryShopId = claims['custom:primary_shop_id'];
  return {
    userId: claims.sub,
    role: claims['custom:account_type'] || undefined,
    ...(claims.phone_number ? { mobile: claims.phone_number } : {}),
    shopIds: primaryShopId ? [primaryShopId] : [],
  };
}

export async function handler(event) {
  const headers = {};
  for (const [k, v] of Object.entries(event?.headers ?? {})) headers[k.toLowerCase()] = v;
  let body = null;
  if (event?.body) {
    try {
      body = JSON.parse(event.body);
    } catch {
      return {
        statusCode: 400,
        headers: SECURITY_HEADERS,
        body: JSON.stringify({ error: { code: 'VALIDATION', message: 'Request body must be valid JSON' } }),
      };
    }
  }
  const principal = resolvePrincipal(event);
  if (principal) {
    const staffShops = await activeShopIdsForStaff(getApp().stores.repos, principal.userId);
    if (staffShops.length) principal.shopIds = [...new Set([...(principal.shopIds ?? []), ...staffShops])];
  }
  const result = await getApp().handle({
    method: event?.httpMethod ?? 'GET',
    path: event?.path ?? '/',
    headers,
    body,
    principal,
  });
  return {
    statusCode: result.status,
    headers: SECURITY_HEADERS,
    body: JSON.stringify(result.body),
  };
}
