import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createI18n, createDraftStore, memoryAdapter, fileAdapter, STRINGS } from '../src/index.mjs';

// Hermetic fake fs: proves reload-from-persisted-bytes without touching the real disk/temp.
function fakeFs() {
  const files = new Map();
  return {
    existsSync: (p) => files.has(p),
    readFileSync: (p) => files.get(p),
    writeFileSync: (p, data) => files.set(p, data),
  };
}

test('i18n: en/ta packs have identical keys, Tamil strings present', () => {
  assert.deepEqual(Object.keys(STRINGS.ta).sort(), Object.keys(STRINGS.en).sort());
  const i = createI18n('ta');
  assert.equal(i.t('confirm_sale'), STRINGS.ta.confirm_sale);
  assert.notEqual(i.t('confirm_sale'), STRINGS.en.confirm_sale);
});

test('language switch loses no drafts', () => {
  const store = createDraftStore(memoryAdapter());
  store.saveDraft('d1', { items: [{ name: 'Toor Dal', qty: 2 }] });
  const i = createI18n('en'); i.setLanguage('ta');
  assert.equal(store.getDraft('d1').items[0].qty, 2);
  assert.equal(i.lang, 'ta');
});

test('drafts survive app kill (new store instance over same persisted file)', () => {
  const fsx = fakeFs();
  const s1 = createDraftStore(fileAdapter('state.json', fsx));
  s1.saveDraft('voice-1', { transcript: 'two packets atta', items: [] });
  s1.enqueue({ idempotencyKey: 'sale-1', type: 'voice-sale', payload: { qty: 2 } });
  // simulate kill + relaunch: brand-new store reads only persisted bytes
  const s2 = createDraftStore(fileAdapter('state.json', fsx));
  assert.equal(s2.getDraft('voice-1').transcript, 'two packets atta');
  assert.equal(s2.pendingQueue().length, 1);
  assert.equal(s2.pendingQueue()[0].idempotencyKey, 'sale-1');
});

test('sync queue: dedupe by idempotency key, drain stops on failure, retains key', async () => {
  const store = createDraftStore(memoryAdapter());
  assert.equal(store.enqueue({ idempotencyKey: 'k1', type: 'sale', payload: {} }), true);
  assert.equal(store.enqueue({ idempotencyKey: 'k1', type: 'sale', payload: {} }), false);
  store.enqueue({ idempotencyKey: 'k2', type: 'sale', payload: {} });
  let calls = 0;
  const res = await store.drainQueue(async () => { calls++; if (calls === 2) throw new Error('offline'); return true; });
  assert.equal(res.sent, 1); assert.equal(res.remaining, 1);
  assert.equal(store.pendingQueue()[0].idempotencyKey, 'k2');
  const res2 = await store.drainQueue(async () => true);
  assert.equal(res2.sent, 1); assert.equal(store.pendingQueue().length, 0);
});
