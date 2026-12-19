// Notify dispatcher Lambda (T-AWS-08 scaffold): consumes notify-queue,
// publishes hint messages to the notify-hints SNS topic. When the topic env
// is unset (local skeleton), records are logged only. Per-shop SNS topics
// (retailer-{shopId}/supplier-{supplierId}) are created by this dispatcher
// at runtime in the full wiring (T-AWS-12); the shared hints topic is the
// synth-level fan-out point. Aurora inbox remains the record (§20).
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { toHintPublishes } from './dispatcher.mjs';

const client = new SNSClient({});
const TOPIC_ARN = process.env.NOTIFY_HINTS_TOPIC_ARN;

export async function handler(event) {
  const { publishes, skipped } = toHintPublishes(event?.Records ?? []);
  let published = 0;
  for (const p of publishes) {
    if (TOPIC_ARN) {
      await client.send(new PublishCommand({ TopicArn: TOPIC_ARN, Message: p.message, MessageAttributes: p.messageAttributes }));
      published += 1;
    }
  }
  console.log(JSON.stringify({ type: 'notify_dispatch', published, logged: publishes.length - published, skipped: skipped.length }));
  return { published, logged: publishes.length - published, skipped };
}
