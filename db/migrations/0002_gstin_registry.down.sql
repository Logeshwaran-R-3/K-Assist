-- K-Assist 0002_gstin_registry (down)
ALTER TABLE business_verifications
  DROP COLUMN IF EXISTS flag_reasons,
  DROP COLUMN IF EXISTS verification_method;
DROP TABLE IF EXISTS gstin_registry;
