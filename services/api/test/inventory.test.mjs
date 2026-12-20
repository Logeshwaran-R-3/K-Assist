import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import { inviteStaffMember, acceptStaffMembership } from '../src/staff.mjs';
import { createSupplierStore } from '../src/supplier.mjs';
import {
  appendMovement, projectedQty, replayProjection,
  verifyProjection, latestMovements, reverseMovement, reconcileStock,
  deriveLowStock, evaluateLowStock, stockFlag,
} from '../src/inventory.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const T = (n) => `2026-12-18T10:${String(n).padStart(2, '0')}:00.000Z`;
const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };
const mkInv = () => { const backing = createSupplierStore(); return { inv: createMemoryRepositories({ supplierStore: backing }).inventory, backing }; };
const rejectsWith = (promise, status) => assert.rejects(promise, (e) => e.status === status);

test('T-050 sign rules: Opening/Purchase/Receipt positive-only; Adjustment/Reversal need reason', async () => {
  const { inv } = mkInv();
  await rejectsWith(appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -5, type: 'Purchase' }, T(0)), 400);
  await rejectsWith(appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -5, type: 'VerifiedReceipt' }, T(0)), 400);
  await rejectsWith(appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 0, type: 'Opening' }, T(0)), 400);
  await rejectsWith(appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -1, type: 'Adjustment' }, T(0)), 400);
  const ok = await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -2, type: 'Adjustment', reason: 'Damaged' }, T(0));
  assert.equal(ok.balance, -2);
});

test('T-050 projection: replay equals projection after mixed movements; sale negative flagged (OD-09)', async () => {
  const { inv } = mkInv();
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 50, type: 'Opening' }, T(0));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 20, type: 'Purchase' }, T(1));
  const sale = await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -75, type: 'Sale', source: 'Voice' }, T(2));
  assert.equal(sale.balance, -5);
  assert.equal(sale.negativeStock, true);
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 30, type: 'VerifiedReceipt', source: 'DeliveryReceipt' }, T(3));
  assert.equal(await projectedQty(inv, 'shop-1', 'v1'), 25);
  assert.equal(await replayProjection(inv, 'shop-1', 'v1'), 25);
  assert.equal(await verifyProjection(inv, 'shop-1', 'v1'), true);
  // other shop/variant isolated
  assert.equal(await projectedQty(inv, 'shop-1', 'v2'), 0);
});

test('T-050 latest-five: created_at DESC, id DESC, limit honoured', async () => {
  const { inv } = mkInv();
  for (let i = 0; i < 7; i++) await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 1, type: 'Purchase' }, T(i));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v2', delta: 9, type: 'Purchase' }, T(9));
  const latest = await latestMovements(inv, { shopId: 'shop-1', variantId: 'v1' });
  assert.equal(latest.length, 5);
  assert.equal(latest[0].id, 'mov-7');
  assert.equal(latest[4].id, 'mov-3');
  assert.equal((await latestMovements(inv, { shopId: 'shop-1' })).length, 5);
});

test('T-052 reverse restores qty exactly once; reversal-of-reversal blocked', async () => {
  const { inv } = mkInv();
  const m = await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 10, type: 'Purchase' }, T(0));
  const rev = await reverseMovement(inv, { movementId: m.id, reason: 'Entered twice' }, T(1));
  assert.equal(rev.delta, -10);
  assert.equal(rev.reverses, m.id);
  assert.equal(await projectedQty(inv, 'shop-1', 'v1'), 0);
  await rejectsWith(reverseMovement(inv, { movementId: m.id, reason: 'again' }, T(2)), 409);
  await rejectsWith(reverseMovement(inv, { movementId: rev.id, reason: 'undo the undo' }, T(2)), 409);
  await rejectsWith(reverseMovement(inv, { movementId: m.id }, T(2)), 409); // already reversed wins over reason check
});

