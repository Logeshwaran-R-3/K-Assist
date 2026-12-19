// Notify dispatcher transform (T-AWS-08 scaffold): SQS notify-queue
// records -> SNS hint publishes. Pure logic; SNS publish itself happens in
// dispatcher-index.mjs. Aurora inbox rows are the truth (§20) — SNS carries
// hints only, so a malformed record is logged/skipped, never retried blind.

export function toHintPublish(record) {
  let body = record?.body ?? '';
  try { body = JSON.parse(body); } catch { /* keep raw string below */ }
  const detail = typeof body === 'string' ? {} : (body?.detail ?? body ?? {});
  const detailType = body?.['detail-type'] ?? detail.type ?? detail.event_type ?? 'notify.unknown';
  return {
    topicArnEnv: 'NOTIFY_HINTS_TOPIC_ARN',
    message: JSON.stringify({ hint: detailType, entity: detail.entity ?? null, shop_id: detail.shop_id ?? null }),
    messageAttributes: { detailType: { DataType: 'String', StringValue: String(detailType) } },
  };
}

export function toHintPublishes(records = []) {
  const publishes = [];
  const skipped = [];
  for (const record of records) {
    if (!record?.body) { skipped.push({ messageId: record?.messageId ?? null, reason: 'empty_body' }); continue; }
    publishes.push({ messageId: record.messageId ?? null, ...toHintPublish(record) });
  }
  return { publishes, skipped };
}
