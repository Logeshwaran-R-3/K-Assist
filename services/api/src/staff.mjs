// Staff membership (T-023, FR-ONB-006): a Retailer/Supplier shop owner
// invites staff by mobile; the invitee accepts (OTP-proven mobile in
// production) and gains exactly the owner-chosen permission flags for
// that shop only. Staff never receive owner/payment rights.
// Persistence goes through repositories (repositories.mjs): memory
// skeleton by default, Aurora Data API when env-configured.
import { ApiError, errors, requirePrincipal, requireRole, requireShopScope } from './authz.mjs';

export const STAFF_PERMISSIONS = ['locationSearch', 'stockView', 'inventoryHelp'];

export function createStaffStore() {
  return { memberships: new Map(), shelfLocations: new Map(), shelfHistory: [], seq: 0 };
}

export function validateStaffPerms(perms) {
  if (perms === undefined) return [];
  if (!Array.isArray(perms)) throw new ApiError(400, 'VALIDATION', 'perms must be an array');
  const bad = perms.filter((p) => !STAFF_PERMISSIONS.includes(p));
  if (bad.length) {
    throw new ApiError(400, 'VALIDATION', `Staff permissions not grantable: ${bad.join(', ')} (allowed: ${STAFF_PERMISSIONS.join(', ')})`);
  }
  return [...new Set(perms)];
}

export async function inviteStaffMember(repos, { actor, shopId, mobile, name, perms }, now = new Date().toISOString()) {
  requireRole(actor, 'Retailer', 'Supplier');
  requireShopScope(actor, shopId);
  if (!mobile) throw new ApiError(400, 'VALIDATION', 'mobile is required to invite staff');
  const granted = validateStaffPerms(perms);
  const existing = await repos.memberships.findByShopMobile(shopId, mobile);
  // Duplicate invite is idempotent: same shop+mobile returns the live row.
  if (existing && existing.status !== 'Removed') return { membership: existing, created: false };
  const membership = await repos.memberships.insert({
    id: repos.memberships.nextId(),
    shopId,
    userId: null,
    mobile,
    name: name ?? null,
    perms: granted,
    status: 'Invited',
    invitedBy: actor.userId,
    createdAt: now,
    updatedAt: now,
  });
  return { membership, created: true };
}

export async function acceptStaffMembership(repos, { actor, membershipId }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  const m = await repos.memberships.getById(membershipId);
  if (!m) throw errors.notFound(`No staff membership ${membershipId}`);
  if (m.status !== 'Invited') throw errors.invalidTransition(m.status, 'Only an Invited membership can be accepted');
  // Bind-on-accept: when the actor carries a mobile (OTP-proven), it must
  // match the invited mobile; an already-bound userId can only be accepted by them.
  if (actor.mobile && m.mobile && actor.mobile !== m.mobile) throw errors.forbidden('Accepting mobile does not match the invitation');
  if (m.userId && m.userId !== actor.userId) {
    // Aurora invites pre-bind user_id to the internal users.id resolved by
    // mobile at invite time (schema user_id is NOT NULL), which never equals
    // the actor's Cognito sub. The mobile match above already proves this
    // actor is the invitee, so allow the bind when the pre-bound row is this
    // same membership for the invited shop+mobile.
    const sameRow = actor.mobile && m.mobile === actor.mobile
      ? await repos.memberships.findByShopMobile(m.shopId, m.mobile).catch(() => null)
      : null;
    if (sameRow?.id !== m.id) throw errors.forbidden('Membership is bound to another user');
  }
  m.userId = actor.userId;
  m.status = 'Active';
  m.updatedAt = now;
  return repos.memberships.save(m);
}

export async function removeStaffMember(repos, { actor, shopId, membershipId }, now = new Date().toISOString()) {
  requireRole(actor, 'Retailer', 'Supplier');
  requireShopScope(actor, shopId);
  const m = await repos.memberships.getById(membershipId);
  if (!m) throw errors.notFound(`No staff membership ${membershipId}`);
  if (m.shopId !== shopId) throw errors.forbidden('Membership belongs to another shop');
  if (m.status !== 'Removed') {
    m.status = 'Removed';
    m.updatedAt = now;
    await repos.memberships.save(m);
  }
  return m;
}

export async function hasStaffPermission(repos, { userId, shopId, permission }) {
  const active = await repos.memberships.listActiveByUser(userId);
  return active.some((m) => m.shopId === shopId && m.perms.includes(permission));
}

export async function requireStaffPermission(repos, principal, shopId, permission) {
  requirePrincipal(principal);
  if (!(await hasStaffPermission(repos, { userId: principal.userId, shopId, permission }))) {
    throw errors.forbidden(`Staff permission required: ${permission}`);
  }
  return principal;
}

export async function activeShopIdsForStaff(repos, userId) {
  return (await repos.memberships.listActiveByUser(userId)).map((m) => m.shopId);
}

export async function listStaffMembers(repos, shopId) {
  return repos.memberships.listByShop(shopId);
}

// ---------- shelf locations (T-053 slice, FR-LOC-001/004) ----------

export async function setShelfLocation(repos, { actor, shopId, variantId, location, rack, shelf }, now = new Date().toISOString()) {
  requirePrincipal(actor);
  const isOwner = ['Retailer', 'Supplier'].includes(actor.role) && (actor.shopIds ?? []).includes(shopId);
  const isStaffHelper = await hasStaffPermission(repos, { userId: actor.userId, shopId, permission: 'inventoryHelp' });
  if (!isOwner && !isStaffHelper) throw errors.forbidden('Shelf locations are set by the shop owner or permitted staff');
  if (!variantId) throw new ApiError(400, 'VALIDATION', 'variantId is required');
  if (!String(location ?? '').trim()) throw new ApiError(400, 'VALIDATION', 'location is required');
  const record = { shopId, variantId, location: String(location).trim(), rack: rack ?? null, shelf: shelf ?? null, updatedBy: actor.userId, updatedAt: now };
  await repos.shelf.put(record);
  return record;
}

export async function getShelfLocation(repos, shopId, variantId) {
  return repos.shelf.getLocation(shopId, variantId);
}

// ---------- staff search (T-150, FR-LOC-002/003) ----------

export async function searchForStaff(repos, { principal, shopId, query, catalogue, stock }) {
  requirePrincipal(principal);
  const isOwner = ['Retailer', 'Supplier'].includes(principal.role) && (principal.shopIds ?? []).includes(shopId);
  let qtyVisible;
  if (isOwner) {
    qtyVisible = true;
  } else {
    await requireStaffPermission(repos, principal, shopId, 'locationSearch');
    qtyVisible = await hasStaffPermission(repos, { userId: principal.userId, shopId, permission: 'stockView' });
  }
  const q = String(query ?? '').trim().toLowerCase();
  const results = [];
  for (const variant of catalogue ?? []) {
    const haystacks = [variant.variantId, variant.name, variant.brand, variant.category, ...(variant.aliases ?? [])]
      .filter(Boolean)
      .map((s) => String(s).toLowerCase());
    if (q && !haystacks.some((h) => h.includes(q))) continue;
    const qty = stock?.get(`${shopId}|${variant.variantId}`) ?? 0;
    results.push({
      variantId: variant.variantId,
      name: variant.name ?? null,
      brand: variant.brand ?? null,
      category: variant.category ?? null,
      shelfLocation: await repos.shelf.getLocation(shopId, variant.variantId),
      qtyVisible,
      qty: qtyVisible ? qty : undefined,
    });
  }
  results.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  return results;
}
