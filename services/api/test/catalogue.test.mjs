import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import {
  createCatalogueStore, addProduct, addVariant, deactivateVariant, addAlias,
  proposeProvisionalVariant, setShopVariant, getShopVariant, assertBiddableVariant, resolveCatalogue,
} from '../src/catalogue.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'], verification: 'Verified' };
const rejectsWith = (promise, status) => assert.rejects(promise, (e) => e.status === status);

async function seeded() {
  const backing = createCatalogueStore();
  const cat = createMemoryRepositories({ catalogueStore: backing }).catalogue;
  const p1 = await addProduct(cat, { name: 'Herbal Shampoo', brand: 'Clinic Herbal', category: 'Personal Care' });
  const v1 = await addVariant(cat, { productId: p1.id, packSize: 180, packUnit: 'ml' });
  const p2 = await addProduct(cat, { name: 'Herbal Shampoo', brand: 'AromaPure', category: 'Personal Care' });
  const v2 = await addVariant(cat, { productId: p2.id, packSize: 180, packUnit: 'ml' });
  await addAlias(cat, { variantId: v1.id, alias: 'herbal shampoo' });
  await addAlias(cat, { variantId: v2.id, alias: 'herbal shampoo' });
  await addAlias(cat, { variantId: v1.id, alias: 'ampoo' });
  return { cat, backing, p1, v1, p2, v2 };
}

test('T-040 natural-key uniqueness: product (name+brand) and variant (product+pack)', async () => {
  const { cat, p1 } = await seeded();
  await rejectsWith(addProduct(cat, { name: 'herbal shampoo', brand: 'CLINIC HERBAL' }), 409);
  await rejectsWith(addVariant(cat, { productId: p1.id, packSize: 180, packUnit: 'ML' }), 409);
  const ok = await addVariant(cat, { productId: p1.id, packSize: 340, packUnit: 'ml' });
  assert.ok(ok.id);
});

test('T-041 exact alias resolves; shared alias across brands is Ambiguous without hints (C-06)', async () => {
  const { cat, v1 } = await seeded();
  const exact = await resolveCatalogue(cat, { text: 'ampoo' });
  assert.equal(exact.status, 'Resolved');
  assert.equal(exact.variant.variantId, v1.id);
  const shared = await resolveCatalogue(cat, { text: 'herbal shampoo' });
  assert.equal(shared.status, 'Ambiguous');
  assert.equal(shared.variant, null);
  assert.equal(shared.candidates.length, 2);
});

test('T-041 C-06: brand hint filters before alias scoring; conflicting sole match never auto-picks', async () => {
  const { cat, v1, v2 } = await seeded();
  const hinted = await resolveCatalogue(cat, { text: 'herbal shampoo', hints: { brand: 'Clinic Herbal' } });
  assert.equal(hinted.status, 'Resolved');
  assert.equal(hinted.variant.variantId, v1.id);
  const wrongBrand = await resolveCatalogue(cat, { text: 'ampoo', hints: { brand: 'AromaPure' } });
  assert.equal(wrongBrand.status, 'Ambiguous'); // sole match belongs to another brand
  assert.equal(wrongBrand.candidates[0].hintConflict, 'brand');
  const packMismatch = await resolveCatalogue(cat, { text: 'ampoo', hints: { packSize: 500 } });
  assert.equal(packMismatch.status, 'Ambiguous');
  assert.ok(v2); // (seed sanity)
});

test('T-041 unresolved gibberish; deactivated variants excluded; shop-stocks boost breaks ties', async () => {
  const { cat, v1 } = await seeded();
  assert.equal((await resolveCatalogue(cat, { text: 'zzqq nonsense' })).status, 'Unresolved');
  // both herbal shampoos score 95 on the shared alias; stocking one breaks the tie
  await setShopVariant(cat, { shopId: 'shop-1', variantId: v1.id, pricePaise: 19900, threshold: 5 });
  const boosted = await resolveCatalogue(cat, { text: 'herbal shampoo', hints: { shopId: 'shop-1' } });
  assert.equal(boosted.status, 'Resolved');
  assert.equal(boosted.variant.variantId, v1.id);
  await deactivateVariant(cat, v1.id);
  // 'ampoo' now only partial-matches the surviving variant's alias.
  const after = await resolveCatalogue(cat, { text: 'herbal shampoo', hints: { brand: 'Clinic Herbal' } });
  assert.equal(after.status, 'Ambiguous'); // exact match deactivated; hint-conflicting partial is listed, never picked
  const surviving = await resolveCatalogue(cat, { text: 'ampoo' });
  assert.equal(surviving.status, 'Resolved');
  assert.notEqual(surviving.variant.variantId, v1.id);
});

test('T-043 provisional variants are shop-local, non-biddable, and excluded for other shops', async () => {
  const { cat } = await seeded();
  const prov = await proposeProvisionalVariant(cat, { shopId: 'shop-1', name: 'Millet Mix', packSize: 500, packUnit: 'g', brand: 'Local' });
  assert.equal(prov.provisional, true);
  await rejectsWith(assertBiddableVariant(cat, prov.id), 400);
  const own = await resolveCatalogue(cat, { text: 'millet mix', hints: { shopId: 'shop-1' } });
  assert.equal(own.status, 'Resolved');
  assert.equal(own.variant.provisional, true);
  const other = await resolveCatalogue(cat, { text: 'millet mix', hints: { shopId: 'shop-2' } });
  assert.equal(other.status, 'Unresolved');
  const binding = await getShopVariant(cat, 'shop-1', prov.id);
  assert.equal(binding.provisional, true);
});

