import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createGspGstinPort, createTestGstinPort, evaluateGstinWithPort, evaluatePhotoChecks,
} from '../src/verification.mjs';

const GSTIN = '33ABCDE1234F1Z5';
const INPUT = { gstin: GSTIN, shopName: 'Meenakshi Stores', address: 'Madurai', category: 'Grocery' };

test('T-024 GSP port maps provider JSON; name+Active verifies with source recorded', async () => {
  const seen = [];
  const port = createGspGstinPort({
    baseUrl: 'https://gsp.example.test/',
    apiKey: 'test-key',
    fetchImpl: async (url, init) => {
      seen.push({ url, init });
      return {
        ok: true,
        json: async () => ({ gstin: GSTIN, legal_name: 'Meenakshi Stores Pvt Ltd', trade_name: 'Meenakshi Stores', status: 'Active', registration_date: '2017-07-01' }),
      };
    },
  });
  const result = await evaluateGstinWithPort(INPUT, port);
  assert.equal(result.status, 'Verified');
  assert.deepEqual(result.reasons, ['gstin_verified', 'source_GSP']);
  assert.equal(result.record.source, 'GSP');
  assert.equal(result.record.registrationDate, '2017-07-01');
  assert.match(seen[0].url, /\/gstin\/33ABCDE1234F1Z5$/);
  assert.equal(seen[0].init.headers.authorization, 'Bearer test-key');
});

test('T-024 mismatch/cancelled/not-found/outage all flag — outage never verifies', async () => {
  const record = (over) => ({ source: 'GSP', status: 'Active', legalName: 'Other Co', tradeName: 'Other Stores', ...over });
  const mismatch = await evaluateGstinWithPort(INPUT, { source: 'GSP', lookup: async () => record({}) });
  assert.equal(mismatch.status, 'Requires Review');
  assert.deepEqual(mismatch.reasons, ['gstin_name_mismatch']);
  const cancelled = await evaluateGstinWithPort(INPUT, { source: 'GSP', lookup: async () => record({ status: 'Cancelled', tradeName: 'Meenakshi Stores' }) });
  assert.deepEqual(cancelled.reasons, ['gstin_not_active']);
  const notFound = await evaluateGstinWithPort(INPUT, { source: 'GSP', lookup: async () => null });
  assert.deepEqual(notFound.reasons, ['gstin_not_found']);
  const outage = await evaluateGstinWithPort(INPUT, { source: 'GSP', lookup: async () => { throw new Error('provider 500'); } });
  assert.equal(outage.status, 'Requires Review');
  assert.deepEqual(outage.reasons, ['gstin_provider_unavailable']);
  const badFormat = await evaluateGstinWithPort({ ...INPUT, gstin: 'NOPE' }, { source: 'GSP', lookup: async () => record({}) });
  assert.deepEqual(badFormat.reasons, ['gstin_format_invalid']);
});

test('T-024 test-registry fake adapter mirrors the seed behaviour', async () => {
  const port = createTestGstinPort();
  const ok = await evaluateGstinWithPort(INPUT, port);
  assert.equal(ok.status, 'Verified');
  assert.equal(ok.record.source, 'TEST_REGISTRY');
  const missing = await evaluateGstinWithPort({ ...INPUT, gstin: '33ZZZZZ9999Z1Z5' }, port);
  assert.deepEqual(missing.reasons, ['gstin_not_found']);
});

const PHOTO_INPUT = { shopName: 'Anbu Provision Store', address: '12, Main Road, Madurai', lat: 9.9252, lng: 78.1198, photoRef: 'photo-1', category: 'Grocery' };
const goodPorts = {
  ocrBoardName: async () => 'Anbu Provision Store',
  geocode: async () => ({ lat: 9.926, lng: 78.1205 }),
  photoHash: async () => 'hash-1',
};

test('T-025 all machine checks pass -> Verified with check evidence', async () => {
  const result = await evaluatePhotoChecks(PHOTO_INPUT, goodPorts);
  assert.equal(result.status, 'Verified');
  assert.deepEqual(result.reasons, ['photo_checks_passed']);
  assert.equal(result.checks.boardName.match, true);
  assert.ok(result.checks.locationDistanceKm < 2);
});

test('T-025 board mismatch / location mismatch / duplicate / outage each flag without verifying', async () => {
  const board = await evaluatePhotoChecks(PHOTO_INPUT, { ...goodPorts, ocrBoardName: async () => 'Different Store' });
  assert.deepEqual(board.reasons, ['board_name_mismatch']);
  const far = await evaluatePhotoChecks(PHOTO_INPUT, { ...goodPorts, geocode: async () => ({ lat: 13.0827, lng: 80.2707 }) });
  assert.deepEqual(far.reasons, ['location_mismatch']);
  assert.ok(far.checks.locationDistanceKm > 2);
  const dupe = await evaluatePhotoChecks(PHOTO_INPUT, goodPorts, { existingPhotoHashes: ['hash-1'] });
  assert.deepEqual(dupe.reasons, ['duplicate_photo']);
  const outage = await evaluatePhotoChecks(PHOTO_INPUT, { ...goodPorts, ocrBoardName: async () => { throw new Error('ocr down'); } });
  assert.equal(outage.status, 'Requires Review');
  assert.deepEqual(outage.reasons, ['board_name_check_unavailable']);
  const missing = await evaluatePhotoChecks({ shopName: 'X' }, goodPorts);
  assert.deepEqual(missing.reasons, ['missing_shop_photo', 'missing_location']);
});

test('HTTP: verification route uses injected GSTIN and photo ports', async () => {
  const gstinPort = { source: 'GSP', lookup: async () => ({ legalName: 'Meenakshi Stores', tradeName: 'Meenakshi Stores', status: 'Active', source: 'GSP' }) };
  const app1 = createApp(undefined, undefined, { gstinPort });
  const r1 = await app1.handle({
    method: 'POST', path: '/shops/verification',
    principal: { userId: 'u1', role: 'Retailer', shopIds: ['shop-1'] },
    headers: { 'idempotency-key': 'vp-1' },
    body: { shopName: 'Meenakshi Stores', address: 'Madurai', gstin: GSTIN, shopId: 'shop-1' },
  });
  assert.equal(r1.status, 201);
  assert.equal(r1.body.status, 'Verified');
  assert.ok(r1.body.reasons.includes('source_GSP'));

  const downPort = { source: 'GSP', lookup: async () => { throw new Error('down'); } };
  const app2 = createApp(undefined, undefined, { gstinPort: downPort });
  const r2 = await app2.handle({
    method: 'POST', path: '/shops/verification',
    principal: { userId: 'u1', role: 'Retailer', shopIds: ['shop-1'] },
    headers: { 'idempotency-key': 'vp-2' },
    body: { shopName: 'Meenakshi Stores', address: 'Madurai', gstin: GSTIN, shopId: 'shop-1' },
  });
  assert.equal(r2.body.status, 'Requires Review');
  assert.deepEqual(r2.body.reasons, ['gstin_provider_unavailable']);

  const app3 = createApp(undefined, undefined, { photoPorts: goodPorts });
  const r3 = await app3.handle({
    method: 'POST', path: '/shops/verification',
    principal: { userId: 'u2', role: 'Retailer', shopIds: ['shop-2'] },
    headers: { 'idempotency-key': 'vp-3' },
    body: { ...PHOTO_INPUT, shopId: 'shop-2' },
  });
  assert.equal(r3.body.status, 'Verified');
  assert.deepEqual(r3.body.reasons, ['photo_checks_passed']);
});
