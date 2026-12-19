// Ops queue board (T-014 shell). There is no Admin login any more
// (T-AWS-03 revision): this console is an unauthenticated local demo shell.
// Do NOT expose it publicly without reinstating authorization — queue
// actions here write only to the browser-local demo state.

export const QUEUES = ['verifications', 'catalogue-proposals', 'review-reports', 'discrepancy-escalations'];

// Queue list/detail pattern reused by verification flags, catalogue,
// reports, escalations. The 'verifications' queue shows automatic
// verification outcomes (Verified / flagged Requires Review records).
// items: [{id, queue, title, status, createdAt}]
export function createQueueBoard(items = []) {
  const byId = new Map(items.map((i) => [i.id, i]));
  return {
    list(queue) {
      if (!QUEUES.includes(queue)) throw new Error(`Unknown queue: ${queue}`);
      return items.filter((i) => i.queue === queue).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
    },
    detail(id) { return byId.get(id) ?? null; },
    act(principal, id, action) {
      const item = byId.get(id);
      if (!item) return { ok: false, status: 404, code: 'NOT_FOUND' };
      if (!action || typeof action.type !== 'string') return { ok: false, status: 400, code: 'VALIDATION' };
      const actor = principal?.userId ?? 'demo-operator';
      item.status = action.nextStatus ?? item.status;
      item.history = [...(item.history ?? []), { action: action.type, by: actor, at: new Date().toISOString(), reason: action.reason ?? null }];
      return { ok: true, item };
    },
  };
}
