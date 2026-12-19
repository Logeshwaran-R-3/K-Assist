// T-AWS-08 unit tests: outbox publisher + notify dispatcher transforms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toEventBridgeEntries, batchEntries, EVENTBRIDGE_BATCH_LIMIT } from '../lib/events-publisher/publisher.mjs';
import { toHintPublishes } from '../lib/events-publisher/dispatcher.mjs';

const row = (over = {}) => ({
  id: 'evt-1', event_type: 'verification.evaluated', entity_type: 'ShopVerification', entity_id: 'shop-1',
  shop_id: 'shop-1', actor_id: 'system', payload: { status: 'Verified' }, idempotency_key: 'k1', created_at: '2026-01-01T00:00:00Z', ...over,
});

test('outbox rows map to EventBridge entries with canonical detail schema', () => {
  const { entries, skipped } = toEventBridgeEntries([row()]);
  assert.equal(skipped.length, 0);
  assert.equal(entries[0].DetailType, 'verification.evaluated');
  assert.equal(entries[0].Source, 'kassist.core');
  const detail = JSON.parse(entries[0].Detail);
  assert.equal(detail.id, 'evt-1');
  assert.equal(detail.entity.type, 'ShopVerification');
  assert.equal(detail.payload.status, 'Verified');
  assert.equal(detail.idempotency_key, 'k1');
});

test('string payloads parse; malformed rows skipped with reasons', () => {
  const { entries, skipped } = toEventBridgeEntries([
    row({ id: 'evt-2', payload: '{"a":1}' }),
    { event_type: 'x' },
    { id: 'evt-3' },
  ]);
  assert.equal(entries.length, 1);
  assert.equal(JSON.parse(entries[0].Detail).payload.a, 1);
  assert.equal(skipped.length, 2);
  assert.ok(skipped.every((s) => s.reason === 'missing_id_or_event_type'));
});

test('PutEvents batching respects the 10-entry API limit', () => {
  const rows = Array.from({ length: 25 }, (_, i) => row({ id: `evt-${i}` }));
  const { entries } = toEventBridgeEntries(rows);
  const batches = batchEntries(entries);
  assert.deepEqual(batches.map((b) => b.length), [10, 10, 5]);
  assert.equal(EVENTBRIDGE_BATCH_LIMIT, 10);
});

test('dispatcher maps SQS records to hint publishes, skips empty bodies', () => {
  const { publishes, skipped } = toHintPublishes([
    { messageId: 'm1', body: JSON.stringify({ 'detail-type': 'lowstock.entered', detail: { entity: { type: 'Shop', id: 'shop-1' }, shop_id: 'shop-1' } }) },
    { messageId: 'm2', body: '' },
  ]);
  assert.equal(publishes.length, 1);
  assert.equal(publishes[0].messageAttributes.detailType.StringValue, 'lowstock.entered');
  assert.equal(JSON.parse(publishes[0].message).hint, 'lowstock.entered');
  assert.deepEqual(skipped, [{ messageId: 'm2', reason: 'empty_body' }]);
});
