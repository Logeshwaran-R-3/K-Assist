import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

test('UI: Flipkart palette tokens present verbatim in both apps, no slop tells', () => {
  const palette = ['--flipkart-blue: #1F74BA', '--flipkart-ui-blue: #047BD5', '--flipkart-yellow: #F8D706', '--flipkart-orange: #F09120', '--flipkart-white: #FFFFFF'];
  for (const css of ['apps/mobile/public/styles.css', 'apps/admin/public/styles.css']) {
    const body = read(css);
    for (const token of palette) assert.ok(body.includes(token), `${css} missing ${token}`);
    assert.ok(!body.includes('linear-gradient'), `${css} must not use hero gradients`);
    assert.ok(!body.includes('backdrop-filter'), `${css} must not use glassmorphism`);
    assert.ok(!body.includes('hover:scale'), `${css} must not lift cards on hover`);
    assert.ok(!body.includes('border-radius: 1rem') && !body.includes('rounded-2xl'), `${css} uniform large radius`);
  }
});

test('UI: retailer app wires every view and honest-copy guards', () => {
  const html = read('apps/mobile/public/index.html');
  for (const id of ['view-onboarding', 'view-home', 'view-inventory', 'view-sell', 'view-procure', 'view-requests', 'view-orders', 'view-staff', 'view-profile'])
    assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  for (const f of ['config.js', 'data.js', 'api.js', 'app.js', 'styles.css']) assert.ok(html.includes(f), `missing ${f}`);
  const app = read('apps/mobile/public/app.js');
  for (const fr of ['FR-ONB-001', 'FR-ONB-003', 'FR-ONB-005', 'FR-CAT-007', 'FR-VOI-001', 'FR-VOI-007', 'FR-INV-002', 'FR-INV-008', 'FR-LOW-004', 'FR-BID-008', 'FR-ORD-007', 'FR-DEL-003', 'FR-PAY-004', 'FR-LOC-003', 'FR-SHR-001', 'FR-XCU-003'])
    assert.ok(app.includes(fr) || read('apps/mobile/public/data.js').includes(fr), `missing ${fr} trace`);
  assert.ok(app.includes('Idempotency-Key'), 'mutations must carry Idempotency-Key');
  assert.ok(app.includes('no_diarization') || app.includes('speaker separation is never promised') || app.includes('FR-VOI-007'), 'FR-VOI-007 copy guard');
});

test('UI: en/ta string packs have identical keys (T-013 rule)', () => {
  const sandbox = { window: {} };
  vm.createContext(sandbox);
  vm.runInContext(read('apps/mobile/public/data.js'), sandbox);
  const strings = sandbox.window.KASSIST_STRINGS;
  assert.ok(strings && strings.en && strings.ta);
  assert.deepEqual(Object.keys(strings.ta).sort(), Object.keys(strings.en).sort());
  assert.notEqual(strings.ta.confirm_sale, strings.en.confirm_sale);
  assert.ok(strings.en.margin_note.includes('not guaranteed profit'));
});

test('UI: ops console has no login gate, reuses tested queues.mjs, covers all queues', () => {
  const html = read('apps/admin/public/index.html');
  assert.ok(!html.includes('gate-form') && !html.includes('try-retailer') && !html.includes('Sign in as administrator'), 'Admin login gate must be removed');
  assert.ok(html.includes('id="console-view"') && !html.includes('id="console-view" hidden'), 'console must open without sign-in');
  const app = read('apps/admin/public/app.js');
  assert.ok(app.includes('/src/queues.mjs'), 'must import tested queue logic');
  assert.ok(!app.includes('authorizeAdmin') && !app.includes('trySignIn'), 'no authorizeAdmin/sign-in logic may remain');
  for (const q of ['verifications', 'catalogue-proposals', 'review-reports', 'discrepancy-escalations'])
    assert.ok(app.includes(q), `missing queue ${q}`);
});

test('UI: onboarding is OTP -> shop details -> automatic verification (no admin queue)', () => {
  const app = read('apps/mobile/public/app.js');
  const data = read('apps/mobile/public/data.js');
  for (const needle of ['evaluateShopVerification', 'KASSIST_TEST_GSTINS', 'photo_name_location_complete', 'gstin_found_in_test_registry', 'Start using K-Assist', 'Flagged for further checks'])
    assert.ok(app.includes(needle) || data.includes(needle), `missing ${needle}`);
  for (const banned of ['administrator queue', 'administrator verification queue', 'enter-demo', 'altEvidence'])
    assert.ok(!app.includes(banned), `stale admin-queue flow remains: ${banned}`);
  assert.ok(data.includes('33ABCDE1234F1Z5'), 'test GSTIN registry seed missing');
});

