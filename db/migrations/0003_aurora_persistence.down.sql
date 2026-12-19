-- K-Assist 0003_aurora_persistence (down) — exact reverse of the up file.
ALTER TABLE order_location_grants DROP COLUMN IF EXISTS grant_status;
ALTER TABLE order_location_grants DROP COLUMN IF EXISTS precision;
ALTER TABLE order_location_grants DROP COLUMN IF EXISTS location_lng;
ALTER TABLE order_location_grants DROP COLUMN IF EXISTS location_lat;

ALTER TABLE delivery_receipt_items DROP COLUMN IF EXISTS note;
ALTER TABLE delivery_receipt_items DROP COLUMN IF EXISTS extra_qty;
ALTER TABLE delivery_receipt_items DROP COLUMN IF EXISTS damaged_qty;

DROP TABLE IF EXISTS low_stock_state;
DROP TABLE IF EXISTS supplier_service_areas;

ALTER TABLE reconciliation_sessions DROP COLUMN IF EXISTS lines_json;

DROP INDEX IF EXISTS idx_outbox_pending;
ALTER TABLE outbox_events DROP COLUMN IF EXISTS sent_at;
ALTER TABLE outbox_events DROP COLUMN IF EXISTS next_attempt_at;
ALTER TABLE outbox_events DROP COLUMN IF EXISTS attempts;
ALTER TABLE outbox_events DROP COLUMN IF EXISTS dispatch_status;

ALTER TABLE discrepancy_events DROP COLUMN IF EXISTS replacement_receipt_id;
ALTER TABLE discrepancy_events DROP COLUMN IF EXISTS remedy_state;
ALTER TABLE discrepancy_events DROP COLUMN IF EXISTS proposed_remedy;

ALTER TABLE audit_events DROP COLUMN IF EXISTS actor_ref;

ALTER TABLE shops DROP COLUMN IF EXISTS location_consent;

ALTER TABLE supplier_bids DROP COLUMN IF EXISTS submitted_by;

ALTER TABLE procurement_requests DROP COLUMN IF EXISTS skeleton_json;
ALTER TABLE orders DROP COLUMN IF EXISTS skeleton_json;

ALTER TABLE reviews DROP COLUMN IF EXISTS discrepancy_id;
ALTER TABLE reviews DROP COLUMN IF EXISTS from_shop_id;

DROP INDEX IF EXISTS idx_payments_from_to;
ALTER TABLE payment_transactions DROP COLUMN IF EXISTS reverses_id;
ALTER TABLE payment_transactions DROP COLUMN IF EXISTS kind;
ALTER TABLE payment_transactions DROP COLUMN IF EXISTS recorder_shop_id;
ALTER TABLE payment_transactions DROP COLUMN IF EXISTS to_shop_id;
ALTER TABLE payment_transactions DROP COLUMN IF EXISTS from_shop_id;

DROP INDEX IF EXISTS uq_supplier_availability_profile_variant;
ALTER TABLE supplier_availability DROP COLUMN IF EXISTS note;

ALTER TABLE shop_variants DROP COLUMN IF EXISTS provisional;

ALTER TABLE product_variants DROP COLUMN IF EXISTS owner_shop_id;
ALTER TABLE product_variants DROP COLUMN IF EXISTS display_name;

ALTER TABLE products DROP CONSTRAINT IF EXISTS products_status_check;
ALTER TABLE products ADD CONSTRAINT products_status_check
  CHECK (status IN ('Active','Deprecated'));
ALTER TABLE products DROP COLUMN IF EXISTS brand;
ALTER TABLE products DROP COLUMN IF EXISTS name;
