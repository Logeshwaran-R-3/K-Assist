// Admin gate + queue pattern (T-014 / FR-ADM-001..005).
// Framework-free logic shared by the static shell (public/) and future Amplify build.

export const QUEUES = ['verifications', 'catalogue-proposals', 'review-reports', 'discrepancy-escalations'];

export function authorizeAdmin(principal) {
  if (!principal || !principal.userId) return { ok: false, status: 401, code: 'UNAUTHENTICATED' };
  if (principal.role !== 'Admin') return { ok: false, status: 403, code: 'FORBIDDEN' };
  return { ok: true };
}

// Queue list/detail pattern reused by verification, catalogue, reports, escalations.
// items: [{id, queue, title, status, createdAt}] — real data arrives from Admin APIs (T-161).
export function createQueueBoard(items = []) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    list(queue) {
      if (!QUEUES.includes(queue)) throw new Error(`Unknown queue: ${queue}`);
      return items.filter((i) => i.queue === queue).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    },
    detail(id) { return byId.get(id) ?? null; },
    act(principal, id, action) {
      const gate = authorizeAdmin(principal);
      if (!gate.ok) return gate;
      const item = byId.get(id);
      if (!item) return { ok: false, status: 404, code: 'NOT_FOUND' };
      if (!action || typeof action.type !== 'string') return { ok: false, status: 400, code: 'VALIDATION' };
      item.status = action.nextStatus ?? item.status;
      item.history = [...(item.history ?? []), { action: action.type, by: principal.userId, at: new Date().toISOString(), reason: action.reason ?? null }];
      return { ok: true, item };
    },
  };
}