test('UI: top-right cluster, popups, tap-to-record, no More tab, typable qty', () => {
  const html = read('apps/mobile/public/index.html');
  for (const id of ['notif-btn', 'profile-btn', 'popup-root', 'lang-btn']) assert.ok(html.includes(`id="${id}"`), `missing ${id}`);
  const app = read('apps/mobile/public/app.js');
  const data = read('apps/mobile/public/data.js');
  for (const needle of ['Tap to record', 'Tap to stop', 'openPopup', 'profile-btn', 'notif-badge', 'notif-open', 'supplier-open', 'request-close', 'Delivery Address', 'consent-toggle', 'Supplier profile', 'My profile', 'supplier-profile-edit', 'renderSupplierProfile', 'renderStaffProfile'])
    assert.ok(app.includes(needle) || data.includes(needle), `missing ${needle}`);
  assert.ok(!app.includes("['more', t('nav_more')"), 'More tab must be removed from nav');
  assert.ok(!app.includes('This photo is'), 'OCR photo-kind dropdown must be removed');
  assert.ok(!app.includes('aria-label="Decrease"'), 'qty steppers must be replaced by typable inputs');
  assert.ok(!app.includes('Profile & verification'), 'separate verification section must be gone');
  assert.ok(read('apps/mobile/public/data.js').includes("report_issue: 'Report Issue'"), 'report label must read Report Issue');
});

test('UI: Sell is confirm-only; Recent sales Undo/Redo; mic vibrates; numeric Rack/Shelf; staff/supplier cleanups', () => {
  const app = read('apps/mobile/public/app.js');
  const data = read('apps/mobile/public/data.js');
  // Sell: no draft step — searchable product + Qty + Confirm records at once.
  for (const needle of ['data-form="sale-manual"', 'Name of the product', 'Search product name', "kind === 'sale-manual'", "'ManualSale'"])
    assert.ok(app.includes(needle) || data.includes(needle), `missing ${needle}`);
  for (const banned of ['Make draft', 'Discard draft', 'voiceDraftHTML', 'voice-typed', 'voice-confirm'])
    assert.ok(!app.includes(banned), `stale Sell draft flow remains: ${banned}`);
  // Recent sales Undo/Redo chain.
  for (const needle of ['movement-redo', 'movementUndo', 'movementUndone', 'chainHead', "case 'inventory.redo'", "'Redone. Stock restored.'"])
    assert.ok(app.includes(needle) || data.includes(needle), `missing ${needle}`);
  assert.ok(app.includes('Redo</button>') || app.includes('">Redo</button>') || app.includes("t('redo')"), 'Redo button missing from Recent sales rows');
  // Mic vibrates once when recording starts.
  assert.ok(app.includes('navigator.vibrate(60)'), 'tap-to-record must vibrate once on start');
  // New item: Price + Alert At numeric; Rack/Shelf numeric with automatic prefix.
  for (const needle of ['id="pp-price"', 'id="pp-threshold"', 'Alert At', 'formatRackShelf', 'parseRackShelf', 'Rack ${digitsOnly(rack)}', 'Shelf ${digitsOnly(shelf)}', 'id="pp-rack" name="rack" type="number"', 'id="pp-shelf" name="shelf" type="number"'])
    assert.ok(app.includes(needle) || data.includes(needle), `missing ${needle}`);
  assert.ok(!app.includes('placeholder="e.g. Rack 3"'), 'Rack must be numeric-only now, not free text with typed prefix');
  // Staff profile: no Location permission toggle (Retailer/Supplier keep it).
  assert.ok(app.includes("S.role === 'Staff' ? '' : `<div class=\"row between\""), 'staff Location permission must be hidden');
  // Supplier profile: no Availability row.
  assert.ok(!app.includes('<dt>Availability</dt>'), 'supplier Availability row must be removed from profile');
  // Supplier Requests: no delivery-address input; address comes from the retailer per order.
  assert.ok(!app.includes('id="sb-addr-'), 'supplier bid form must not ask for a delivery address');
  assert.ok(app.includes('o.deliveryAddress'), 'orders must carry the retailer delivery address');
  assert.ok(app.includes('isSupplier ? `<strong>${esc(o.deliveryAddress'), 'supplier must see the delivery address on every order');
  // Supplier home To do: retailer stock/bid actions gated out for Supplier.
  assert.ok(app.includes("if (S.role !== 'Supplier') {\n      S.variants.filter((v) => flagOf(v) === 'out')"), 'supplier To do must exclude stock actions');
  assert.ok(app.includes("p.recordedBy !== myParty()"), 'supplier payment-acknowledgement actions must remain');
});

test('UI: AWS connection contract documented, infra untouched by UI', () => {
  const doc = read('UI_TRACEABILITY.md');
  for (const needle of ['KASSIST_API_BASE_URL', 'T-AWS-06', 'T-AWS-03', 'Cognito', 'BusinessUserPoolId', 'FR-ONB-001', 'FR-PAY-004', 'FR-ADM-005'])
    assert.ok(doc.includes(needle), `traceability missing ${needle}`);
  assert.ok(existsSync(new URL('apps/mobile/src/serve.mjs', root)));
  assert.ok(existsSync(new URL('apps/admin/public/config.js', root)));
});
