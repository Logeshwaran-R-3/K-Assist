// T-AWS-08: synthesized-template tests for KassistEventsStack catalogue.
// Pins queue catalogue (+DLQ redrive), FIFO order-events, bus rules,
// Scheduler sweeps, SNS hints topic, publisher/dispatcher IAM scoping, and
// preservation of the pre-existing bus/DLQ contract.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistEventsStack } from '../lib/events-stack';

function synth(): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ outdir });
    const stack = new KassistEventsStack(app, 'KassistEvents-dev');
    return Template.fromStack(stack).toJSON();
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}

function resourcesOf(template: any, type: string): Array<[string, any]> {
  return Object.entries(template.Resources ?? {}).filter(
    ([, r]: any) => r.Type === type,
  ) as Array<[string, any]>;
}

const template = synth();
const queues = resourcesOf(template, 'AWS::SQS::Queue');

test('queue catalogue: five working queues with the §29 names', () => {
  const names = queues.map(([, q]) => q.Properties.QueueName).sort();
  for (const expected of ['kassist-notify-queue', 'kassist-stt-jobs', 'kassist-ocr-followup', 'kassist-deadline-queue', 'kassist-order-events.fifo']) {
    assert.ok(names.includes(expected), `missing queue ${expected}`);
  }
  assert.ok(names.includes('kassist-notify-dlq'), 'pre-existing notify DLQ preserved');
});

test('every working queue redrives to a DLQ with bounded receives', () => {
  const working = queues.filter(([, q]) => q.Properties.RedrivePolicy);
  assert.equal(working.length, 5);
  for (const [, q] of working) {
    const raw = q.Properties.RedrivePolicy;
    const policy = typeof raw === 'string' ? JSON.parse(raw) : raw;
    assert.ok(policy.deadLetterTargetArn, 'DLQ target must be set');
    assert.ok(policy.maxReceiveCount >= 3 && policy.maxReceiveCount <= 5, `maxReceiveCount ${policy.maxReceiveCount} outside catalogue bounds`);
  }
});

test('order-events is FIFO without content-based dedupe (GroupId + Aurora event_key)', () => {
  const order = queues.find(([, q]) => q.Properties.QueueName === 'kassist-order-events.fifo');
  assert.ok(order);
  assert.equal(order[1].Properties.FifoQueue, true);
  assert.equal(order[1].Properties.ContentBasedDeduplication, false);
});

test('bus rules route notify/order/audio/register traffic to their queues', () => {
  const rules = resourcesOf(template, 'AWS::Events::Rule');
  assert.ok(rules.length >= 4, `expected >=4 rules, got ${rules.length}`);
  const patterns = rules.map(([, r]) => JSON.stringify(r.Properties.EventPattern));
  assert.ok(patterns.some((p) => p.includes('verification.evaluated')), 'notify rule');
  assert.ok(patterns.some((p) => p.includes('order.pending_acceptance')), 'order rule');
  assert.ok(patterns.some((p) => p.includes('"audio/"')), 'audio S3 rule');
  assert.ok(patterns.some((p) => p.includes('"registers/"')), 'register S3 rule');
  const bus = resourcesOf(template, 'AWS::Events::EventBus');
  assert.equal(bus[0][1].Properties.Name, 'kassist-domain', 'pre-existing bus contract preserved');
});

test('Scheduler: recurring sweeps + 1-minute outbox poll', () => {
  const schedules = resourcesOf(template, 'AWS::Scheduler::Schedule');
  const exprs = schedules.map(([, s]) => s.Properties.ScheduleExpression);
  assert.ok(exprs.includes('rate(15 minutes)'), 'low-stock sweep');
  assert.ok(exprs.includes('rate(1 minute)'), 'outbox poll');
  assert.ok(exprs.some((e: string) => e.startsWith('cron(')), 'nightly sweep cron');
  assert.ok(schedules.length >= 5);
});

test('publisher/dispatcher Lambdas with scoped IAM; existing outputs preserved', () => {
  const fns = resourcesOf(template, 'AWS::Lambda::Function').map(([, f]) => f.Properties);
  assert.ok(fns.some((f: any) => f.Handler === 'index.handler'), 'outbox publisher');
  assert.ok(fns.some((f: any) => f.Handler === 'dispatcher-index.handler'), 'notify dispatcher');
  assert.equal(resourcesOf(template, 'AWS::SNS::Topic').length, 1);

  const statements = resourcesOf(template, 'AWS::IAM::Policy')
    .map(([, p]) => p.Properties.PolicyDocument.Statement).flat();
  const putEvents = statements.find((s: any) => JSON.stringify(s.Action).includes('events:PutEvents'));
  assert.ok(putEvents, 'publisher needs events:PutEvents');
  assert.ok(!JSON.stringify(putEvents.Resource).includes('"*"'), 'PutEvents must be bus-scoped, not wildcard');
  const publish = statements.find((s: any) => JSON.stringify(s.Action).includes('sns:Publish'));
  assert.ok(publish, 'dispatcher needs sns:Publish');
  assert.ok(!JSON.stringify(publish.Resource).includes('"*"'), 'Publish must be topic-scoped');

  assert.equal(resourcesOf(template, 'AWS::Lambda::EventSourceMapping').length, 1, 'dispatcher consumes notify-queue');
  for (const output of ['EventBusName', 'NotifyDlqUrl', 'NotifyQueueUrl', 'SttQueueUrl', 'OcrFollowupQueueUrl', 'DeadlineQueueUrl', 'OrderEventsQueueUrl', 'NotifyHintsTopicArn', 'OutboxPublisherFunctionName']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});