test('T-043 shop-variant price/threshold binding upserts per shop', async () => {
  const { cat, v1 } = await seeded();
  await setShopVariant(cat, { shopId: 'shop-1', variantId: v1.id, pricePaise: 19900, threshold: 5 });
  const updated = await setShopVariant(cat, { shopId: 'shop-1', variantId: v1.id, threshold: 8 });
  assert.equal(updated.pricePaise, 19900); // preserved
  assert.equal(updated.threshold, 8);
  await rejectsWith(setShopVariant(cat, { shopId: 'shop-1', variantId: v1.id, pricePaise: -1 }), 400);
});

test('HTTP: catalogue CRUD + resolve + proposal, and provisional publish block on requests', async () => {
  const { handle, stores } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const prod = await post('/catalogue/products', RET, 'c-1', { name: 'Basmati Rice', brand: 'IndiaGate', category: 'Grocery' });
  assert.equal(prod.status, 201);
  const variant = await post('/catalogue/variants', RET, 'c-2', { productId: prod.body.id, packSize: 5, packUnit: 'kg' });
  assert.equal(variant.status, 201);
  assert.equal((await post('/catalogue/variants', RET, 'c-3', { productId: prod.body.id, packSize: 5, packUnit: 'kg' })).status, 409);
  await post('/catalogue/aliases', RET, 'c-4', { variantId: variant.body.id, alias: 'basmati' });
  const resolved = await handle({ method: 'POST', path: '/catalogue/resolve', principal: RET, body: { text: 'basmati', hints: { brand: 'IndiaGate', packSize: 5 } } });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.status, 'Resolved');
  assert.equal(resolved.body.variant.variantId, variant.body.id);
  // provisional proposal, then a request built on it is blocked at publish
  const proposal = await post('/catalogue/proposals', RET, 'c-5', { name: 'Cold Pressed Oil', packSize: 1, packUnit: 'litre' });
  assert.equal(proposal.status, 201);
  stores.supplier.catalogue.set(proposal.body.id, { variantId: proposal.body.id, provisional: true });
  const blocked = await post('/requests', RET, 'c-6', {
    items: [{ variantId: proposal.body.id, qty: 10 }], deliveryPoint: { lat: 9.92, lng: 78.12 },
    closesAt: '2099-01-01T00:00:00.000Z',
  });
  assert.equal(blocked.status, 400);
  assert.match(blocked.body.error.message, /provisional/);
});

test('HTTP: GET /shops/{shopId}/variants returns shop-bound variants with qty; cross-shop forbidden (Batch 3 live-read)', async () => {
  const { handle } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const prod = await post('/catalogue/products', RET, 'sv-1', { name: 'Basmati Rice', brand: 'IndiaGate', category: 'Grocery' });
  const variant = await post('/catalogue/variants', RET, 'sv-2', { productId: prod.body.id, packSize: 5, packUnit: 'kg' });
  await post('/shop-variants', RET, 'sv-3', { shopId: 'shop-1', variantId: variant.body.id, pricePaise: 55000, threshold: 4 });
  const mv = await post('/inventory/movements', RET, 'sv-4', { shopId: 'shop-1', variantId: variant.body.id, delta: 40, type: 'Opening' });
  assert.equal(mv.status, 201);
  const res = await handle({ method: 'GET', path: '/shops/shop-1/variants', principal: RET, headers: {} });
  assert.equal(res.status, 200);
  assert.equal(res.body.variants.length, 1);
  const row = res.body.variants[0];
  assert.equal(row.variantId, variant.body.id);
  assert.match(row.name, /Basmati Rice 5 kg/);
  assert.equal(row.pricePaise, 55000);
  assert.equal(row.threshold, 4);
  assert.equal(row.qty, 40);
  assert.equal(row.provisional, false);
  const other = await handle({ method: 'GET', path: '/shops/shop-1/variants', principal: { ...RET, shopIds: ['shop-2'] }, headers: {} });
  assert.equal(other.status, 403);
});

test('HTTP: GET /shops/{shopId}/variants includes catalogue variants with no shop binding yet (live hydration source)', async () => {
  const { handle } = createApp();
  const post = (path, principal, key, body) => handle({ method: 'POST', path, principal, headers: { 'idempotency-key': key }, body });
  const prod = await post('/catalogue/products', RET, 'u-1', { name: 'Toor Dal', brand: 'Tata Sampann', category: 'Grocery' });
  const variant = await post('/catalogue/variants', RET, 'u-2', { productId: prod.body.id, packSize: 1, packUnit: 'kg' });
  assert.equal(variant.status, 201);
  // No /shop-variants binding: the variant must still be listed (defaults)
  // so the app replaces seed slugs with server ids before any mutation.
  const res = await handle({ method: 'GET', path: '/shops/shop-1/variants', principal: RET, headers: {} });
  assert.equal(res.status, 200);
  const row = (res.body.variants || []).find((v) => v.variantId === variant.body.id);
  assert.ok(row, 'unbound catalogue variant listed');
  assert.match(row.name, /Toor Dal 1 kg/);
  assert.equal(row.pricePaise, null);
  assert.equal(row.threshold, 0);
  assert.equal(row.qty, 0);
  assert.equal(row.provisional, false);
});
