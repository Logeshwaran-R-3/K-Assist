// Inventory ledger (T-050, SDD §11): the single writer for stock
// movements. Every stock change inserts a movement and upserts the
// projection in the same step; replaying movements must always equal
// the projection (C-09). Sign rules per type: Purchase/Receipt/Opening
// deltas must be > 0; Sale may go negative only flagged (OD-09
// warn+allow); Adjustment/Reversal any sign with a reason.
// The store shape matches supplier.mjs ({movements, stock, seq}) so
// receipt commits share this ledger/projection.
import { ApiError, errors } from './authz.mjs';

export const MOVEMENT_TYPES = ['Opening', 'Purchase', 'Sale', 'VerifiedReceipt', 'Adjustment', 'Reversal'];
const POSITIVE_ONLY = ['Opening', 'Purchase', 'VerifiedReceipt'];

export function createInventoryStore() {
  return { movements: [], stock: new Map(), seq: 0, reconciliationSessions: [] };
}

// Async repository-backed: functions below take the inventory repo
// (repositories.mjs `repos.inventory`); movement insert + projection
// upsert stay one step via appendMovementRecord.
export async function projectedQty(inv, shopId, variantId) {
  return inv.getProjection(shopId, variantId);
}

function validateMovementParams({ shopId, variantId, delta, type, reason }) {
  if (!shopId || !variantId) throw new ApiError(400, 'VALIDATION', 'shopId and variantId are required');
  if (!MOVEMENT_TYPES.includes(type)) throw new ApiError(400, 'VALIDATION', `type must be one of: ${MOVEMENT_TYPES.join(', ')}`);
  if (!Number.isInteger(delta) || delta === 0) throw new ApiError(400, 'VALIDATION', 'delta must be a non-zero integer');
  if (POSITIVE_ONLY.includes(type) && delta < 0) throw new ApiError(400, 'VALIDATION', `${type} movements must be positive`);
  if ((type === 'Adjustment' || type === 'Reversal') && !reason?.trim()) {
    throw new ApiError(400, 'VALIDATION', `${type} movements require a reason`);
  }
}

export async function appendMovement(inv, { shopId, variantId, delta, type, source = 'Manual', reason = null, actor = null, orderId = null }, now = new Date().toISOString()) {
  validateMovementParams({ shopId, variantId, delta, type, reason });
  const balance = (await inv.getProjection(shopId, variantId)) + delta;
  const movement = {
    id: inv.nextId(),
    shopId,
    variantId,
    delta,
    type,
    source,
    reason,
    actor,
    orderId,
    balance,
    negativeStock: balance < 0,
    at: now,
  };
  return inv.appendMovementRecord(movement);
}


// C-09 rebuild check: SUM(delta) per variant must equal the projection.
export async function replayProjection(inv, shopId, variantId) {
  const movements = await inv.listMovements({ shopId, variantId });
  return movements.reduce((s, m) => s + m.delta, 0);
}

export async function verifyProjection(inv, shopId, variantId) {
  return (await replayProjection(inv, shopId, variantId)) === (await projectedQty(inv, shopId, variantId));
}

// Latest-five (FR-INV-008 read side): created_at DESC, id DESC.
export async function latestMovements(inv, { shopId, variantId, limit = 5 }) {
  const movements = await inv.listMovements({ shopId, variantId });
  return movements
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    .slice(0, limit);
}

export async function reverseMovement(inv, { movementId, reason, actor }, now = new Date().toISOString()) {
  const orig = await inv.getMovement(movementId);
  if (!orig) throw errors.notFound(`No movement ${movementId}`);
  if (orig.type === 'Reversal') throw errors.invalidTransition('Reversal', 'A reversal cannot be reversed');
  const shopMovements = await inv.listMovements({ shopId: orig.shopId });
  if (shopMovements.some((m) => m.reverses === orig.id)) throw errors.invalidTransition(orig.type, 'Movement is already reversed');
  if (!reason?.trim()) throw new ApiError(400, 'VALIDATION', 'A reversal reason is required');
  const reversal = await appendMovement(inv, {
    shopId: orig.shopId, variantId: orig.variantId, delta: -orig.delta, type: 'Reversal',
    source: 'Correction', reason, actor, orderId: orig.orderId ?? null,
  }, now);
  reversal.reverses = orig.id;
  orig.reversedBy = reversal.id;
  if (inv.saveMovement) { await inv.saveMovement(reversal); await inv.saveMovement(orig); }
  return reversal;
}

