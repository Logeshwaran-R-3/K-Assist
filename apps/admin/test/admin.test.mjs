import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQueueBoard, QUEUES } from '../src/queues.mjs';

test('no login gate: queue actions work unauthenticated and record the demo operator', () => {
  const board = createQueueBoard([{ id: 'v1', queue: 'verifications', title: 'Shop', status: 'Requires Review' }]);
  const res = board.act(null, 'v1', { type: 'verify', nextStatus: 'Verified', reason: 'auto GSTIN ok' });
  assert.equal(res.ok, true);
  assert.equal(res.item.status, 'Verified');
  assert.equal(res.item.history[0].by, 'demo-operator');
  assert.equal(res.item.history[0].reason, 'auto GSTIN ok');
  const named = board.act({ userId: 'ops-1' }, 'v1', { type: 'note', reason: 'checked' });
  assert.equal(named.item.history[1].by, 'ops-1');
});

test('queue list/detail pattern across all queues', () => {
  const board = createQueueBoard([
    { id: 'v1', queue: 'verifications', title: 'Flagged shop', status: 'Requires Review', createdAt: '2026-01-01' },
    { id: 'r1', queue: 'review-reports', title: 'Reported review', status: 'Flagged', createdAt: '2026-01-02' },
  ]);
  for (const q of QUEUES) assert.ok(Array.isArray(board.list(q)), q);
  assert.equal(board.list('verifications')[0].id, 'v1');
  assert.equal(board.detail('r1').title, 'Reported review');
  assert.equal(board.detail('missing'), null);
  assert.throws(() => board.list('bogus'), /Unknown queue/);
});

test('act() validates item and action shape', () => {
  const board = createQueueBoard([{ id: 'v1', queue: 'verifications', title: 'Shop', status: 'Requires Review' }]);
  assert.equal(board.act(null, 'missing', { type: 'verify' }).status, 404);
  assert.equal(board.act(null, 'v1', {}).status, 400);
});