test('T-052 reconciliation posts Adjustment deltas only where counted differs', async () => {
  const { inv } = mkInv();
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 10, type: 'Opening' }, T(0));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v2', delta: 4, type: 'Opening' }, T(0));
  const session = await reconcileStock(inv, { shopId: 'shop-1', lines: [{ variantId: 'v1', countedQty: 7 }, { variantId: 'v2', countedQty: 4 }] }, T(1));
  assert.equal(session.lines[0].delta, -3);
  assert.ok(session.lines[0].movementId);
  assert.equal(session.lines[1].movementId, null);
  assert.equal(await projectedQty(inv, 'shop-1', 'v1'), 7);
  assert.equal(await verifyProjection(inv, 'shop-1', 'v1'), true);
});

test('T-080 derivation: Out at <=0, Low at <=threshold, ranking Out-first then qty asc', async () => {
  const { inv } = mkInv();
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v-out', delta: 5, type: 'Opening' }, T(0));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v-out', delta: -5, type: 'Sale' }, T(1));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v-low2', delta: 2, type: 'Opening' }, T(0));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v-low1', delta: 1, type: 'Opening' }, T(0));
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v-ok', delta: 50, type: 'Opening' }, T(0));
  const thresholds = new Map([['v-out', 3], ['v-low1', 5], ['v-low2', 5], ['v-ok', 5], ['v-unstocked', 4]]);
  const rows = await deriveLowStock(inv, { shopId: 'shop-1', thresholds });
  assert.deepEqual(rows.map((r) => r.variantId), ['v-out', 'v-unstocked', 'v-low1', 'v-low2']);
  assert.equal(rows[0].flag, 'Out');
  assert.equal(rows[1].flag, 'Out'); // threshold-configured but never stocked: qty 0
  assert.equal(stockFlag(0, 0), 'Out');
  assert.equal(stockFlag(3, 3), 'Low');
  assert.equal(stockFlag(4, 3), 'Ok');
});
test('T-080 episodes: enter once, no re-emit while Low, exit on recovery, threshold-edit sweep catches', async () => {
  const { inv } = mkInv();
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 10, type: 'Opening' }, T(0));
  const thresholds = new Map([['v1', 5]]);
  let r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(1) });
  assert.deepEqual(r.events, []);
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -6, type: 'Sale' }, T(2)); // qty 4 <= 5 Low
  r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(3) });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].to, 'Low');
  r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(4) });
  assert.deepEqual(r.events, []); // still Low: no duplicate episode event
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: -4, type: 'Sale' }, T(5)); // qty 0 Out
  r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(6) });
  assert.equal(r.events[0].to, 'Out');
  await appendMovement(inv, { shopId: 'shop-1', variantId: 'v1', delta: 20, type: 'Purchase' }, T(7)); // qty 20 Ok
  r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(8) });
  assert.equal(r.events[0].to, 'Ok');
  // threshold raised above qty: sweep (no movement) must catch the crossing
  thresholds.set('v1', 25);
  r = await evaluateLowStock(inv, { shopId: 'shop-1', thresholds, now: T(9) });
  assert.equal(r.events.length, 1);
  assert.equal(r.events[0].to, 'Low');
});

test('HTTP: low-stock route is shop-scoped and reports transitions', async () => {
  const { handle, stores } = createApp();
  stores.catalogue.shopVariants.set('shop-1|v1', { pricePaise: 100, threshold: 5, provisional: false });
  await handle({ method: 'POST', path: '/inventory/movements', principal: RET, headers: { 'idempotency-key': 'ls-1' }, body: { shopId: 'shop-1', variantId: 'v1', delta: 3, type: 'Opening' } });
  const res = await handle({ method: 'GET', path: '/inventory/low-stock?shopId=shop-1', principal: RET });
  assert.equal(res.status, 200);
  assert.equal(res.body.rows[0].flag, 'Low');
  assert.equal(res.body.transitions[0].to, 'Low');
  const again = await handle({ method: 'GET', path: '/inventory/low-stock?shopId=shop-1', principal: RET });
  assert.deepEqual(again.body.transitions, []);
  const outsider = { userId: 'x', role: 'Retailer', shopIds: ['shop-9'] };
  assert.equal((await handle({ method: 'GET', path: '/inventory/low-stock?shopId=shop-1', principal: outsider })).status, 403);
});

