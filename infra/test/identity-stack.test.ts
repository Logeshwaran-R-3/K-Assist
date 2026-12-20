// T-AWS-03 (revised): synthesized-template tests for KassistIdentityStack.
//
// Pins the direct End User Messaging SMS configuration: Business pool uses
// EumsSms (no SNS caller), one dedicated role scoped to the registered
// origination identity, no Admin pool/login exists, and the pre-existing
// Business pool / client / group contracts are preserved. DLT values (origination identity
// ARN, Entity ID, Template ID) must be deploy-time CloudFormation parameters
// with no defaults — fabricated here would be a defect, so tests assert the
// parameters exist and carry no Default.
//
// Run: npm --prefix infra test
import { test } from 'node:test';
import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { KassistIdentityStack } from '../lib/identity-stack';

function synth(): any {
  // Explicit outdir inside the workspace: CDK otherwise mkdtemps under the
  // OS temp dir, which restricted sandboxes may not allow.
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev' }, outdir });
    const stack = new KassistIdentityStack(app, 'KassistIdentity-dev');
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

function poolByName(template: any, name: string): [string, any] {
  const found = resourcesOf(template, 'AWS::Cognito::UserPool').find(
    ([, r]) => r.Properties?.UserPoolName === name,
  );
  assert.ok(found, `user pool ${name} not found`);
  return found!;
}

test('demoAuth variant (Batch 3, dev only): no EUM params/role/SmsConfiguration, password flow on', () => {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev', demoAuth: 'true' }, outdir });
    const stack = new KassistIdentityStack(app, 'KassistIdentity-dev');
    const demoTemplate: any = Template.fromStack(stack).toJSON();
    const [, demoPool] = poolByName(demoTemplate, 'kassist-business');
    assert.equal(demoPool.Properties.SmsConfiguration, undefined, 'demo pool must carry no SmsConfiguration (no SMS path at all)');
    assert.equal(demoPool.Properties.MfaConfiguration, 'OFF');
    const paramNames = Object.keys(demoTemplate.Parameters ?? {});
    for (const banned of ['EumsOriginationIdentityArn', 'EumsInEntityId', 'EumsInTemplateId']) {
      assert.ok(!paramNames.includes(banned), `${banned} must not be declared in demo-auth mode`);
    }
    assert.equal(resourcesOf(demoTemplate, 'AWS::IAM::Role').length, 0, 'no EUM SMS role in demo-auth mode');
    const demoClient = resourcesOf(demoTemplate, 'AWS::Cognito::UserPoolClient')[0][1];
    assert.ok((demoClient.Properties.ExplicitAuthFlows ?? []).includes('ALLOW_USER_PASSWORD_AUTH'), 'demo client allows USER_PASSWORD_AUTH');
    assert.equal(demoTemplate.Outputs?.DemoAuthMode?.Value, 'true');
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
});

const template = synth();
const [businessPoolId, businessPool] = poolByName(template, 'kassist-business');
const businessProps = businessPool.Properties;

test('Business pool uses direct EUM SMS (EumsSms) with no SNS caller', () => {
  const sms = businessProps.SmsConfiguration;
  assert.ok(sms, 'Business pool must have SmsConfiguration');
  assert.equal(sms.SnsCallerArn, undefined, 'SNS caller must not be set');
  assert.equal(sms.SnsRegion, undefined, 'SNS region must not be set');
  const eums = sms.EumsSms;
  assert.ok(eums, 'EumsSms block must be present');
  for (const key of ['CallerArn', 'ExternalId', 'OriginationIdentity', 'InEntityId', 'InTemplateId', 'Region']) {
    assert.ok(eums[key] !== undefined, `EumsSms.${key} must be set`);
  }
});

test('DLT/origination values are deploy-time parameters with no fabricated defaults', () => {
  const eums = businessProps.SmsConfiguration.EumsSms;
  const refs = {
    OriginationIdentity: eums.OriginationIdentity?.Ref,
    InEntityId: eums.InEntityId?.Ref,
    InTemplateId: eums.InTemplateId?.Ref,
  };
  for (const [field, ref] of Object.entries(refs)) {
    assert.ok(ref, `EumsSms.${field} must reference a CloudFormation parameter`);
    const param = template.Parameters?.[ref];
    assert.ok(param, `parameter ${ref} must exist in the template`);
    assert.equal(param.Type, 'String');
    assert.equal(param.Default, undefined, `parameter ${ref} must not carry a fabricated default`);
    assert.ok(param.Description?.length > 0, `parameter ${ref} must be documented`);
  }
  assert.notEqual(refs.OriginationIdentity, refs.InEntityId);
  assert.notEqual(refs.InEntityId, refs.InTemplateId);
});

test('exactly one dedicated SMS role, scoped to the origination identity ARN', () => {
  const roles = resourcesOf(template, 'AWS::IAM::Role');
  assert.equal(roles.length, 1, 'only the Business EUM SMS role may exist');
  const [, role] = roles[0];
  assert.equal(role.Properties.RoleName, 'kassist-business-eums-sms-dev');

  const eums = businessProps.SmsConfiguration.EumsSms;
  const callerArnJson = JSON.stringify(eums.CallerArn);
  assert.ok(
    callerArnJson.includes('kassist-business-eums-sms-dev'),
    'CallerArn must name the dedicated role',
  );
  assert.ok(
    !callerArnJson.includes(roles[0][0]),
    'CallerArn must not GetAtt the role (avoids a pool<->role dependency cycle)',
  );

  const policies = role.Properties.Policies ?? [];
  assert.equal(policies.length, 1);
  const statements = policies[0].PolicyDocument.Statement;
  assert.equal(statements.length, 1);
  // CDK renders single-element Action/Resource values as scalars.
  const asArray = (v: any) => (Array.isArray(v) ? v : [v]);
  assert.deepEqual(asArray(statements[0].Action), ['sms-voice:SendTextMessage']);
  assert.deepEqual(asArray(statements[0].Resource), [{ Ref: eums.OriginationIdentity.Ref }]);
});

test('SMS role trust pins ExternalId, SourceAccount and the exact Business pool ARN', () => {
  const roles = resourcesOf(template, 'AWS::IAM::Role');
  const [, role] = roles[0];
  const stmt = role.Properties.AssumeRolePolicyDocument.Statement[0];
  assert.equal(stmt.Effect, 'Allow');
  assert.equal(stmt.Action, 'sts:AssumeRole');
  assert.equal(stmt.Principal.Service, 'cognito-idp.amazonaws.com');

  const eums = businessProps.SmsConfiguration.EumsSms;
  assert.equal(stmt.Condition.StringEquals['sts:ExternalId'], eums.ExternalId);
  assert.ok(eums.ExternalId.length > 0);
  assert.deepEqual(stmt.Condition.StringEquals['aws:SourceAccount'], { Ref: 'AWS::AccountId' });
  assert.deepEqual(stmt.Condition.ArnLike['aws:SourceArn'], {
    'Fn::GetAtt': [businessPoolId, 'Arn'],
  });
});

test('no SNS SMS wiring remains anywhere in the template', () => {
  const json = JSON.stringify(template);
  assert.ok(!json.includes('"SnsCallerArn"'), 'no SnsCallerArn may remain');
  assert.ok(!json.includes('sns:Publish'), 'no sns:Publish grant may remain');
  assert.ok(!json.includes('"sns-publish"'), 'no legacy sns-publish policy may remain');
});

test('no Admin pool or login remains (Business pool only)', () => {
  const pools = resourcesOf(template, 'AWS::Cognito::UserPool');
  assert.equal(pools.length, 1);
  const json = JSON.stringify(template);
  assert.ok(!json.includes('kassist-admin'));
  assert.ok(!json.includes('SOFTWARE_TOKEN_MFA'));
  assert.equal(template.Outputs?.AdminUserPoolId, undefined);
  assert.equal(template.Outputs?.AdminConsoleClientId, undefined);
});

test('Business pool contract is preserved (phone OTP pool, pre-revision shape)', () => {
  assert.deepEqual(businessProps.UsernameAttributes, ['phone_number']);
  assert.deepEqual(businessProps.AutoVerifiedAttributes, ['phone_number']);
  assert.equal(businessProps.MfaConfiguration, 'OPTIONAL');
  assert.deepEqual(businessProps.EnabledMfas, ['SMS_MFA']);
  assert.equal(businessProps.AdminCreateUserConfig.AllowAdminCreateUserOnly, false);
  assert.equal(businessProps.DeletionProtection, 'ACTIVE');
  assert.equal(businessProps.SmsVerificationMessage, 'The verification code to your new account is {####}');
  assert.equal(
    businessProps.VerificationMessageTemplate.SmsMessage,
    'The verification code to your new account is {####}',
  );
  const schemaNames = (businessProps.Schema ?? []).map((s: any) => s.Name).sort();
  assert.deepEqual(schemaNames, ['account_type', 'primary_shop_id']);
  assert.equal(businessPool.DeletionPolicy, 'Retain');
});

test('clients, groups and outputs are preserved (Business only)', () => {
  const clients = resourcesOf(template, 'AWS::Cognito::UserPoolClient').map(([, r]) => r.Properties);
  assert.equal(clients.length, 1);
  const businessClient = clients.find((c: any) => c.ClientName === 'kassist-business-mobile');
  assert.ok(businessClient);
  assert.ok(businessClient.ExplicitAuthFlows.includes('ALLOW_USER_AUTH'));
  assert.ok(businessClient.ExplicitAuthFlows.includes('ALLOW_USER_SRP_AUTH'));
  assert.equal(businessClient.RefreshTokenValidity, 43200);
  assert.equal(businessClient.AccessTokenValidity, 60);

  const groupNames = resourcesOf(template, 'AWS::Cognito::UserPoolGroup')
    .map(([, r]) => r.Properties.GroupName)
    .sort();
  assert.deepEqual(groupNames, ['retailers', 'staff', 'suppliers']);

  for (const output of ['BusinessUserPoolId', 'BusinessMobileClientId']) {
    assert.ok(template.Outputs?.[output], `output ${output} must exist`);
  }
});

test('prodPool variant: second demo-mode pool + client with password flow, no SMS config; dev pool untouched', () => {
  const outdir = fs.mkdtempSync(path.join(__dirname, '.tmp-cdk-out-'));
  try {
    const app = new cdk.App({ context: { stage: 'dev', demoAuth: 'true', prodPool: 'true' }, outdir });
    const stack = new KassistIdentityStack(app, 'KassistIdentity-dev');
    const t: any = Template.fromStack(stack).toJSON();
    const [, prodPool] = poolByName(t, 'kassist-business-prod');
    assert.equal(prodPool.Properties.SmsConfiguration, undefined, 'prod demo pool must carry no SmsConfiguration (no SMS path)');
    assert.equal(prodPool.Properties.MfaConfiguration, 'OFF');
    const clients = resourcesOf(t, 'AWS::Cognito::UserPoolClient').map(([, r]) => r.Properties);
    const prodClient = clients.find((c: any) => c.ClientName === 'kassist-business-prod-mobile');
    assert.ok(prodClient, 'prod mobile client must exist');
    assert.ok(prodClient.ExplicitAuthFlows.includes('ALLOW_USER_PASSWORD_AUTH'), 'demo sign-in behind the OTP screen needs USER_PASSWORD_AUTH');
    assert.notEqual(prodClient.GenerateSecret, true, 'mobile client must be public (no secret)');
    for (const output of ['ProdUserPoolId', 'ProdMobileClientId', 'BusinessUserPoolId', 'BusinessMobileClientId']) {
      assert.ok(t.Outputs?.[output], `output ${output} must exist with prodPool on`);
    }
    const groupNames = resourcesOf(t, 'AWS::Cognito::UserPoolGroup')
      .map(([, r]) => r.Properties.GroupName)
      .sort();
    assert.deepEqual(groupNames, ['retailers', 'retailers', 'staff', 'staff', 'suppliers', 'suppliers']);
  } finally {
    fs.rmSync(outdir, { recursive: true, force: true });
  }
});
