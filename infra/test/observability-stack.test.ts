// T-AWS-16: synthesized-template tests for KassistObservabilityStack.
// Pins parameterised budget (no fabricated amount/email defaults) with
// 50/80/100 ACTUAL notifications, and the log-only teardown reminder.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistObservabilityStack } from '../lib/observability-stack';

function synth(): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev' }, outdir });
    const stack = new KassistObservabilityStack(app, 'KassistObservability-dev');
    return Template.fromStack(stack).toJSON();
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}

const template = synth();

test('budget parameters carry no fabricated defaults', () => {
  for (const name of ['MonthlyBudgetUsd', 'BudgetAlertEmail']) {
    const param = template.Parameters?.[name];
    assert.ok(param, `parameter ${name} must exist`);
    assert.equal(param.Default, undefined, `${name} must not carry a default`);
    assert.ok(param.Description?.length > 0);
  }
});

test('monthly budget notifies at 50/80/100% ACTUAL to the parameterised email', () => {
  const budgets = Object.values(template.Resources ?? {}).filter((r: any) => r.Type === 'AWS::Budgets::Budget');
  assert.equal(budgets.length, 1);
  const raw: any = (budgets[0] as any).Properties;
  const props: any = raw.Budget ?? raw;
  assert.equal(props.BudgetType, 'COST');
  assert.equal(props.TimeUnit, 'MONTHLY');
  assert.deepEqual(props.BudgetLimit.Amount, { Ref: 'MonthlyBudgetUsd' });
  assert.equal(props.BudgetLimit.Unit, 'USD');
  const notifications = raw.NotificationsWithSubscribers ?? props.NotificationsWithSubscribers ?? [];
  const thresholds = notifications.map((n: any) => n.Notification.Threshold).sort((a: number, b: number) => a - b);
  assert.deepEqual(thresholds, [50, 80, 100]);
  for (const n of notifications) {
    assert.equal(n.Notification.NotificationType, 'ACTUAL');
    assert.deepEqual(n.Subscribers, [{ Address: { Ref: 'BudgetAlertEmail' }, SubscriptionType: 'EMAIL' }]);
  }
});

test('teardown reminder is scheduled daily and log-only (no delete permissions)', () => {
  const fns = Object.values(template.Resources ?? {}).filter((r: any) => r.Type === 'AWS::Lambda::Function');
  assert.ok(fns.some((f: any) => f.Properties.Handler === 'teardown.handler'));
  assert.ok(JSON.stringify(template).includes('cron(0 23 * * ? *)'));
  assert.ok(!JSON.stringify(template).includes('cloudformation:DeleteStack'), 'reminder must never delete stacks');
});
