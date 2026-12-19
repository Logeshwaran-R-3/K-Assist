-- K-Assist 0003_aurora_persistence — completes T-AWS-04 persistence:
-- columns/tables the skeleton aggregates need that 0001 did not model
-- (product name/brand + Provisional status, payment direction/kind,
-- review author shop + discrepancy link, supplier service areas,
-- low-stock episode state, outbox dispatch state, skeleton-only fields
-- carried as jsonb on orders/requests until domain wiring splits them).
-- Additive only: no 0001 table or column is removed or renamed.

ALTER TABLE products ADD COLUMN name text;
ALTER TABLE products ADD COLUMN brand text;
ALTER TABLE products DROP CONSTRAINT products_status_check;
ALTER TABLE products ADD CONSTRAINT products_status_check
  CHECK (status IN ('Active','Deprecated','Provisional'));

ALTER TABLE product_variants ADD COLUMN display_name text;
ALTER TABLE product_variants ADD COLUMN owner_shop_id uuid REFERENCES shops(id);

ALTER TABLE shop_variants ADD COLUMN provisional boolean NOT NULL DEFAULT false;

ALTER TABLE supplier_availability ADD COLUMN note text;
CREATE UNIQUE INDEX uq_supplier_availability_profile_variant
  ON supplier_availability (supplier_profile_id, variant_id);

ALTER TABLE payment_transactions ADD COLUMN from_shop_id uuid REFERENCES shops(id);
ALTER TABLE payment_transactions ADD COLUMN to_shop_id uuid REFERENCES shops(id);
ALTER TABLE payment_transactions ADD COLUMN recorder_shop_id uuid REFERENCES shops(id);
ALTER TABLE payment_transactions ADD COLUMN kind text NOT NULL DEFAULT 'Payment'
  CHECK (kind IN ('Payment','Reversal'));
ALTER TABLE payment_transactions ADD COLUMN reverses_id uuid REFERENCES payment_transactions(id);
CREATE INDEX idx_payments_from_to ON payment_transactions (from_shop_id, to_shop_id);

ALTER TABLE reviews ADD COLUMN from_shop_id uuid REFERENCES shops(id);
ALTER TABLE reviews ADD COLUMN discrepancy_id uuid REFERENCES delivery_discrepancies(id);

ALTER TABLE orders ADD COLUMN skeleton_json jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE procurement_requests ADD COLUMN skeleton_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE supplier_bids ADD COLUMN submitted_by text;

ALTER TABLE shops ADD COLUMN location_consent boolean;

ALTER TABLE audit_events ADD COLUMN actor_ref text;

ALTER TABLE discrepancy_events ADD COLUMN proposed_remedy text;
ALTER TABLE discrepancy_events ADD COLUMN remedy_state text;
ALTER TABLE discrepancy_events ADD COLUMN replacement_receipt_id uuid;

ALTER TABLE outbox_events ADD COLUMN dispatch_status text NOT NULL DEFAULT 'Pending'
  CHECK (dispatch_status IN ('Pending','Sent','Dead'));
ALTER TABLE outbox_events ADD COLUMN attempts int NOT NULL DEFAULT 0;
ALTER TABLE outbox_events ADD COLUMN next_attempt_at timestamptz;
ALTER TABLE outbox_events ADD COLUMN sent_at timestamptz;
CREATE INDEX idx_outbox_pending ON outbox_events (created_at) WHERE dispatch_status = 'Pending';

ALTER TABLE reconciliation_sessions ADD COLUMN lines_json jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE TABLE supplier_service_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  supplier_profile_id uuid NOT NULL REFERENCES supplier_profiles(id) ON DELETE CASCADE,
  label text,
  lat double precision NOT NULL, lng double precision NOT NULL,
  radius_km double precision NOT NULL CHECK (radius_km > 0),
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_service_areas_profile ON supplier_service_areas (supplier_profile_id);

ALTER TABLE order_location_grants ADD COLUMN location_lat double precision;
ALTER TABLE order_location_grants ADD COLUMN location_lng double precision;
ALTER TABLE order_location_grants ADD COLUMN precision text;
ALTER TABLE order_location_grants ADD COLUMN grant_status text NOT NULL DEFAULT 'Active';

ALTER TABLE delivery_receipt_items ADD COLUMN damaged_qty int NOT NULL DEFAULT 0;
ALTER TABLE delivery_receipt_items ADD COLUMN extra_qty int NOT NULL DEFAULT 0;
ALTER TABLE delivery_receipt_items ADD COLUMN note text;

CREATE TABLE low_stock_state (
  shop_id uuid NOT NULL REFERENCES shops(id),
  variant_id uuid NOT NULL REFERENCES product_variants(id),
  flag text NOT NULL CHECK (flag IN ('Low','Out')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shop_id, variant_id)
);
