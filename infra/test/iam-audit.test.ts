// T-AWS-13: cross-stack IAM audit over every synthesised template.
// Fails if any inline policy grants Resource "*" outside the documented
// allowlist (Textract actions have no resource-level permissions in AWS).
// Managed policies (e.g. AWSLambdaBasicExecutionRole) are AWS-owned and
// out of scope here; per-function inline grants are what's audited.
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistAiStack } from '../lib/ai-stack';
import { KassistComputeStack } from '../lib/compute-stack';
import { KassistDataStack } from '../lib/data-stack';
import { KassistEventsStack } from '../lib/events-stack';
import { KassistIdentityStack } from '../lib/identity-stack';
import { KassistObservabilityStack } from '../lib/observability-stack';
import { KassistWorkflowsStack } from '../lib/workflows-stack';

// Actions with no resource-level permissions in AWS (must use "*"):
// Textract analysis, X-Ray trace ingestion (tracing ACTIVE), and SFN
// CloudWatch Logs delivery management. Everything else is scoped.
const ALLOWLIST_ACTIONS = new Set([
  'textract:AnalyzeDocument', 'textract:DetectDocumentText',
  'xray:PutTraceSegments', 'xray:PutTelemetryRecords', 'xray:GetSamplingRules', 'xray:GetSamplingTargets',
  'logs:CreateLogDelivery', 'logs:GetLogDelivery', 'logs:UpdateLogDelivery', 'logs:DeleteLogDelivery',
  'logs:ListLogDeliveries', 'logs:PutResourcePolicy', 'logs:DescribeResourcePolicies', 'logs:DescribeLogGroups',
]);

function synthAll(): Record<string, any> {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev' }, outdir });
    const data = new KassistDataStack(app, 'KassistData-dev');
    const identity = new KassistIdentityStack(app, 'KassistIdentity-dev');
    const eventsStack = new KassistEventsStack(app, 'KassistEvents-dev');
    const compute = new KassistComputeStack(app, 'KassistCompute-dev', {
      businessPool: identity.businessPool,
      auroraCluster: data.auroraCluster,
    });
    const ai = new KassistAiStack(app, 'KassistAi-dev', {
      docsBucket: data.docsBucket,
      kmsKey: data.kmsKey,
      sttQueue: eventsStack.sttQueue,
      ocrFollowupQueue: eventsStack.ocrFollowupQueue,
    });
    const workflows = new KassistWorkflowsStack(app, 'KassistWorkflows-dev', {
      auroraCluster: data.auroraCluster,
      docsBucket: data.docsBucket,
    });
    const observability = new KassistObservabilityStack(app, 'KassistObservability-dev');
    return {
      data: Template.fromStack(data).toJSON(),
      identity: Template.fromStack(identity).toJSON(),
      compute: Template.fromStack(compute).toJSON(),
      events: Template.fromStack(eventsStack).toJSON(),
      ai: Template.fromStack(ai).toJSON(),
      workflows: Template.fromStack(workflows).toJSON(),
      observability: Template.fromStack(observability).toJSON(),
    };
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}

const templates = synthAll();

function allStatements(t: any): any[] {
  const out: any[] = [];
  for (const r of Object.values(t.Resources ?? {}) as any[]) {
    if (r.Type === 'AWS::IAM::Policy') out.push(...(r.Properties.PolicyDocument.Statement ?? []));
    if (r.Type === 'AWS::IAM::Role') {
      for (const p of r.Properties.Policies ?? []) out.push(...(p.PolicyDocument.Statement ?? []));
    }
  }
  return out;
}

test('no wildcard resources outside the documented Textract allowlist', () => {
  const violations: string[] = [];
  for (const [stackName, t] of Object.entries(templates)) {
    for (const stmt of allStatements(t)) {
      const resources = Array.isArray(stmt.Resource) ? stmt.Resource : [stmt.Resource];
      if (!resources.includes('*')) continue;
      const actions = Array.isArray(stmt.Action) ? stmt.Action : [stmt.Action];
      if (!actions.every((a: string) => ALLOWLIST_ACTIONS.has(a))) {
        violations.push(`${stackName}: actions=${JSON.stringify(actions)}`);
      }
    }
  }
  assert.deepEqual(violations, []);
});

test('Bedrock InvokeModel is absent with the flag off (T-AWS-17 default)', () => {
  for (const [stackName, t] of Object.entries(templates)) {
    assert.ok(!JSON.stringify(t).includes('bedrock:InvokeModel'), `${stackName} must not grant Bedrock by default`);
  }
});

test('KMS key rotation stays enabled (T-AWS-01/13 baseline)', () => {
  const keys = Object.values(templates.data.Resources ?? {}).filter((r: any) => r.Type === 'AWS::KMS::Key') as any[];
  assert.equal(keys.length, 1);
  assert.equal(keys[0].Properties.EnableKeyRotation, true);
});
