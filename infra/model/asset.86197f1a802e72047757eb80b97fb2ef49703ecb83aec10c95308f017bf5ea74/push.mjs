// Push dispatch logic (T-AWS-12 decision): SNS platform endpoints per
// device token (APNS/FCM platform applications created by the operator and
// supplied via PUSH_PLATFORM_APP_ARN), with the Aurora inbox as truth —
// push failures never lose notifications (FR-NOT-002). Pure transforms;
// SDK calls live in push-index.mjs. When no platform app is configured the
// dispatcher logs decisions only (inbox + hints topic still deliver).

export function buildEndpointParams({ token, platformAppArn, attributes = {} }) {
  if (!platformAppArn) return null; // log-only mode
  if (!String(token ?? '').trim()) throw new Error('device token is required');
  return {
    PlatformApplicationArn: platformAppArn,
    Token: String(token).trim(),
    CustomUserData: attributes.userId ?? null,
    Attributes: {
      Enabled: 'true',
      ...(attributes.optedOut ? { Enabled: 'false' } : {}),
    },
  };
}

export function buildPushPublish({ endpointArn, title, body, data = {} }) {
  if (!endpointArn) return null;
  return {
    TargetArn: endpointArn,
    MessageStructure: 'json',
    Message: JSON.stringify({
      default: JSON.stringify({ title, body, ...data }),
      APNS: JSON.stringify({ aps: { alert: { title, body }, sound: 'default' }, ...data }),
      GCM: JSON.stringify({ data: { title, body, ...data }, priority: 'high' }),
    }),
  };
}

export function pushDecision({ endpointArn, platformAppArn, optedOut }) {
  if (optedOut) return { action: 'skip', reason: 'opted_out' };
  if (!platformAppArn) return { action: 'log_only', reason: 'push_not_configured' };
  if (!endpointArn) return { action: 'register_endpoint', reason: 'no_endpoint_yet' };
  return { action: 'publish', reason: 'endpoint_ready' };
}
