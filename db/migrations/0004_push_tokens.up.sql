-- K-Assist 0004_push_tokens — device push registrations (T-AWS-12 wiring):
-- the app registers its FCM/APNS device token per signed-in user/shop via
-- POST /devices/push-tokens; the push dispatcher resolves endpoint ARNs
-- from these rows. Additive only; delivery itself additionally requires
-- operator-supplied SNS platform application ARN + google-services.json.

CREATE TABLE device_push_tokens (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  shop_id uuid REFERENCES shops(id),
  token text NOT NULL UNIQUE,
  platform text NOT NULL DEFAULT 'android',
  endpoint_arn text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_push_tokens_user ON device_push_tokens (user_id);
CREATE INDEX idx_push_tokens_shop ON device_push_tokens (shop_id);
