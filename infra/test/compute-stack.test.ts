// T-AWS-06: synthesized-template tests for KassistComputeStack (API chassis).
// Pins: single Business Cognito authorizer (no Admin), WAF managed rules +
// stage association, throttled stage, chassis layer, per-function scoped
// Data API IAM, and the GET /me + GET /health + POST /shops/verification
// vertical slice. Cross-stack refs (pool/cluster/secret) come from the
// Identity/Data stacks in the same app, as in bin/app.ts.
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistComputeStack } from '../lib/compute-stack';
import { KassistDataStack } from '../lib/data-stack';
import { KassistIdentityStack } from '../lib/identity-stack';

function synth(): any {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev' }, outdir });
    const data = new KassistDataStack(app, 'KassistData-dev');
    const identity = new KassistIdentityStack(app, 'KassistIdentity-dev');
    const compute = new KassistComputeStack(app, 'KassistCompute-dev', {
      businessPool: identity.businessPool,
      auroraCluster: data.auroraCluster,
    });
    return Template.fromStack(compute).toJSON();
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

function methodFor(pathPart: string, httpMethod: string): any {
  const resource = resourcesOf(template, 'AWS::ApiGateway::Resource')
    .find(([, r]) => r.Properties.PathPart === pathPart);
  assert.ok(resource, `resource ${pathPart} missing`);
  const method = resourcesOf(template, 'AWS::ApiGateway::Method')
    .find(([, m]) => m.Properties.HttpMethod === httpMethod
      && JSON.stringify(m.Properties.ResourceId) === JSON.stringify({ Ref: resource![0] }));
  assert.ok(method, `${httpMethod} /${pathPart} missing`);
  return method[1].Properties;
}

test('exactly one Cognito authorizer (Business pool); no Admin authorizer', () => {
  const authorizers = resourcesOf(template, 'AWS::ApiGateway::Authorizer');
  assert.equal(authorizers.length, 1);
  assert.equal(authorizers[0][1].Properties.Type, 'COGNITO_USER_POOLS');
  assert.ok(JSON.stringify(authorizers[0][1].Properties.ProviderARNs).includes('Fn::ImportValue'),
    'pool ARN must arrive as a cross-stack import from Identity');
  assert.ok(!JSON.stringify(template).includes('AdminAuthorizer'));
});

test('vertical slice: /me + /shops/verification authorized, /health public', () => {
  assert.equal(methodFor('me', 'GET').AuthorizationType, 'COGNITO_USER_POOLS');
  assert.equal(methodFor('verification', 'POST').AuthorizationType, 'COGNITO_USER_POOLS');
  const health = methodFor('health', 'GET');
  assert.ok(!health.AuthorizationType || health.AuthorizationType === 'NONE');
});

test('CORS preflight: unauthenticated OPTIONS on every resource (WebView fix)', () => {
  // Regression: without these, the Android WebView fetch failed with
  // "Failed to fetch" (preflight hit the Cognito authorizer -> 401).
  const options = resourcesOf(template, 'AWS::ApiGateway::Method')
    .filter(([, m]) => m.Properties.HttpMethod === 'OPTIONS');
  assert.ok(options.length >= 4, `expected preflight on root/health/me/shops/proxy, got ${options.length}`);
  for (const [, m] of options) {
    const at = m.Properties.AuthorizationType;
    assert.ok(!at || at === 'NONE', 'preflight must not require the Cognito authorizer');
  }
  const serialized = JSON.stringify(template);
  assert.ok(serialized.includes('Access-Control-Allow-Origin'), 'preflight integration must answer ACAO');
  assert.ok(serialized.includes('Access-Control-Allow-Headers'), 'preflight integration must answer ACAH');
});

test('UNAUTHORIZED gateway response carries CORS headers (authorizer 401s bypass Lambda)', () => {
  const gw = resourcesOf(template, 'AWS::ApiGateway::GatewayResponse')
    .map(([, r]) => r.Properties).find((g: any) => g.ResponseType === 'UNAUTHORIZED');
  assert.ok(gw, 'UNAUTHORIZED gateway response missing');
  assert.ok(JSON.stringify(gw.ResponseParameters).includes('Access-Control-Allow-Origin'));
});

test('stage throttling is configured', () => {
  const stages = resourcesOf(template, 'AWS::ApiGateway::Stage');
  assert.equal(stages.length, 1);
  assert.equal(stages[0][1].Properties.StageName, 'dev');
  const settings = JSON.stringify(stages[0][1].Properties);
  assert.ok(settings.includes('ThrottlingBurstLimit'), 'burst limit must be set');
  assert.ok(settings.includes('ThrottlingRateLimit'), 'rate limit must be set');
});

test('WAF WebACL with AWS managed rules is associated to the stage', () => {
  const acls = resourcesOf(template, 'AWS::WAFv2::WebACL');
  assert.equal(acls.length, 1);
  assert.equal(acls[0][1].Properties.Scope, 'REGIONAL');
  const ruleNames = (acls[0][1].Properties.Rules ?? []).map((r: any) => r.Statement?.ManagedRuleGroupStatement?.Name);
  assert.ok(ruleNames.includes('AWSManagedRulesCommonRuleSet'));
  assert.ok(ruleNames.includes('AWSManagedRulesSQLiRuleSet'));
  assert.ok(ruleNames.includes('AWSManagedRulesKnownBadInputsRuleSet'));
  assert.equal(resourcesOf(template, 'AWS::WAFv2::WebACLAssociation').length, 1);
});

test('chassis layer + API handler Lambda with scoped Data API IAM (no wildcards)', () => {
  const layers = resourcesOf(template, 'AWS::Lambda::LayerVersion');
  assert.equal(layers.length, 1);
  assert.equal(layers[0][1].Properties.LayerName, 'kassist-chassis-dev');

  const fns = resourcesOf(template, 'AWS::Lambda::Function').map(([, f]) => f.Properties);
  const api = fns.find((f: any) => f.Handler === 'src/lambda.handler');
  assert.ok(api, 'API handler src/lambda.handler must exist (file lives under src/ in the asset)');
  assert.match(api.Runtime, /^nodejs22/);
  assert.ok(api.Layers?.length >= 1, 'handler must attach the chassis layer');
  // Batch 1 env contract: both ARNs select Aurora repositories; absent
  // would silently fall back to in-memory stores in production paths.
  const envVars = api.Environment?.Variables ?? {};
  assert.ok(envVars.AURORA_SECRET_ARN, 'AURORA_SECRET_ARN must be wired from the cluster secret');
  assert.ok(envVars.AURORA_RESOURCE_ARN, 'AURORA_RESOURCE_ARN must be wired from the cluster ARN');
  assert.equal(envVars.AURORA_DB_NAME, 'kassist');
  assert.equal(api.Timeout, 29, 'timeout must cover Data API + Serverless v2 resume headroom');

  const statements = resourcesOf(template, 'AWS::IAM::Policy')
    .map(([, p]) => p.Properties.PolicyDocument.Statement).flat();
  const dataApi = statements.find((s: any) => JSON.stringify(s.Action).includes('rds-data:ExecuteStatement'));
  assert.ok(dataApi, 'scoped Data API statement must exist');
  assert.ok(JSON.stringify(dataApi.Resource).includes('Fn::ImportValue'), 'cluster ARN must be a cross-stack import');
  // Resource "*" is allowed only for X-Ray ingestion (no resource-level
  // permissions in AWS; allowlisted centrally in iam-audit.test.ts).
  const XRAY_WILDCARD_ACTIONS = new Set(['xray:PutTraceSegments', 'xray:PutTelemetryRecords']);
  for (const s of statements) {
    const resources = Array.isArray(s.Resource) ? s.Resource : [s.Resource];
    if (!resources.includes('*')) continue;
    const actions = Array.isArray(s.Action) ? s.Action : [s.Action];
    assert.ok(actions.every((a: string) => XRAY_WILDCARD_ACTIONS.has(a)), `unexpected wildcard grant: ${JSON.stringify(actions)}`);
  }

  for (const output of ['ApiUrl', 'ApiHandlerFunctionName', 'ChassisLayerArn']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});
