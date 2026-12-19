// Outbox -> EventBridge transform (T-AWS-08, SDD §29).
// Pure logic: Aurora outbox rows become PutEvents entries. Aurora outbox is
// the publisher of record; this transform never invents events — rows
// without id/event_type are skipped with reasons for the handler to log.

export const EVENTBRIDGE_BATCH_LIMIT = 10; // PutEvents API limit

export function toEventBridgeEntries(rows = []) {
  const entries = [];
  const skipped = [];
  for (const row of rows) {
    const eventType = row?.event_type ?? row?.eventType ?? row?.type;
    if (!row?.id || !eventType) {
      skipped.push({ id: row?.id ?? null, reason: 'missing_id_or_event_type' });
      continue;
    }
    let payload = row.payload ?? {};
    if (typeof payload === 'string') {
      try { payload = JSON.parse(payload); } catch { payload = { raw: payload }; }
    }
    entries.push({
      Source: row.source ?? 'kassist.core',
      DetailType: eventType,
      Detail: JSON.stringify({
        id: row.id,
        occurred_at: row.created_at ?? row.occurred_at ?? null,
        actor_id: row.actor_id ?? null,
        shop_id: row.shop_id ?? null,
        entity: { type: row.entity_type ?? null, id: row.entity_id ?? null },
        payload,
        idempotency_key: row.idempotency_key ?? row.id ?? null,
      }),
      ...(row.event_bus_name || row.EventBusName ? { EventBusName: row.event_bus_name ?? row.EventBusName } : {}),
    });
  }
  return { entries, skipped };
}

export function batchEntries(entries = [], size = EVENTBRIDGE_BATCH_LIMIT) {
  const batches = [];
  for (let i = 0; i < entries.length; i += size) batches.push(entries.slice(i, i + size));
  return batches;
}