test('HTTP: owner records Opening, staff helper needs inventoryHelp, reverse + latest-five scoped', async () => {
  const { handle, stores } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const open = await post('/inventory/movements', RET, 'inv-1', { shopId: 'shop-1', variantId: 'v1', delta: 12, type: 'Opening' });
  assert.equal(open.status, 201);
  assert.equal(open.body.balance, 12);
  // cross-shop owner attempt forbidden
  assert.equal((await post('/inventory/movements', RET, 'inv-2', { shopId: 'shop-2', variantId: 'v1', delta: 1, type: 'Purchase' })).status, 403);
  // negative purchase rejected by ledger rules
  assert.equal((await post('/inventory/movements', RET, 'inv-3', { shopId: 'shop-1', variantId: 'v1', delta: -1, type: 'Purchase' })).status, 400);
  // staff without inventoryHelp forbidden; with it allowed
  const plain = { userId: 'staff-plain', role: 'Staff', shopIds: ['shop-1'] };
  const { membership: m1 } = await inviteStaffMember(stores.repos, { actor: RET, shopId: 'shop-1', mobile: '9000000001', perms: ['locationSearch'] }, T(0));
  await acceptStaffMembership(stores.repos, { actor: { userId: 'staff-plain', mobile: '9000000001' }, membershipId: m1.id }, T(0));
  assert.equal((await post('/inventory/movements', plain, 'inv-4', { shopId: 'shop-1', variantId: 'v1', delta: 5, type: 'Purchase' })).status, 403);
  const helper = { userId: 'staff-help', role: 'Staff', shopIds: ['shop-1'] };
  const { membership: m2 } = await inviteStaffMember(stores.repos, { actor: RET, shopId: 'shop-1', mobile: '9000000002', perms: ['inventoryHelp'] }, T(0));
  await acceptStaffMembership(stores.repos, { actor: { userId: 'staff-help', mobile: '9000000002' }, membershipId: m2.id }, T(0));
  assert.equal((await post('/inventory/movements', helper, 'inv-5', { shopId: 'shop-1', variantId: 'v1', delta: 5, type: 'Purchase' })).status, 201);
  // latest-five readable by owner; outsider denied
  const latest = await handle({ method: 'GET', path: '/inventory/latest?shopId=shop-1&variantId=v1', principal: RET });
  assert.equal(latest.status, 200);
  assert.equal(latest.body.movements.length, 2);
  const outsider = { userId: 'x', role: 'Retailer', shopIds: ['shop-9'] };
  assert.equal((await handle({ method: 'GET', path: '/inventory/latest?shopId=shop-1', principal: outsider })).status, 403);
  // reverse the opening (idempotent-key replay must not double-reverse)
  const revBody = { movementId: open.body.id, reason: 'Wrong opening count' };
  const rev = await post('/inventory/reverse', RET, 'inv-6', revBody);
  assert.equal(rev.status, 201);
  assert.equal(rev.body.delta, -12);
  const replay = await post('/inventory/reverse', RET, 'inv-6', revBody);
  assert.equal(replay.replayed, true);
  assert.equal(await projectedQty(stores.repos.inventory, 'shop-1', 'v1'), 5);
  assert.equal((await post('/inventory/reverse', RET, 'inv-7', revBody)).status, 409);
});

test('HTTP: GET /inventory/latest without variantId returns shop-wide movements newest first (Recent hydration)', async () => {
  const { handle } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  await post('/inventory/movements', RET, 'lm-1', { shopId: 'shop-1', variantId: 'v-atta', delta: 10, type: 'Opening' });
  await post('/inventory/movements', RET, 'lm-2', { shopId: 'shop-1', variantId: 'v-oil', delta: 5, type: 'Purchase' });
  await post('/inventory/movements', RET, 'lm-3', { shopId: 'shop-1', variantId: 'v-atta', delta: -2, type: 'Sale' });
  const res = await handle({ method: 'GET', path: '/inventory/latest?shopId=shop-1&limit=10', principal: RET, headers: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.movements.length, 3);
  assert.equal(res.body.movements[0].variantId, 'v-atta');
  assert.equal(res.body.movements[0].delta, -2);
  assert.equal(res.body.movements[2].variantId, 'v-atta');
  assert.equal(res.body.movements[2].delta, 10);
  assert.ok(res.body.movements[0].id, 'server movement id present for Undo');
});

