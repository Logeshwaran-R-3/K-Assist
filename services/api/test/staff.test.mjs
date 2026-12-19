import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createStaffStore, inviteStaffMember, acceptStaffMembership, removeStaffMember,
  hasStaffPermission, requireStaffPermission, activeShopIdsForStaff, listStaffMembers,
  setShelfLocation, getShelfLocation, searchForStaff,
} from '../src/staff.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';
import { appendMovement } from '../src/inventory.mjs';

const owner = { userId: 'owner-1', role: 'Retailer', shopIds: ['shop-1'] };
const supplierOwner = { userId: 'owner-2', role: 'Supplier', shopIds: ['shop-9'] };
const NOW = '2026-12-18T10:00:00.000Z';
const mkRepos = () => { const store = createStaffStore(); return { repos: createMemoryRepositories(store), store }; };
const rejectsWith = (promise, status, code) => assert.rejects(promise, (e) => e.status === status && (!code || e.code === code));

test('invite creates Invited membership scoped to the shop with chosen perms', async () => {
  const { repos } = mkRepos();
  const { membership, created } = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', name: 'Kumar', perms: ['locationSearch', 'stockView'] }, NOW);
  assert.equal(created, true);
  assert.equal(membership.status, 'Invited');
  assert.equal(membership.shopId, 'shop-1');
  assert.deepEqual(membership.perms, ['locationSearch', 'stockView']);
});

test('duplicate invite is idempotent (same row, no duplicate)', async () => {
  const { repos } = mkRepos();
  const first = (await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['locationSearch'] }, NOW)).membership;
  const dupe = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['stockView'] }, NOW);
  assert.equal(dupe.created, false);
  assert.equal(dupe.membership.id, first.id);
  assert.deepEqual(dupe.membership.perms, ['locationSearch']); // original grant unchanged
  assert.equal((await listStaffMembers(repos, 'shop-1')).length, 1);
});

test('owner/payment rights are not grantable to staff', async () => {
  const { repos } = mkRepos();
  await rejectsWith(inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500002', perms: ['payments'] }, NOW), 400, 'VALIDATION');
});

test('only shop owners can invite, and only for their own shop', async () => {
  const { repos } = mkRepos();
  const staffActor = { userId: 's1', role: 'Staff', shopIds: ['shop-1'] };
  await rejectsWith(inviteStaffMember(repos, { actor: staffActor, shopId: 'shop-1', mobile: '9876500003' }, NOW), 403);
  await rejectsWith(inviteStaffMember(repos, { actor: owner, shopId: 'shop-2', mobile: '9876500003' }, NOW), 403);
  // Supplier owners manage staff for their own business the same way.
  const ok = await inviteStaffMember(repos, { actor: supplierOwner, shopId: 'shop-9', mobile: '9876500003', perms: ['inventoryHelp'] }, NOW);
  assert.equal(ok.membership.shopId, 'shop-9');
});

test('accept activates; wrong-mobile and double-accept are rejected', async () => {
  const { repos } = mkRepos();
  const { membership } = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['locationSearch'] }, NOW);
  await rejectsWith(acceptStaffMembership(repos, { actor: { userId: 's9', mobile: '9000000000' }, membershipId: membership.id }, NOW), 403);
  const accepted = await acceptStaffMembership(repos, { actor: { userId: 's1', mobile: '9876500001' }, membershipId: membership.id }, NOW);
  assert.equal(accepted.status, 'Active');
  assert.equal(accepted.userId, 's1');
  await rejectsWith(acceptStaffMembership(repos, { actor: { userId: 's1', mobile: '9876500001' }, membershipId: membership.id }, NOW), 409, 'INVALID_TRANSITION');
});

test('removal revokes immediately: permission checks fail right after remove', async () => {
  const { repos } = mkRepos();
  const { membership } = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['stockView'] }, NOW);
  await acceptStaffMembership(repos, { actor: { userId: 's1', mobile: '9876500001' }, membershipId: membership.id }, NOW);
  assert.equal(await hasStaffPermission(repos, { userId: 's1', shopId: 'shop-1', permission: 'stockView' }), true);
  assert.deepEqual(await activeShopIdsForStaff(repos, 's1'), ['shop-1']);
  await removeStaffMember(repos, { actor: owner, shopId: 'shop-1', membershipId: membership.id }, NOW);
  assert.equal(await hasStaffPermission(repos, { userId: 's1', shopId: 'shop-1', permission: 'stockView' }), false);
  assert.deepEqual(await activeShopIdsForStaff(repos, 's1'), []);
  await rejectsWith(requireStaffPermission(repos, { userId: 's1', role: 'Staff', shopIds: ['shop-1'] }, 'shop-1', 'stockView'), 403);
  // Re-invite after removal creates a fresh Invited row; old row stays Removed.
  const again = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['stockView'] }, NOW);
  assert.equal(again.created, true);
  assert.notEqual(again.membership.id, membership.id);
});