// Physical-count reconciliation (FR-INV-009): counted-vs-system deltas
// become Adjustment movements; the session record keeps both numbers.
export async function reconcileStock(inv, { shopId, lines, actor }, now = new Date().toISOString()) {
  if (!Array.isArray(lines) || lines.length === 0) throw new ApiError(400, 'VALIDATION', 'count lines are required');
  const planned = [];
  for (const line of lines) {
    if (!line?.variantId) throw new ApiError(400, 'VALIDATION', 'each count line needs a variantId');
    if (!Number.isInteger(line.countedQty) || line.countedQty < 0) throw new ApiError(400, 'VALIDATION', 'countedQty must be a non-negative integer');
    const systemQty = await projectedQty(inv, shopId, line.variantId);
    planned.push({ variantId: line.variantId, systemQty, countedQty: line.countedQty, delta: line.countedQty - systemQty });
  }
  const sessionLines = [];
  for (const p of planned) {
    const movement = p.delta !== 0
      ? await appendMovement(inv, { shopId, variantId: p.variantId, delta: p.delta, type: 'Adjustment', source: 'Reconciliation', reason: 'Physical count session', actor }, now)
      : null;
    sessionLines.push({ ...p, movementId: movement?.id ?? null });
  }
  const session = {
    id: inv.nextId('recon'),
    shopId,
    actor: actor ?? null,
    at: now,
    lines: sessionLines,
  };
  await inv.addReconciliationSession(session);
  return session;
}

// ---------- low-stock derivation (T-080, FR-LOW-003, SDD §15) ----------

export function stockFlag(qty, threshold) {
  if (qty <= 0) return 'Out';
  if (qty <= threshold) return 'Low';
  return 'Ok';
}

// thresholds: Map variantId -> threshold. Rows cover every variant
// with projection stock or a configured threshold, flagged only,
// sorted Out first then lowest quantity (dashboard ranking).
export async function deriveLowStock(inv, { shopId, thresholds }) {
  const variantIds = new Set([...thresholds.keys()]);
  for (const v of await inv.listProjectionKeys(shopId)) variantIds.add(v);
  const rows = [];
  for (const variantId of variantIds) {
    const qty = await projectedQty(inv, shopId, variantId);
    const threshold = thresholds.get(variantId) ?? 0;
    const flag = stockFlag(qty, threshold);
    if (flag === 'Ok') continue;
    const last = (await latestMovements(inv, { shopId, variantId, limit: 1 }))[0];
    rows.push({ variantId, qty, threshold, flag, lastMovementAt: last?.at ?? null });
  }
  rows.sort((a, b) => (a.flag === b.flag ? a.qty - b.qty : a.flag === 'Out' ? -1 : 1));
  return rows;
}

// Episode evaluator: emits an event only on ENTERING Low/Out (and on
// exit to Ok), deduped by retained per-variant state on the store.
// Runs on every movement commit and on the scheduled sweep (which
// also catches threshold edits).
export async function evaluateLowStock(inv, { shopId, thresholds, now = new Date().toISOString() }) {
  const prevFlags = inv.getLowStockFlags ? await inv.getLowStockFlags(shopId) : new Map();
  const rows = await deriveLowStock(inv, { shopId, thresholds });
  const currentByVariant = new Map(rows.map((r) => [r.variantId, r]));
  const tracked = new Set([...prevFlags.keys()]);
  for (const v of thresholds.keys()) tracked.add(v);
  for (const r of rows) tracked.add(r.variantId);
  const events = [];
  for (const variantId of tracked) {
    const row = currentByVariant.get(variantId);
    const flag = row?.flag ?? 'Ok';
    const prev = prevFlags.get(variantId) ?? 'Ok';
    if (flag !== prev) {
      events.push({ variantId, from: prev, to: flag, qty: row?.qty ?? (await projectedQty(inv, shopId, variantId)), threshold: thresholds.get(variantId) ?? 0, at: now });
      if (inv.setLowStockFlag) {
        await inv.setLowStockFlag(shopId, variantId, flag === 'Ok' ? null : flag);
      } else if (inv.lowStockState) {
        const key = `${shopId}|${variantId}`;
        if (flag === 'Ok') inv.lowStockState.delete(key); else inv.lowStockState.set(key, flag);
      }
    }
  }
  return { rows, events };
}
