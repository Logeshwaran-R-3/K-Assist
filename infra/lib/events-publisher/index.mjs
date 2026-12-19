// Outbox publisher Lambda (T-AWS-08): drains Aurora outbox rows to the
// domain EventBridge bus. Invocation shapes:
//   - scheduled (EventBridge Scheduler, 1 min): rows are loaded from Aurora
//     in the domain-Lambda wiring (T-AWS-06 follow-on); until then this logs
//     and publishes 0 (never fabricates events).
//   - {rows:[...]}: skeleton/test invocation — transforms + PutEvents.
// Published ids are returned so the caller marks outbox rows published_at
// in the same Aurora tx pattern as domain writes (deduped by event id).
import { EventBridgeClient, PutEventsCommand } from '@aws-sdk/client-eventbridge';
import { toEventBridgeEntries, batchEntries } from './publisher.mjs';

const client = new EventBridgeClient({});
const BUS_NAME = process.env.EVENT_BUS_NAME;

export async function handler(event) {
  const rows = Array.isArray(event?.rows) ? event.rows : [];
  if (!rows.length) {
    console.log(JSON.stringify({ type: 'outbox_poll', published: 0, note: 'no rows supplied; Aurora outbox query wiring lands with domain Lambdas' }));
    return { published: 0, skipped: 0 };
  }
  const { entries, skipped } = toEventBridgeEntries(rows);
  let published = 0;
  const publishedIds = [];
  for (const batch of batchEntries(entries)) {
    const out = await client.send(new PutEventsCommand({
      Entries: batch.map((e) => ({ ...e, EventBusName: e.EventBusName ?? BUS_NAME })),
    }));
    for (let i = 0; i < batch.length; i++) {
      if (out.Entries?.[i]?.EventId) {
        published += 1;
        publishedIds.push(rows.filter((r) => (r.event_type ?? r.eventType ?? r.type) === batch[i].DetailType)[publishedIds.length]?.id ?? null);
      }
    }
  }
  console.log(JSON.stringify({ type: 'outbox_publish', published, skipped: skipped.length }));
  return { published, skipped, publishedIds };
}
