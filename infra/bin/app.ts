#!/usr/bin/env node
import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import { KassistAiStack } from '../lib/ai-stack';
import { KassistComputeStack } from '../lib/compute-stack';
import { KassistDataStack } from '../lib/data-stack';
import { KassistEventsStack } from '../lib/events-stack';
import { KassistIdentityStack } from '../lib/identity-stack';
import { KassistObservabilityStack } from '../lib/observability-stack';
import { KassistWorkflowsStack } from '../lib/workflows-stack';

// K-Assist CDK app (SDD §25/§29). Env-agnostic by default so `cdk synth` works
// locally with no AWS account; pin account/region only via CDK_DEFAULT_* env
// or --context at deploy time (manual step, T-AWS-01). Nothing deploys itself.
const app = new cdk.App();
const stage = app.node.tryGetContext('stage') ?? 'dev';
const region = app.node.tryGetContext('awsRegion') ?? process.env.CDK_DEFAULT_REGION;
const account = process.env.CDK_DEFAULT_ACCOUNT;
const env = account ? { account, region } : undefined;

const tags: { [key: string]: string } = { Project: 'k-assist', Stage: stage, ManagedBy: 'cdk' };

const data = new KassistDataStack(app, `KassistData-${stage}`, { env, description: 'K-Assist data foundation (KMS+S3+Aurora Serverless v2, T-AWS-04)' });
const identity = new KassistIdentityStack(app, `KassistIdentity-${stage}`, { env, description: 'K-Assist Cognito identity pools (T-AWS-03)' });
const events = new KassistEventsStack(app, `KassistEvents-${stage}`, { env, description: 'K-Assist event backbone catalogue (T-AWS-08)' });
// Production backend reuses the already-deployed prod pool from the dev
// identity stack (KassistIdentity-dev ProdBusinessPool) instead of minting
// a third pool: pass --context existingBusinessPoolArn=<pool-arn>.
// Imported reference = no cross-stack dependency, so
// KassistIdentity-prod is never deployed.
const existingPoolArn = app.node.tryGetContext('existingBusinessPoolArn') as string | undefined;
const businessPool = existingPoolArn
  ? cognito.UserPool.fromUserPoolArn(identity, 'ExistingBusinessPool', existingPoolArn)
  : identity.businessPool;

const compute = new KassistComputeStack(app, `KassistCompute-${stage}`, {
  env,
  description: 'K-Assist API chassis (API GW + WAF + Lambda layers, T-AWS-06)',
  businessPool,
  auroraCluster: data.auroraCluster,
});

const ai = new KassistAiStack(app, `KassistAi-${stage}`, {
  env,
  description: 'K-Assist AI/geo ports (Transcribe/Textract/Location/Bedrock-flag, T-AWS-09/10/14/17)',
  docsBucket: data.docsBucket,
  kmsKey: data.kmsKey,
  sttQueue: events.sttQueue,
  ocrFollowupQueue: events.ocrFollowupQueue,
});
const workflows = new KassistWorkflowsStack(app, `KassistWorkflows-${stage}`, {
  env,
  description: 'K-Assist Step Functions workflows (RegisterOcrWorkflow/OrderOrchestration, T-AWS-11)',
  auroraCluster: data.auroraCluster,
  docsBucket: data.docsBucket,
});
const observability = new KassistObservabilityStack(app, `KassistObservability-${stage}`, { env, description: 'K-Assist budgets + teardown reminder (T-AWS-16)' });

for (const stack of [data, identity, events, compute, ai, workflows, observability]) {
  for (const [k, v] of Object.entries(tags)) cdk.Tags.of(stack).add(k, v);
}
