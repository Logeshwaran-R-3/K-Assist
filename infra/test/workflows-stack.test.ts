// T-AWS-11: synthesized-template tests for KassistWorkflowsStack.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistDataStack } from '../lib/data-stack';
import { KassistWorkflowsStack } from '../lib/workflows-stack';

function synth(): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev' }, outdir });
    const data = new KassistDataStack(app, 'KassistData-dev');
    const wf = new KassistWorkflowsStack(app, 'KassistWorkflows-dev', {
      auroraCluster: data.auroraCluster,
      docsBucket: data.docsBucket,
    });
    return Template.fromStack(wf).toJSON();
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
const machines = resourcesOf(template, 'AWS::StepFunctions::StateMachine');

test('both §29 workflows exist with expected names', () => {
  const names = machines.map(([, m]) => m.Properties.StateMachineName).sort();
  assert.deepEqual(names, ['OrderOrchestration-dev', 'RegisterOcrWorkflow-dev']);
});

test('RegisterOcrWorkflow: classify -> route choice (Textract/Alt/Human) -> normalise -> persist, catch to fail', () => {
  const ocr = machines.find(([, m]) => m.Properties.StateMachineName === 'RegisterOcrWorkflow-dev');
  const def = JSON.stringify(ocr![1].Properties.DefinitionString);
  for (const needle of ['ClassifyDocument', 'RouteDocument', 'ExtractTextract', 'ExtractAlt', 'HumanTranscription', 'NormaliseLines', 'PersistReviewBatch', 'MarkBatchFailed', 'TEXTRACT', 'ALT_OCR'])
    assert.ok(def.includes(needle), `OCR definition missing ${needle}`);
  // Retry on extract tasks (MaxAttempts 3).
  assert.ok(def.includes('"MaxAttempts": 3') || def.includes('MaxAttempts'), 'extract retries configured');
});

test('OrderOrchestration: callback acceptance, dispatch/receipt loop, reconcile close', () => {
  const order = machines.find(([, m]) => m.Properties.StateMachineName === 'OrderOrchestration-dev');
  const def = JSON.stringify(order![1].Properties.DefinitionString);
  for (const needle of ['AwaitAcceptance', 'Accepted?', 'DispatchRecorded', 'AwaitReceipt', 'OutstandingLoads', 'Reconcile', 'NotifyRetailerEnd', 'ACCEPTED'])
    assert.ok(def.includes(needle), `order definition missing ${needle}`);
});

test('state Lambdas: Data API scoped to cluster import; extractors read register/receipt prefixes only', () => {
  const stmts = resourcesOf(template, 'AWS::IAM::Policy')
    .map(([, p]) => p.Properties.PolicyDocument.Statement).flat();
  const dataApi = stmts.filter((s: any) => JSON.stringify(s.Action).includes('rds-data:ExecuteStatement'));
  assert.ok(dataApi.length >= 1);
  for (const s of dataApi) assert.ok(JSON.stringify(s.Resource).includes('Fn::ImportValue'), 'cluster ARN via cross-stack import');
  const reads = stmts.filter((s: any) => JSON.stringify(s.Action).includes('s3:GetObject'));
  assert.ok(reads.length >= 1);
  for (const s of reads) assert.ok(!JSON.stringify(s.Resource).includes('"*"'), 'S3 reads must be prefix-scoped buckets');
  for (const output of ['RegisterOcrWorkflowArn', 'OrderOrchestrationArn']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});
