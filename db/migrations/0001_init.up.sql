-- K-Assist 0001_init — baseline schema (SDD §8, T-011)
-- Target: Amazon Aurora Serverless v2 (PostgreSQL). Idempotent-ish: run on empty DB.
-- Money = integer paise. Quantities = integers in variant base unit.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------- Identity & shops (SDD 8.1) ----------
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cognito_sub text UNIQUE,
  mobile_e164 text NOT NULL UNIQUE,
  preferred_language text NOT NULL DEFAULT 'en' CHECK (preferred_language IN ('en','ta')),
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Suspended')),
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);
CREATE TABLE retailer_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  display_name text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE supplier_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES users(id),
  business_name text NOT NULL,
  service_lat double precision, service_lng double precision,
  service_radius_m int CHECK (service_radius_m IS NULL OR service_radius_m > 0),
  availability_updated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE shops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id),
  retailer_profile_id uuid REFERENCES retailer_profiles(id),
  supplier_profile_id uuid REFERENCES supplier_profiles(id),
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('Grocery','Pharmacy','Others')),
  address_text text,
  lat double precision, lng double precision,
  location_source text CHECK (location_source IN ('Device','Manual')),
  regulatory_gate boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'Active',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE business_verifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  gstin text,
  shop_photo_ref text,
  status text NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Verified','Rejected','Requires Review')),
  reviewed_by uuid REFERENCES users(id),
  review_reason text, submitted_at timestamptz NOT NULL DEFAULT now(), reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE business_verification_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  verification_id uuid NOT NULL REFERENCES business_verifications(id),
  from_status text, to_status text NOT NULL,
  actor_user_id uuid REFERENCES users(id), reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE shop_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  user_id uuid NOT NULL REFERENCES users(id),
  role text NOT NULL CHECK (role IN ('Owner','Staff')),
  permissions jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Invited','Revoked')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX uq_shop_memberships_active ON shop_memberships (shop_id, user_id) WHERE status <> 'Revoked';
CREATE INDEX idx_memberships_user ON shop_memberships (user_id);
CREATE TABLE supplier_availability (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_profile_id uuid NOT NULL REFERENCES supplier_profiles(id),
  variant_id uuid NOT NULL,
  typical_qty int CHECK (typical_qty IS NULL OR typical_qty >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Catalogue (SDD 8.2) ----------
CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  canonical_code text NOT NULL UNIQUE,
  category text NOT NULL,
  base_unit text NOT NULL,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Deprecated')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id),
  brand text NOT NULL DEFAULT '', variant_type text NOT NULL DEFAULT '',
  pack_size_value numeric NOT NULL DEFAULT 1, pack_size_unit text NOT NULL DEFAULT '',
  uom text NOT NULL, sku_code text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Deprecated','Provisional')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE UNIQUE INDEX uq_variant_natural ON product_variants
  (product_id, lower(brand), lower(variant_type), pack_size_value, pack_size_unit, uom);
CREATE TABLE product_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid REFERENCES products(id),
  variant_id uuid REFERENCES product_variants(id),
  alias_text text NOT NULL, alias_norm text NOT NULL,
  language text, script text, source text,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Requires Review','Rejected')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1,
  CHECK (product_id IS NOT NULL OR variant_id IS NOT NULL)
);
CREATE INDEX idx_alias_norm ON product_aliases (alias_norm);
CREATE TABLE product_images (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid REFERENCES products(id),
  variant_id uuid REFERENCES product_variants(id),
  storage_ref text NOT NULL, licence_note text,
  moderation_status text NOT NULL DEFAULT 'Pending' CHECK (moderation_status IN ('Pending','Approved','Rejected')),
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE shop_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  selling_price_paise int CHECK (selling_price_paise IS NULL OR selling_price_paise >= 0),
  low_stock_threshold_qty int NOT NULL DEFAULT 0 CHECK (low_stock_threshold_qty >= 0),
  threshold_is_default boolean NOT NULL DEFAULT true,
  UNIQUE (shop_id, variant_id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE shelf_locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  location_text text NOT NULL, rack text, shelf text,
  recorded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE supplier_availability ADD CONSTRAINT fk_avail_variant FOREIGN KEY (variant_id) REFERENCES product_variants(id);

-- ---------- Inventory ledger (SDD 8.3) — append-only ----------
CREATE TABLE inventory_projection (
  shop_id uuid NOT NULL REFERENCES shops(id),
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  qty_on_hand int NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, variant_id)
);
CREATE TABLE inventory_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  qty_delta int NOT NULL,
  movement_type text NOT NULL CHECK (movement_type IN ('Opening','Sale','Purchase','VerifiedReceipt','Adjustment','Reversal')),
  source_type text NOT NULL DEFAULT '' ,
  source_id uuid,
  reverses_movement_id uuid REFERENCES inventory_movements(id),
  reason text, negative_stock_flag boolean NOT NULL DEFAULT false,
  actor_user_id uuid REFERENCES users(id),
  idempotency_key text NOT NULL,
  resulting_balance_after int,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shop_id, idempotency_key)
);
CREATE INDEX idx_movements_shop_variant_at ON inventory_movements (shop_id, variant_id, created_at DESC, id DESC);
CREATE TABLE reconciliation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  started_by uuid REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(), completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE voice_sale_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  actor_user_id uuid REFERENCES users(id),
  raw_transcript text, stt_confidence numeric,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Confirmed','Discarded','Expired')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE voice_sale_draft_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id uuid NOT NULL REFERENCES voice_sale_drafts(id) ON DELETE CASCADE,
  spoken_text text NOT NULL, parsed_qty int, parsed_unit_hint text,
  resolved_variant_id uuid REFERENCES product_variants(id),
  confidence numeric,
  resolution_status text NOT NULL DEFAULT 'Unresolved' CHECK (resolution_status IN ('Resolved','Ambiguous','Unresolved')),
  retailer_confirmed_qty int, confirmed_movement_id uuid REFERENCES inventory_movements(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ocr_review_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  shop_id uuid NOT NULL REFERENCES shops(id),
  actor_user_id uuid REFERENCES users(id),
  purpose text NOT NULL CHECK (purpose IN ('OpeningInit','Purchase')),
  source_photo_ref text,
  status text NOT NULL DEFAULT 'Processing' CHECK (status IN ('Processing','NeedsReview','Confirmed','Discarded','Failed')),
  sfn_execution_arn text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE ocr_review_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id uuid NOT NULL REFERENCES ocr_review_batches(id) ON DELETE CASCADE,
  raw_text text NOT NULL, extracted_qty int, crop_ref text,
  resolved_variant_id uuid REFERENCES product_variants(id),
  confidence numeric,
  line_status text NOT NULL DEFAULT 'NeedsReview' CHECK (line_status IN ('NeedsReview','Confirmed','Discarded','Unresolved')),
  confirmed_qty int,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);

