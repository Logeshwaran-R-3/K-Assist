import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizeAdmin, createQueueBoard, QUEUES } from '../src/queues.mjs';

const admin = { userId: 'a1', role: 'Admin' };
const retailer = { userId: 'u1', role: 'Retailer' };

test('non-admin tokens rejected (401 unauthenticated, 403 wrong role)', () => {
  assert.equal(authorizeAdmin(null).status, 401);
  assert.equal(authorizeAdmin(retailer).status, 403);
  assert.equal(authorizeAdmin(admin).ok, true);
});

test('queue list/detail pattern across all queues', () => {
  const board = createQueueBoard([
    { id: 'v1', queue: 'verifications', title: 'Shop pending', status: 'Pending', createdAt: '2026-01-01' },
    { id: 'r1', queue: 'review-reports', title: 'Reported review', status: 'Flagged', createdAt: '2026-01-02' },
  ]);
  for (const q of QUEUES) assert.ok(Array.isArray(board.list(q)), q);
  assert.equal(board.list('verifications')[0].id, 'v1');
  assert.equal(board.detail('r1').title, 'Reported review');
  assert.equal(board.detail('missing'), null);
  assert.throws(() => board.list('bogus'), /Unknown queue/);
});

test('act() requires Admin, audits actor+reason, moves status', () => {
  const board = createQueueBoard([{ id: 'v1', queue: 'verifications', title: 'Shop', status: 'Pending' }]);
  assert.equal(board.act(retailer, 'v1', { type: 'verify' }).ok, false);
  const res = board.act(admin, 'v1', { type: 'verify', nextStatus: 'Verified', reason: 'GSTIN ok' });
  assert.equal(res.ok, true);
  assert.equal(res.item.status, 'Verified');
  assert.equal(res.item.history[0].by, 'a1');
  assert.equal(res.item.history[0].reason, 'GSTIN ok');
  assert.equal(board.act(admin, 'missing', { type: 'verify' }).status, 404);
});
