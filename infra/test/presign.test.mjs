// T-AWS-05 unit tests: presign authorization + completion validation logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authorizePresignPut, authorizePresignGet, validateUploadedObject, PRESIGN_TTL_SECONDS } from '../lib/presign/presign.mjs';

const owner = { userId: 'u1', role: 'Retailer', shopIds: ['shop-1'] };
const uuid = 'abc12345-uuid-seg1';
const put = (over = {}) => authorizePresignPut({
  principal: owner, kind: 'shopPhoto', shopId: 'shop-1', contentType: 'image/jpeg', contentLength: 2048, fileName: 'front.jpg', uuid, ...over,
});

test('valid presign: canonical shop-scoped keys per kind, TTL <= 900s', () => {
  assert.equal(put().key, `shops/shop-1/shop-photo/${uuid}.jpg`);
  assert.equal(put().expiresIn, PRESIGN_TTL_SECONDS);
  assert.ok(PRESIGN_TTL_SECONDS <= 900);
  assert.equal(put({ kind: 'verificationDoc', contentType: 'application/pdf', fileName: 'licence.PDF' }).key, `shops/shop-1/verification/${uuid}.pdf`);
  assert.equal(put({ kind: 'register', subId: 'batch-9', fileName: 'register.png', contentType: 'image/png' }).key, `registers/shop-1/batch-9/${uuid}.png`);
  assert.equal(put({ kind: 'audio', subId: 'draft-7', contentType: 'audio/mp4', fileName: 'sale.m4a' }).key, `audio/shop-1/draft-7/${uuid}.m4a`);
  // Traversal in the client filename never reaches the key.
  assert.equal(put({ fileName: '../../evil.jpg' }).key, `shops/shop-1/shop-photo/${uuid}.jpg`);
});

test('cross-shop presign denied (403), unauthenticated 401, suspended 403', () => {
  assert.throws(() => put({ shopId: 'shop-2' }), (e) => e.status === 403 && e.code === 'FORBIDDEN');
  assert.throws(() => put({ principal: null }), (e) => e.status === 401);
  assert.throws(() => put({ principal: { ...owner, status: 'Suspended' } }), (e) => e.status === 403 && e.code === 'SUSPENDED');
  assert.throws(() => put({ principal: { userId: 'u9', shopIds: [] } }), (e) => e.status === 403);
});

test('kind/content-type/size/subId validation', () => {
  assert.throws(() => put({ kind: 'bogus' }), (e) => e.status === 400);
  assert.throws(() => put({ contentType: 'text/html' }), (e) => e.status === 400);
  assert.throws(() => put({ contentLength: 11 * 1024 * 1024 }), (e) => e.status === 400);
  assert.throws(() => put({ contentLength: 0 }), (e) => e.status === 400);
  assert.throws(() => put({ fileName: 'evil.exe' }), (e) => e.status === 400);
  assert.throws(() => put({ kind: 'register', fileName: 'r.jpg' }), (e) => e.status === 400); // missing subId
  assert.throws(() => put({ uuid: '../bad' }), (e) => e.status === 400);
});

test('GET presign: owner key passes, other shop / wrong kind denied', () => {
  const key = 'shops/shop-1/shop-photo/abc.jpg';
  assert.equal(authorizePresignGet({ principal: owner, kind: 'shopPhoto', shopId: 'shop-1', key }).key, key);
  assert.throws(() => authorizePresignGet({ principal: owner, kind: 'shopPhoto', shopId: 'shop-1', key: 'shops/shop-2/shop-photo/abc.jpg' }), (e) => e.status === 403);
  assert.throws(() => authorizePresignGet({ principal: owner, kind: 'audio', shopId: 'shop-1', key }), (e) => e.status === 403);
});

test('completion validator: accepts canonical uploads, flags everything else', () => {
  const ok = validateUploadedObject({ key: 'shops/shop-1/shop-photo/abc.jpg', contentType: 'image/jpeg', contentLength: 1000 });
  assert.equal(ok.decision, 'ACCEPT'); assert.equal(ok.shopId, 'shop-1'); assert.equal(ok.kind, 'shopPhoto');
  assert.equal(validateUploadedObject({ key: 'audio/shop-1/draft-7/x.m4a', contentType: 'audio/mp4', contentLength: 5000 }).decision, 'ACCEPT');
  assert.equal(validateUploadedObject({ key: 'catalogue/proposals/shop-1/x.png', contentType: 'image/png', contentLength: 5000 }).decision, 'ACCEPT');
  const badType = validateUploadedObject({ key: 'shops/shop-1/shop-photo/abc.jpg', contentType: 'text/html', contentLength: 1000 });
  assert.equal(badType.decision, 'FLAG'); assert.ok(badType.reasons.includes('content_type_mismatch'));
  const badPrefix = validateUploadedObject({ key: 'public/x.jpg', contentType: 'image/jpeg', contentLength: 10 });
  assert.deepEqual(badPrefix.reasons, ['unknown_prefix']);
  const oversize = validateUploadedObject({ key: 'registers/shop-1/batch-9/x.pdf', contentType: 'application/pdf', contentLength: 99 * 1024 * 1024 });
  assert.equal(oversize.decision, 'FLAG'); assert.ok(oversize.reasons.includes('size_out_of_bounds'));
});
