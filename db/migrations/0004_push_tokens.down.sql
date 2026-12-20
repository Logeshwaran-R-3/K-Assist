-- Down: drop push token registrations (0004_push_tokens).
DROP INDEX IF EXISTS idx_push_tokens_shop;
DROP INDEX IF EXISTS idx_push_tokens_user;
DROP TABLE IF EXISTS device_push_tokens;
