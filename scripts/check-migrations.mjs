// T-011 checker: asserts migration content without a live DB (CI also applies it to Postgres).
import { readFileSync } from 'node:fs';
const up = readFileSync(new URL('../db/migrations/0001_init.up.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../db/migrations/0003_aurora_persistence.up.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../db/migrations/0004_push_tokens.up.sql', import.meta.url), 'utf8');
const down = readFileSync(new URL('../db/migrations/0001_init.down.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../db/migrations/0003_aurora_persistence.down.sql', import.meta.url), 'utf8')
  + readFileSync(new URL('../db/migrations/0004_push_tokens.down.sql', import.meta.url), 'utf8');
const requiredTables = [
  'users','retailer_profiles','supplier_profiles','shops','business_verifications','business_verification_history',
  'shop_memberships','supplier_availability','products','product_variants','product_aliases','product_images',
  'shop_variants','shelf_locations','inventory_projection','inventory_movements','reconciliation_sessions',
  'voice_sale_drafts','voice_sale_draft_items','ocr_review_batches','ocr_review_lines','procurement_requests',
  'procurement_request_items','bidding_rounds','supplier_bids','supplier_bid_items','orders','order_items',
  'order_status_history','order_location_grants','deliveries','delivery_items','delivery_receipts',
  'delivery_receipt_items','delivery_discrepancies','discrepancy_items','discrepancy_events',
  'order_quantity_adjustments','payable_adjustments','payment_transactions','payment_events','reviews',
  'review_versions','review_reports','supplier_reputation_snapshots','notifications','outbox_events',
  'audit_events','idempotency_keys','admin_config','device_push_tokens',
];
let fail = 0;
for (const t of requiredTables) {
  if (!new RegExp(`CREATE TABLE ${t} \\(`, 'i').test(up)) { console.error(`MISSING up table: ${t}`); fail++; }
  if (!down.includes(t)) { console.error(`MISSING down drop: ${t}`); fail++; }
}
for (const needle of ['uq_one_selected_bid_per_round','uq_variant_natural','idx_movements_shop_variant_at',
  'bidding.default_bid_window_hours','order.supplier_cancel_reasons','REVOKE UPDATE, DELETE ON inventory_movements',
  'UNIQUE (shop_id, idempotency_key)','UNIQUE (recipient_user_id, event_key)']) {
  if (!up.includes(needle)) { console.error(`MISSING up fragment: ${needle}`); fail++; }
}
if (fail) { console.error(`check-migrations: ${fail} failure(s)`); process.exit(1); }
// 0002: GSTIN test registry for automatic verification (T-AWS-03 revision).
const up2 = readFileSync(new URL('../db/migrations/0002_gstin_registry.up.sql', import.meta.url), 'utf8');
const down2 = readFileSync(new URL('../db/migrations/0002_gstin_registry.down.sql', import.meta.url), 'utf8');
for (const needle of ['CREATE TABLE gstin_registry', '33ABCDE1234F1Z5', '33AAKCS9999F1Z5', '33PQRSK4567M1Z8', 'verification_method', 'flag_reasons']) {
  if (!up2.includes(needle)) { console.error(`MISSING 0002 up fragment: ${needle}`); fail++; }
}
if (!down2.includes('DROP TABLE IF EXISTS gstin_registry')) { console.error('MISSING 0002 down drop: gstin_registry'); fail++; }
if (fail) { console.error(`check-migrations: ${fail} failure(s)`); process.exit(1); }
console.log(`check-migrations: OK — ${requiredTables.length} tables up/down, indexes, seeds, grants present.`);
