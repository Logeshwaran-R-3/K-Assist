// T-AWS-04: synthesized-template tests for KassistDataStack (Aurora Serverless v2).
// Pins: KMS-encrypted cluster, scale-to-zero dev sizing, Data API enabled
// (connection decision), 7-day backup/PITR, generated master secret, no NAT
// gateway, retained resources, and the pre-existing KMS/S3 contract.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistDataStack } from '../lib/data-stack';

function synth(stage = 'dev'): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage }, outdir });
    const stack = new KassistDataStack(app, `KassistData-${stage}`);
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

const template = synth('dev');
const clusters = resourcesOf(template, 'AWS::RDS::DBCluster');
const [clusterId, cluster] = clusters[0] ?? [];
const props = cluster?.Properties ?? {};

test('exactly one Aurora PostgreSQL cluster, KMS-encrypted, Data API on', () => {
  assert.equal(clusters.length, 1);
  assert.match(props.Engine, /^aurora-postgresql/);
  assert.equal(props.DatabaseName, 'kassist');
  assert.equal(props.MasterUsername, 'kassist_admin');
  assert.equal(props.StorageEncrypted, true);
  assert.ok(props.KmsKeyId, 'cluster must use the stack KMS key');
  assert.equal(props.EnableHttpEndpoint, true, 'Data API (EnableHttpEndpoint) decision');
  assert.equal(props.BackupRetentionPeriod, 7);
  const secretIds = resourcesOf(template, 'AWS::SecretsManager::Secret').map(([id]) => id);
  assert.equal(secretIds.length, 1, 'generated master secret must exist');
  assert.ok(
    JSON.stringify(props.MasterUserPassword).includes(secretIds[0]),
    'master password must resolve from the generated secret (dynamic reference)',
  );
});

test('Serverless v2 sizing: dev scales to zero, prod keeps a floor + deletion protection', () => {
  const scaling = props.ServerlessV2ScalingConfiguration;
  assert.ok(scaling, 'ServerlessV2ScalingConfiguration must be set');
  assert.equal(scaling.MinCapacity, 0);
  // Dev ceiling bounded at 4 ACU while budget alarms are pending (OD-26).
  assert.equal(scaling.MaxCapacity, 4);
  assert.equal(props.DeletionProtection, false);
  assert.equal(cluster.DeletionPolicy, 'Retain');

  const prod = synth('prod');
  const [, prodCluster] = resourcesOf(prod, 'AWS::RDS::DBCluster')[0];
  assert.equal(prodCluster.Properties.ServerlessV2ScalingConfiguration.MinCapacity, 0.5);
  assert.equal(prodCluster.Properties.ServerlessV2ScalingConfiguration.MaxCapacity, 16);
  assert.equal(prodCluster.Properties.DeletionProtection, true);
});

test('writer instance is Serverless v2 and the VPC carries no NAT gateway', () => {
  const instances = resourcesOf(template, 'AWS::RDS::DBInstance');
  assert.equal(instances.length, 1);
  assert.match(instances[0][1].Properties.DBInstanceClass, /serverless/);
  assert.equal(resourcesOf(template, 'AWS::EC2::NatGateway').length, 0);
});

test('pre-existing KMS/S3 contract preserved; Aurora outputs added', () => {
  const keys = resourcesOf(template, 'AWS::KMS::Key');
  assert.equal(keys.length, 1);
  assert.deepEqual(props.KmsKeyId, { 'Fn::GetAtt': [keys[0][0], 'Arn'] });
  assert.equal(resourcesOf(template, 'AWS::S3::Bucket').length, 2, 'docs + access-logs buckets');
  assert.ok(clusterId);
  for (const output of ['DocsBucketName', 'KmsKeyId', 'AuroraClusterEndpoint', 'AuroraClusterIdentifier', 'DatabaseSecretArn']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});

test('T-AWS-05: buckets are private, KMS-encrypted (docs), access-logged, lifecycle-bound', () => {
  const buckets = resourcesOf(template, 'AWS::S3::Bucket');
  for (const [, b] of buckets) {
    const pab = b.Properties.PublicAccessBlockConfiguration;
    assert.equal(pab.BlockPublicAcls, true);
    assert.equal(pab.BlockPublicPolicy, true);
    assert.equal(pab.IgnorePublicAcls, true);
    assert.equal(pab.RestrictPublicBuckets, true);
  }
  const docs = buckets.map(([, b]) => b.Properties).find((p: any) => p.LoggingConfiguration);
  assert.ok(docs, 'docs bucket must have access logging configured');
  const sse = docs.BucketEncryption.ServerSideEncryptionConfiguration[0].ServerSideEncryptionByDefault;
  assert.equal(sse.SSEAlgorithm, 'aws:kms');
  const rules = docs.LifecycleConfiguration.Rules;
  const audioRule = rules.find((r: any) => r.Prefix === 'audio/');
  assert.equal(audioRule?.ExpirationInDays, 7);
  assert.ok(rules.some((r: any) => r.AbortIncompleteMultipartUpload?.DaysAfterInitiation === 1));
  const logRules = buckets.map(([, b]) => b.Properties).find((p: any) => !p.LoggingConfiguration).LifecycleConfiguration.Rules;
  assert.equal(logRules[0].ExpirationInDays, 90);
});

test('T-AWS-05: presign+validator Lambdas wired with prefix-scoped IAM (no wildcard resources)', () => {
  const fns = resourcesOf(template, 'AWS::Lambda::Function').map(([, f]) => f.Properties);
  const presign = fns.find((f: any) => f.Handler === 'index.handler');
  const validator = fns.find((f: any) => f.Handler === 'validator.handler');
  assert.ok(presign && validator, 'presign and validator functions must exist');
  assert.match(presign.Runtime, /^nodejs/);
  assert.equal(presign.Environment.Variables.UPLOAD_TTL_SECONDS, '900');
  assert.ok(presign.Environment.Variables.DOCS_BUCKET_NAME?.Ref, 'presign must target the docs bucket by ref');
  assert.ok(JSON.stringify(template).includes('"Value":"shops/"'), 'validator must observe shops/ uploads');
  assert.ok(JSON.stringify(template).includes('"Value":"audio/"'), 'validator must observe audio/ uploads');

  const policies = resourcesOf(template, 'AWS::IAM::Policy').map(([, p]) => p.Properties.PolicyDocument.Statement).flat();
  const putStmt = policies.find((s: any) => JSON.stringify(s.Action).includes('s3:PutObject'));
  assert.ok(putStmt, 'presign role must allow s3:PutObject');
  const resourcesJson = JSON.stringify(putStmt.Resource);
  for (const prefix of ['shops/*', 'audio/*', 'registers/*']) assert.ok(resourcesJson.includes(prefix), `missing scoped prefix ${prefix}`);
  const resourceList = Array.isArray(putStmt.Resource) ? putStmt.Resource : [putStmt.Resource];
  assert.ok(!resourceList.some((r: any) => r === '*'), 'no wildcard-only resource may be granted');
  for (const output of ['AccessLogsBucketName', 'PresignFunctionName', 'UploadValidatorFunctionName']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});
