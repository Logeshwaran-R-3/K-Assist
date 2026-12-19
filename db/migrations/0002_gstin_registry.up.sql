-- K-Assist 0002_gstin_registry — test GSTIN registry + automatic verification audit (T-AWS-03 revision)
-- Revised workflow: no Admin login/queue. GSTIN shops are verified by lookup
-- in gstin_registry (TEST seed rows here; production rows come from GST
-- records). Non-GSTIN shops verify on photo + name + location alone.
-- business_verifications gains the automatic result (method + flag reasons);
-- reviewed_by stays nullable because no administrator acts any more.

CREATE TABLE gstin_registry (
  gstin text PRIMARY KEY CHECK (gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$'),
  legal_name text NOT NULL,
  trade_name text NOT NULL,
  status text NOT NULL DEFAULT 'Active' CHECK (status IN ('Active','Cancelled')),
  source text NOT NULL DEFAULT 'TEST_SEED',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version int NOT NULL DEFAULT 1
);

INSERT INTO gstin_registry (gstin, legal_name, trade_name, status, source) VALUES
  ('33ABCDE1234F1Z5', 'Meenakshi Stores', 'Meenakshi Stores', 'Active', 'TEST_SEED'),
  ('33AAKCS9999F1Z5', 'Sri Lakshmi Traders', 'Sri Lakshmi Traders', 'Active', 'TEST_SEED'),
  ('33PQRSK4567M1Z8', 'Anbu Provision Store', 'Anbu Provision Store', 'Active', 'TEST_SEED')
ON CONFLICT (gstin) DO NOTHING;

ALTER TABLE business_verifications
  ADD COLUMN verification_method text CHECK (verification_method IN ('GSTIN_DB','PHOTO_NAME_LOCATION','REGULATORY_GATE')),
  ADD COLUMN flag_reasons jsonb NOT NULL DEFAULT '[]'::jsonb;