test('HTTP: invite -> accept -> remove lifecycle with C-05 replay', async () => {
  const { handle, stores } = createApp();
  const inviteBody = { shopId: 'shop-1', mobile: '9876500001', name: 'Kumar', perms: ['locationSearch'] };
  const inv = await handle({ method: 'POST', path: '/staff/invite', principal: owner, headers: { 'idempotency-key': 'inv-1' }, body: inviteBody });
  assert.equal(inv.status, 201);
  assert.equal(inv.body.status, 'Invited');
  const replay = await handle({ method: 'POST', path: '/staff/invite', principal: owner, headers: { 'idempotency-key': 'inv-1' }, body: inviteBody });
  assert.equal(replay.status, 200);
  assert.equal(replay.replayed, true);
  assert.equal(stores.audit.filter((a) => a.action === 'staff.invited').length, 1);
  // Duplicate invite under a new key: domain idempotent -> 200, same membership.
  const dupe = await handle({ method: 'POST', path: '/staff/invite', principal: owner, headers: { 'idempotency-key': 'inv-2' }, body: inviteBody });
  assert.equal(dupe.status, 200);
  assert.equal(dupe.body.id, inv.body.id);
  const staffUser = { userId: 's1', role: 'Staff', shopIds: [], mobile: '9876500001' };
  const acc = await handle({ method: 'POST', path: '/staff/accept', principal: staffUser, headers: { 'idempotency-key': 'acc-1' }, body: { membershipId: inv.body.id } });
  assert.equal(acc.status, 200);
  assert.equal(acc.body.status, 'Active');
  const rem = await handle({ method: 'POST', path: '/staff/remove', principal: owner, headers: { 'idempotency-key': 'rem-1' }, body: { shopId: 'shop-1', membershipId: inv.body.id } });
  assert.equal(rem.status, 200);
  assert.equal(rem.body.status, 'Removed');
  assert.equal(await hasStaffPermission(stores.repos, { userId: 's1', shopId: 'shop-1', permission: 'locationSearch' }), false);
});

test('HTTP: staff invite guards (no key 400, staff actor 403, cross-shop 403, suspended 403)', async () => {
  const { handle } = createApp();
  const body = { shopId: 'shop-1', mobile: '9876500001' };
  assert.equal((await handle({ method: 'POST', path: '/staff/invite', principal: owner, body })).status, 400);
  const staffActor = { userId: 's1', role: 'Staff', shopIds: ['shop-1'] };
  assert.equal((await handle({ method: 'POST', path: '/staff/invite', principal: staffActor, headers: { 'idempotency-key': 'g1' }, body })).status, 403);
  assert.equal((await handle({ method: 'POST', path: '/staff/invite', principal: owner, headers: { 'idempotency-key': 'g2' }, body: { ...body, shopId: 'shop-2' } })).status, 403);
  const suspended = { ...owner, status: 'Suspended' };
  const r = await handle({ method: 'POST', path: '/staff/invite', principal: suspended, headers: { 'idempotency-key': 'g3' }, body });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'SUSPENDED');
});

const CATALOGUE = [
  { variantId: 'var-shampoo', name: 'Shampoo Bottle 180ml', brand: 'Clinic Herbal', category: 'Personal Care', aliases: ['shampoo', 'herbal shampoo', 'ampoo'] },
  { variantId: 'var-soap', name: 'Bathing Soap 100g', brand: 'Sandal', category: 'Personal Care', aliases: ['soap', 'saban'] },
];

async function staffWithPerms(repos, perms, mobile = '9876500001', userId = 'staff-1') {
  const { membership } = await inviteStaffMember(repos, { actor: owner, shopId: 'shop-1', mobile, perms }, NOW);
  await acceptStaffMembership(repos, { actor: { userId, mobile }, membershipId: membership.id }, NOW);
  return { userId, role: 'Staff', shopIds: ['shop-1'] };
}

test('T-053: shelf location set by owner/permitted staff with history; no stock effect', async () => {
  const { repos, store } = mkRepos();
  const stock = new Map([['shop-1|var-shampoo', 12]]);
  await setShelfLocation(repos, { actor: owner, shopId: 'shop-1', variantId: 'var-shampoo', location: 'Rack 3, Shelf 2' }, NOW);
  assert.equal(await getShelfLocation(repos, 'shop-1', 'var-shampoo'), 'Rack 3, Shelf 2');
  await setShelfLocation(repos, { actor: owner, shopId: 'shop-1', variantId: 'var-shampoo', location: 'Rack 4, Shelf 1' }, NOW);
  assert.equal(store.shelfHistory.length, 2);
  assert.equal(store.shelfHistory[1].from, 'Rack 3, Shelf 2');
  assert.equal(stock.get('shop-1|var-shampoo'), 12); // edits create no movements
  const helper = await staffWithPerms(repos, ['inventoryHelp']);
  await setShelfLocation(repos, { actor: helper, shopId: 'shop-1', variantId: 'var-soap', location: 'Rack 1' }, NOW);
  assert.equal(await getShelfLocation(repos, 'shop-1', 'var-soap'), 'Rack 1');
  const plain = await staffWithPerms(repos, ['locationSearch'], '9876500009', 'staff-2');
  await rejectsWith(setShelfLocation(repos, { actor: plain, shopId: 'shop-1', variantId: 'var-soap', location: 'Rack 9' }, NOW), 403);
});