-- ---------- Procurement, bidding, orders (SDD 8.4) ----------
CREATE TABLE procurement_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  retailer_shop_id uuid NOT NULL REFERENCES shops(id),
  delivery_lat double precision, delivery_lng double precision,
  delivery_address_text text, preferred_delivery_text text,
  urgency text NOT NULL DEFAULT 'Normal' CHECK (urgency IN ('Normal','Emergency')),
  notes text,
  status text NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Open for Bids','Closed (Bidding Ended)','Awarded (Order Created)','Cancelled','Completed')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE procurement_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES procurement_requests(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  requested_qty int NOT NULL CHECK (requested_qty > 0),
  brand_required_text text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE bidding_rounds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES procurement_requests(id),
  round_no int NOT NULL CHECK (round_no > 0),
  opens_at timestamptz, bid_deadline_at timestamptz NOT NULL, acceptance_deadline_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Closed','Superseded')),
  closed_by uuid REFERENCES users(id), closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1,
  UNIQUE (request_id, round_no)
);
CREATE TABLE supplier_bids (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id uuid NOT NULL REFERENCES bidding_rounds(id),
  supplier_profile_id uuid NOT NULL REFERENCES supplier_profiles(id),
  status text NOT NULL DEFAULT 'Submitted' CHECK (status IN ('Submitted','Withdrawn','Selected','Expired','Rejected (post-selection)')),
  version_no int NOT NULL DEFAULT 1 CHECK (version_no > 0),
  delivery_estimate_text text, terms_notes text, submitted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (round_id, supplier_profile_id, version_no)
);
CREATE UNIQUE INDEX uq_one_selected_bid_per_round ON supplier_bids (round_id) WHERE status = 'Selected';
CREATE TABLE supplier_bid_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bid_id uuid NOT NULL REFERENCES supplier_bids(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  qty_available int NOT NULL CHECK (qty_available >= 0),
  unit_price_paise int NOT NULL CHECK (unit_price_paise >= 0),
  line_total_paise int GENERATED ALWAYS AS (qty_available * unit_price_paise) STORED,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid REFERENCES procurement_requests(id),
  round_id uuid REFERENCES bidding_rounds(id),
  bid_id uuid REFERENCES supplier_bids(id),
  retailer_shop_id uuid NOT NULL REFERENCES shops(id),
  supplier_profile_id uuid NOT NULL REFERENCES supplier_profiles(id),
  status text NOT NULL DEFAULT 'Pending Supplier Acceptance',
  total_payable_basis_paise bigint NOT NULL DEFAULT 0 CHECK (total_payable_basis_paise >= 0),
  current_payable_paise bigint NOT NULL DEFAULT 0,
  sfn_execution_arn text,
  cancel_reason text, rejection_reason text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE INDEX idx_orders_retailer_status ON orders (retailer_shop_id, status);
CREATE INDEX idx_orders_supplier_status ON orders (supplier_profile_id, status);
CREATE TABLE order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  committed_qty int NOT NULL CHECK (committed_qty > 0),
  unit_price_paise int NOT NULL CHECK (unit_price_paise >= 0),
  dispatched_cum int NOT NULL DEFAULT 0 CHECK (dispatched_cum >= 0),
  received_verified_cum int NOT NULL DEFAULT 0 CHECK (received_verified_cum >= 0),
  cancelled_adjusted_cum int NOT NULL DEFAULT 0 CHECK (cancelled_adjusted_cum >= 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE order_status_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  from_status text, to_status text NOT NULL,
  actor_user_id uuid REFERENCES users(id), reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE order_location_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  grantee_user_id uuid NOT NULL REFERENCES users(id),
  scope text NOT NULL CHECK (scope IN ('Supplier','DeliveryPersonnel')),
  granted_at timestamptz NOT NULL DEFAULT now(), revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX uq_active_location_grant ON order_location_grants (order_id, grantee_user_id, scope) WHERE revoked_at IS NULL;

-- ---------- Deliveries, receipts, discrepancies (SDD 8.5) ----------
CREATE TABLE deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  supplier_dispatch_ref text,
  status text NOT NULL DEFAULT 'Prepared' CHECK (status IN ('Prepared','Dispatched','Out for Delivery','Delivered to Shop (supplier-claimed)','Receipt Confirmed (Full|Partial)','Issue Reported')),
  dispatched_at timestamptz, expected_at timestamptz, delay_note text,
  dispatched_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE delivery_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES deliveries(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  dispatched_qty int NOT NULL CHECK (dispatched_qty >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE delivery_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES deliveries(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  received_by uuid REFERENCES users(id), received_at timestamptz NOT NULL DEFAULT now(),
  receipt_kind text NOT NULL CHECK (receipt_kind IN ('Full','Partial')),
  extra_qty_flag boolean NOT NULL DEFAULT false, notes text,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE delivery_receipt_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt_id uuid NOT NULL REFERENCES delivery_receipts(id) ON DELETE CASCADE,
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  dispatched_qty_snapshot int NOT NULL DEFAULT 0,
  verified_received_qty int NOT NULL CHECK (verified_received_qty >= 0),
  movement_id uuid REFERENCES inventory_movements(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE delivery_discrepancies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  delivery_id uuid REFERENCES deliveries(id),
  receipt_id uuid REFERENCES delivery_receipts(id),
  reported_by uuid REFERENCES users(id),
  dtype text NOT NULL CHECK (dtype IN ('Missing','Damaged','Incorrect')),
  status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Responded','Resolved','Escalated','Closed')),
  comment text, photo_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE discrepancy_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discrepancy_id uuid NOT NULL REFERENCES delivery_discrepancies(id) ON DELETE CASCADE,
  variant_id uuid REFERENCES product_variants(id),
  expected_qty int, actual_qty int,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE discrepancy_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  discrepancy_id uuid NOT NULL REFERENCES delivery_discrepancies(id),
  event text NOT NULL CHECK (event IN ('Reported','Responded','Resolved','Escalated','Closed')),
  actor_user_id uuid REFERENCES users(id),
  remedy_type text, remedy_qty int, remedy_amount_paise bigint, note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE order_quantity_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid NOT NULL REFERENCES order_items(id),
  order_id uuid REFERENCES orders(id),
  adj_qty int NOT NULL CHECK (adj_qty > 0),
  reason text, actor_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Payments & reviews (SDD 8.6) ----------
CREATE TABLE payable_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  delta_paise bigint NOT NULL, reason text,
  actor_user_id uuid REFERENCES users(id),
  source_ref text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE payment_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  amount_paise bigint NOT NULL CHECK (amount_paise > 0),
  mode text NOT NULL CHECK (mode IN ('Cash','UPI','Other')),
  paid_at timestamptz, recorded_by uuid REFERENCES users(id), recorder_role text,
  reference_text text,
  status text NOT NULL DEFAULT 'Recorded' CHECK (status IN ('Recorded','Acknowledged','Disputed','Reversed-by-Agreement')),
  acknowledged_by uuid REFERENCES users(id), acknowledged_at timestamptz,
  dispute_reason text,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE INDEX idx_payments_order_status ON payment_transactions (order_id, status);
CREATE TABLE payment_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES payment_transactions(id),
  from_status text, to_status text NOT NULL,
  actor_user_id uuid REFERENCES users(id), reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id),
  author_user_id uuid NOT NULL REFERENCES users(id),
  author_role text NOT NULL CHECK (author_role IN ('Retailer','Supplier')),
  target_ref text,
  ratings jsonb NOT NULL DEFAULT '{}'::jsonb,
  comment text,
  moderation_status text NOT NULL DEFAULT 'Published' CHECK (moderation_status IN ('Published','Flagged','Hidden','Removed')),
  current_version int NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1,
  UNIQUE (order_id, author_user_id)
);
CREATE TABLE review_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  version_no int NOT NULL,
  ratings jsonb NOT NULL DEFAULT '{}'::jsonb, comment text,
  author_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (review_id, version_no)
);
CREATE TABLE review_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  review_id uuid NOT NULL REFERENCES reviews(id),
  reporter_user_id uuid REFERENCES users(id), reason text,
  status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Actioned','Dismissed')),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);
CREATE TABLE supplier_reputation_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_profile_id uuid NOT NULL REFERENCES supplier_profiles(id),
  avg_rating numeric, review_count int NOT NULL DEFAULT 0,
  fulfilment_facts jsonb NOT NULL DEFAULT '{}'::jsonb,
  computed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------- Platform (SDD 8.7) ----------
CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_user_id uuid NOT NULL REFERENCES users(id),
  event_key text NOT NULL,
  ntype text NOT NULL,
  payload_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  event_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz, push_sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (recipient_user_id, event_key)
);
CREATE INDEX idx_notifications_recipient_at ON notifications (recipient_user_id, event_at DESC);
CREATE TABLE outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_type text NOT NULL, entity_type text, entity_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL UNIQUE,
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid REFERENCES users(id), actor_role text,
  entity_type text NOT NULL, entity_id text NOT NULL,
  action text NOT NULL, before_json jsonb, after_json jsonb, reason text,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_audit_entity ON audit_events (entity_type, entity_id, created_at DESC);
CREATE TABLE idempotency_keys (
  scope text NOT NULL, actor_id text NOT NULL, key text NOT NULL,
  response_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, actor_id, key)
);
CREATE TABLE admin_config (
  key text PRIMARY KEY, value_json jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(), version int NOT NULL DEFAULT 1
);

-- ---------- Append-only ledger grants (C-04) ----------
-- App role must never UPDATE/DELETE ledger/history rows directly; corrections are new rows.
-- (Applied to the migration owner role context in CI/prod; harmless no-ops for the owner.)
REVOKE UPDATE, DELETE ON inventory_movements FROM PUBLIC;
REVOKE UPDATE, DELETE ON audit_events FROM PUBLIC;
REVOKE UPDATE, DELETE ON order_status_history FROM PUBLIC;
REVOKE UPDATE, DELETE ON payment_events FROM PUBLIC;

-- ---------- Seed admin_config (OD-12 windows, OD-13 cancel reasons) ----------
INSERT INTO admin_config (key, value_json) VALUES
  ('bidding.default_bid_window_hours', '4'::jsonb),
  ('bidding.min_bid_window_minutes', '15'::jsonb),
  ('bidding.max_bid_window_hours', '48'::jsonb),
  ('bidding.default_acceptance_hours', '2'::jsonb),
  ('bidding.min_acceptance_minutes', '15'::jsonb),
  ('bidding.max_acceptance_hours', '24'::jsonb),
  ('order.supplier_cancel_reasons', '["Out of stock","Vehicle/delivery issue","Price changed","Duplicate order","Shop closed/unreachable","Other"]'::jsonb),
  ('features.bedrock_assist_enabled', 'false'::jsonb),
  ('features.textract_enabled', 'true'::jsonb),
  ('features.transcribe_enabled', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;
