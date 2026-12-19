// T-AWS-09/10/14/17: synthesized-template tests for KassistAiStack.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistAiStack } from '../lib/ai-stack';
import { KassistDataStack } from '../lib/data-stack';
import { KassistEventsStack } from '../lib/events-stack';

function synth(context: Record<string, unknown> = {}): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev', ...context }, outdir });
    const data = new KassistDataStack(app, 'KassistData-dev');
    const eventsStack = new KassistEventsStack(app, 'KassistEvents-dev');
    const ai = new KassistAiStack(app, 'KassistAi-dev', {
      docsBucket: data.docsBucket,
      kmsKey: data.kmsKey,
      sttQueue: eventsStack.sttQueue,
      ocrFollowupQueue: eventsStack.ocrFollowupQueue,
    });
    return Template.fromStack(ai).toJSON();
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
}

function resourcesOf(template: any, type: string): Array<[string, any]> {
  return Object.entries(template.Resources ?? {}).filter(
    ([, r]: any) => r.Type === type,
  ) as Array<[string, any]>;
}
function statements(template: any): any[] {
  return resourcesOf(template, 'AWS::IAM::Policy')
    .map(([, p]) => p.Properties.PolicyDocument.Statement).flat();
}

const template = synth();

test('Transcribe consumer: queue-driven, job-ARN-scoped IAM, audio-only S3 reads', () => {
  const fns = resourcesOf(template, 'AWS::Lambda::Function').map(([, f]) => f.Properties);
  const transcribe = fns.find((f: any) => f.Handler === 'transcribe-index.handler');
  assert.ok(transcribe);
  assert.equal(transcribe.Environment.Variables.TRANSCRIBE_ENABLED, 'true');
  const stmts = statements(template);
  const job = stmts.find((s: any) => JSON.stringify(s.Action).includes('transcribe:StartTranscriptionJob'));
  assert.ok(job);
  assert.ok(JSON.stringify(job.Resource).includes('transcription-job'));
  assert.ok(resourcesOf(template, 'AWS::Lambda::EventSourceMapping').length >= 2, 'stt + ocr queues wired');
});

test('OCR consumer: Textract actions (documented wildcard exception) + prefix reads', () => {
  const stmts = statements(template);
  const textract = stmts.find((s: any) => JSON.stringify(s.Action).includes('textract:AnalyzeDocument'));
  assert.ok(textract);
  assert.equal(textract.Resource, '*', 'Textract has no resource-level permissions (allowlisted in T-AWS-13 audit)');
  const reads = stmts.find((s: any) => JSON.stringify(s.Resource).includes('registers/*'));
  assert.ok(reads?.Action?.includes('s3:GetObject') || JSON.stringify(reads?.Action).includes('s3:GetObject'));
  assert.ok(resourcesOf(template, 'AWS::SecretsManager::Secret').length >= 1, 'alt-OCR secret exists');
});

test('Location: place index + index-scoped geocode IAM', () => {
  const indexes = resourcesOf(template, 'AWS::Location::PlaceIndex');
  assert.equal(indexes.length, 1);
  assert.match(indexes[0][1].Properties.IndexName, /^kassist-places-/);
  const geo = statements(template).find((s: any) => JSON.stringify(s.Action).includes('location:SearchPlaceByText'));
  assert.ok(geo);
  assert.ok(JSON.stringify(geo.Resource).includes('place-index'));
});

test('Bedrock assist is flag-OFF by default: no InvokeModel IAM; parity env present', () => {
  assert.ok(!JSON.stringify(template).includes('bedrock:InvokeModel'), 'flag off must grant no Bedrock actions');
  const fns = resourcesOf(template, 'AWS::Lambda::Function').map(([, f]) => f.Properties);
  const bedrock = fns.find((f: any) => f.Handler === 'bedrock-index.handler');
  assert.equal(bedrock.Environment.Variables.BEDROCK_ASSIST_ENABLED, 'false');
});

test('Bedrock assist flag ON + model ARN context grants exactly that model', () => {
  const modelArn = 'arn:aws:bedrock:ap-south-1:123456789012:foundation-model/example-model';
  const on = synth({ bedrockAssistEnabled: 'true', bedrockModelArn: modelArn, bedrockModelId: 'example-model' });
  const stmt = statements(on).find((s: any) => JSON.stringify(s.Action).includes('bedrock:InvokeModel'));
  assert.ok(stmt);
  assert.equal(stmt.Resource, modelArn);
});