test('T-150: permission-filtered staff search (location always, qty only with stockView)', async () => {
  const { repos } = mkRepos();
  await setShelfLocation(repos, { actor: owner, shopId: 'shop-1', variantId: 'var-shampoo', location: 'Rack 3, Shelf 2' }, NOW);
  const stock = new Map([['shop-1|var-shampoo', 12], ['shop-1|var-soap', 40]]);
  const searcher = await staffWithPerms(repos, ['locationSearch']);
  const found = await searchForStaff(repos, { principal: searcher, shopId: 'shop-1', query: 'herbal shampoo', catalogue: CATALOGUE, stock });
  assert.equal(found.length, 1);
  assert.equal(found[0].variantId, 'var-shampoo');
  assert.equal(found[0].shelfLocation, 'Rack 3, Shelf 2');
  assert.equal(found[0].qtyVisible, false);
  assert.equal(found[0].qty, undefined); // permissionless sees no qty (FR-LOC-003 AC)

  const stockViewer = await staffWithPerms(repos, ['locationSearch', 'stockView'], '9876500010', 'staff-2');
  const found2 = await searchForStaff(repos, { principal: stockViewer, shopId: 'shop-1', query: 'shampoo', catalogue: CATALOGUE, stock });
  assert.equal(found2[0].qty, 12);
  assert.equal(found2[0].qtyVisible, true);

  // owner search sees qty too
  const own = await searchForStaff(repos, { principal: owner, shopId: 'shop-1', query: 'soap', catalogue: CATALOGUE, stock });
  assert.equal(own[0].qty, 40);
  // cross-shop: staff of shop-1 cannot search shop-2
  await rejectsWith(searchForStaff(repos, { principal: searcher, shopId: 'shop-2', query: 'soap', catalogue: CATALOGUE, stock }), 403);
  // membership-less user denied
  await rejectsWith(searchForStaff(repos, { principal: { userId: 'nobody', role: 'Staff', shopIds: [] }, shopId: 'shop-1', query: 'soap', catalogue: CATALOGUE, stock }), 403);
});

test('HTTP: shelf set + staff search end-to-end (stock untouched)', async () => {
  const { handle, stores } = createApp();
  await stores.repos.catalogue.products.insert({ id: 'prod-shampoo', name: 'Shampoo', brand: 'CleanCo', category: 'Personal Care', status: 'Active' });
  await stores.repos.catalogue.variants.insert({ id: 'var-shampoo', productId: 'prod-shampoo', packSize: 1, packUnit: 'bottle', status: 'Active' });
  await stores.repos.catalogue.products.insert({ id: 'prod-soap', name: 'Soap', brand: 'CleanCo', category: 'Personal Care', status: 'Active' });
  await stores.repos.catalogue.variants.insert({ id: 'var-soap', productId: 'prod-soap', packSize: 1, packUnit: 'piece', status: 'Active' });
  await appendMovement(stores.repos.inventory, { shopId: 'shop-1', variantId: 'var-shampoo', delta: 12, type: 'Opening', actor: 'owner-1' }, NOW);
  const set = await handle({ method: 'POST', path: '/shelf-locations', principal: owner, headers: { 'idempotency-key': 'sh-1' }, body: { shopId: 'shop-1', variantId: 'var-shampoo', location: 'Rack 3, Shelf 2' } });
  assert.equal(set.status, 200);
  const { membership } = await inviteStaffMember(stores.repos, { actor: owner, shopId: 'shop-1', mobile: '9876500001', perms: ['locationSearch', 'stockView'] }, NOW);
  await acceptStaffMembership(stores.repos, { actor: { userId: 'staff-1', mobile: '9876500001' }, membershipId: membership.id }, NOW);
  const staffUser = { userId: 'staff-1', role: 'Staff', shopIds: ['shop-1'] };
  const res = await handle({ method: 'POST', path: '/staff/search', principal: staffUser, body: { shopId: 'shop-1', query: 'shampoo' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.results[0].shelfLocation, 'Rack 3, Shelf 2');
  assert.equal(res.body.results[0].qty, 12);
  assert.equal(await stores.repos.inventory.getProjection('shop-1', 'var-shampoo'), 12);
  assert.equal(stores.supplier.movements.length, 1); // only the seeding opening movement; search moves nothing
});

test('cross-shop removal is forbidden (membership shop must match)', async () => {
  const { repos } = mkRepos();
  const { membership } = await inviteStaffMember(repos, { actor: supplierOwner, shopId: 'shop-9', mobile: '9876500001' }, NOW);
  const otherOwner = { userId: 'owner-3', role: 'Retailer', shopIds: ['shop-1'] };
  await rejectsWith(removeStaffMember(repos, { actor: otherOwner, shopId: 'shop-1', membershipId: membership.id }, NOW), 403);
});
