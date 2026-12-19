import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/index.mjs';
import { parseQuantityText, parseDraftText, normalizeRegisterLine, runGoldenCases } from '../src/voice.mjs';
import { createCatalogueStore, addProduct, addVariant, addAlias } from '../src/catalogue.mjs';
import { createMemoryRepositories } from '../src/repositories.mjs';

test('parser: digits, decimals, EN words, units, multi-segment', () => {
  assert.deepEqual(parseQuantityText('2 kg atta'), [{ qty: 2, unit: 'kg', text: 'atta' }]);
  assert.deepEqual(parseQuantityText('two packets oil, 500 g sugar'), [
    { qty: 2, unit: 'packet', text: 'oil' },
    { qty: 500, unit: 'g', text: 'sugar' },
  ]);
  assert.deepEqual(parseQuantityText('1.5 litre milk and 3 pieces soap'), [
    { qty: 1.5, unit: 'litre', text: 'milk' },
    { qty: 3, unit: 'piece', text: 'soap' },
  ]);
});

test('parser: Tamil number words and dozen expansion; garbage yields nothing', () => {
  assert.deepEqual(parseQuantityText('onnu litre milk'), [{ qty: 1, unit: 'litre', text: 'milk' }]);
  assert.deepEqual(parseQuantityText('rendu kilo rice'), [{ qty: 2, unit: 'kg', text: 'rice' }]);
  assert.deepEqual(parseQuantityText('half dozen eggs'), [{ qty: 6, unit: 'piece', text: 'eggs' }]);
  assert.deepEqual(parseQuantityText('no numbers here'), []);
  assert.deepEqual(parseQuantityText(''), []);
});

test('draft builder resolves via catalogue and keeps unresolved lines explicit', async () => {
  const backing = createCatalogueStore();
  const cat = createMemoryRepositories({ catalogueStore: backing }).catalogue;
  const p = await addProduct(cat, { name: 'Herbal Shampoo', brand: 'Clinic Herbal', category: 'Personal Care' });
  const v = await addVariant(cat, { productId: p.id, packSize: 180, packUnit: 'ml' });
  await addAlias(cat, { variantId: v.id, alias: 'ampoo' });
  const lines = await parseDraftText('2 ampoo and 3 boxes of mystery', cat, { shopId: 'shop-1' });
  assert.equal(lines.length, 2);
  assert.equal(lines[0].resolution, 'Resolved');
  assert.equal(lines[0].variantId, v.id);
  assert.equal(lines[0].qty, 2);
  assert.equal(lines[1].resolution, 'Unresolved');
  assert.equal(lines[1].variantId, null);
});

test('OCR line normalisation: qty + rate to paise', () => {
  assert.deepEqual(normalizeRegisterLine({ name: 'Atta 1kg', qtyText: '2', rateText: '₹55.50' }), { name: 'Atta 1kg', qty: 2, ratePaise: 5550 });
  assert.deepEqual(normalizeRegisterLine({ name: 'Oil', qtyText: '1 litre', rateText: 'Rs 1,240' }), { name: 'Oil', qty: 1, ratePaise: 124000 });
  assert.equal(normalizeRegisterLine({ name: 'X', qtyText: '', rateText: '' }).ratePaise, null);
});

test('golden harness scores fixtures and reports failures with actuals', async () => {
  const cases = [
    { name: 'digits', input: '2 kg atta', expected: [{ qty: 2, unit: 'kg', text: 'atta' }] },
    { name: 'words', input: 'three pieces soap', expected: [{ qty: 3, unit: 'piece', text: 'soap' }] },
    { name: 'wrong-on-purpose', input: '2 kg atta', expected: [{ qty: 99, unit: 'kg', text: 'atta' }] },
  ];
  const report = await runGoldenCases(cases, (t) => parseQuantityText(t));
  assert.equal(report.total, 3);
  assert.equal(report.passed, 2);
  assert.equal(report.failed, 1);
  assert.equal(report.failures[0].name, 'wrong-on-purpose');
  assert.equal(report.failures[0].actual[0].qty, 2);
});

test('HTTP: /voice/draft is owner/staff scoped and resolves lines', async () => {
  const { handle, stores } = createApp();
  const p = stores.catalogue.products.set('prod-x', { id: 'prod-x', name: 'Herbal Shampoo', brand: 'Clinic Herbal', category: 'Personal Care', status: 'Active' });
  stores.catalogue.variants.set('var-x', { id: 'var-x', productId: 'prod-x', packSize: 180, packUnit: 'ml', status: 'Active', provisional: false, ownerShopId: null });
  stores.catalogue.aliases.set('alias-x', { id: 'alias-x', variantId: 'var-x', alias: 'ampoo', aliasNorm: 'ampoo', language: 'en', status: 'Approved' });
  assert.ok(p);
  const RET = { userId: 'ret-1', role: 'Retailer', shopIds: ['shop-1'] };
  const res = await handle({ method: 'POST', path: '/voice/draft', principal: RET, body: { shopId: 'shop-1', text: '2 ampoo' } });
  assert.equal(res.status, 200);
  assert.equal(res.body.lines[0].resolution, 'Resolved');
  assert.equal(res.body.lines[0].variantId, 'var-x');
  const outsider = { userId: 'x', role: 'Retailer', shopIds: ['shop-9'] };
  assert.equal((await handle({ method: 'POST', path: '/voice/draft', principal: outsider, body: { shopId: 'shop-1', text: '2 ampoo' } })).status, 403);
});
