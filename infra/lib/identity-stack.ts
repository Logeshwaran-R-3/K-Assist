import * as cdk from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import { Construct } from 'constructs';

// IdentityStack (SDD D-AUTH-01 / FR-AWS-001, T-AWS-03): Cognito pools for OTP identity.
// Business verification (GSTIN/shop) is NOT Cognito — it stays a Lambda/Admin
// workflow. Cognito proves mobile-number control only (BR-11); group/attribute
// claims are coarse hints — Lambda re-checks Aurora memberships on every call.
// Business SMS goes direct via AWS End User Messaging SMS (EumsSms, L1 escape
// hatch below; the L2 UserPool only models the legacy SNS path). The India
// origination identity ARN and DLT Entity/Template IDs are deploy-time
// CloudFormation parameters with no defaults — they come from TRAI DLT +
// EUM SMS Sender ID registration (see infra/docs/cognito-client-config.md)
// and are never fabricated here. There is no Admin pool/login any more:
// the only Cognito pool is Business (mobile OTP); shop verification is
// automatic (GSTIN test registry / photo+name+location — see
// services/api/src/verification.mjs), and the ops console is an
// unauthenticated local demo shell.
export class KassistIdentityStack extends cdk.Stack {
  public readonly businessPool: cognito.UserPool;
  public readonly businessEumsSmsRole?: iam.Role;
  public readonly businessMobileClient: cognito.UserPoolClient;
  public readonly retailerGroup: cognito.UserPoolGroup;
  public readonly supplierGroup: cognito.UserPoolGroup;
  public readonly staffGroup: cognito.UserPoolGroup;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // Batch 3 development-only demo auth (--context demoAuth=true): deploys
    // the same pool/groups/client WITHOUT the EUM SMS block, so no
    // DLT/EUMS registration values are needed and no SMS is ever sent.
    // Demo users are seeded by an operator script and sign in with
    // USER_PASSWORD_AUTH behind the app's demo OTP (123456) screen.
    // This mode must never be used outside dev: it is opt-in per deploy
    // context and the default (absent flag) is the real EUM SMS path.
    const demoAuthRaw = this.node.tryGetContext('demoAuth');
    const demoAuth = demoAuthRaw === true || demoAuthRaw === 'true';

    this.businessPool = new cognito.UserPool(this, 'BusinessPool', {
      userPoolName: 'kassist-business',
      selfSignUpEnabled: true,
      signInAliases: { phone: true },
      mfa: demoAuth ? cognito.Mfa.OFF : cognito.Mfa.OPTIONAL,
      ...(!demoAuth ? { mfaSecondFactor: { sms: true, otp: false } } : {}),
      // Suppress the L2-generated legacy SNS smsRole; SmsConfiguration is set
      // via the CfnUserPool escape hatch below (EumsSms direct path).
      enableSmsRole: false,
      passwordPolicy: { minLength: 8, requireSymbols: false },
      accountRecovery: demoAuth ? cognito.AccountRecovery.EMAIL_ONLY : cognito.AccountRecovery.PHONE_AND_EMAIL,
      // Phone auto-verify needs an SMS configuration — absent in demo mode.
      autoVerify: demoAuth ? {} : { phone: true },
      deletionProtection: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      customAttributes: {
        account_type: new cognito.StringAttribute({ mutable: true, minLen: 1, maxLen: 16 }),
        primary_shop_id: new cognito.StringAttribute({ mutable: true, maxLen: 64 }),
      },
    });

    // Mobile client: passwordless phone OTP via choice-based auth (SIGNIN_WITH_OTP
    // preference chosen client-side; SRP kept for password fallback flows).
    // Demo-auth variant additionally allows USER_PASSWORD_AUTH (seeded demo
    // users behind the app's demo OTP screen; dev only).
    this.businessMobileClient = this.businessPool.addClient('BusinessMobileClient', {
      userPoolClientName: 'kassist-business-mobile',
      authFlows: { user: true, userSrp: true, ...(demoAuth ? { userPassword: true } : {}) },
      accessTokenValidity: cdk.Duration.minutes(60),
      idTokenValidity: cdk.Duration.minutes(60),
      refreshTokenValidity: cdk.Duration.days(30),
    });
    // No OAuth grants on this client (token flows only). L2 defaults would
    // enable the authorization-code grant; Cognito rejects a client that
    // declares OAuth scopes/flows incompletely, so clear both lists via
    // the L1 escape hatch (verified live in Batch 3).
    const businessClientCfn = this.businessMobileClient.node.defaultChild as cognito.CfnUserPoolClient;
    businessClientCfn.allowedOAuthFlowsUserPoolClient = false;
    businessClientCfn.allowedOAuthFlows = undefined;
    businessClientCfn.allowedOAuthScopes = undefined;
    businessClientCfn.callbackUrLs = undefined;

    this.retailerGroup = new cognito.UserPoolGroup(this, 'RetailerGroup', {
      userPool: this.businessPool, groupName: 'retailers', precedence: 10,
      description: 'Retailer (shopkeeper) accounts — coarse hint only; Aurora memberships authorise',
    });
    this.supplierGroup = new cognito.UserPoolGroup(this, 'SupplierGroup', {
      userPool: this.businessPool, groupName: 'suppliers', precedence: 20,
      description: 'Supplier/wholesaler accounts — coarse hint only',
    });
    this.staffGroup = new cognito.UserPoolGroup(this, 'StaffGroup', {
      userPool: this.businessPool, groupName: 'staff', precedence: 30,
      description: 'Store staff accounts — shop permissions live in Aurora shop_memberships',
    });

    // --- Business SMS: AWS End User Messaging SMS direct (T-AWS-03 revision) ---
    // Values come from TRAI DLT + EUM SMS Sender ID registration and are
    // supplied as stack parameters at deploy time. No defaults: inventing an
    // Entity ID, Template ID or Sender ID ARN here would silently break (or
    // misroute) Indian OTP delivery. Skipped entirely in demo-auth mode:
    // no parameters are declared, so nothing fabricates a registration.
    if (!demoAuth) {
    const eumsOriginationIdentityArn = new cdk.CfnParameter(this, 'EumsOriginationIdentityArn', {
      type: 'String',
      description: 'ARN of the registered AWS End User Messaging SMS origination identity for India (DLT-registered Sender ID, arn:<partition>:sms-voice:<region>:<account>:sender-id/<senderId>/IN) in this stack Region. From the EUM SMS Sender ID registration after TRAI DLT registration — never invent a value.',
    });
    const eumsInEntityId = new cdk.CfnParameter(this, 'EumsInEntityId', {
      type: 'String',
      description: 'India DLT principal entity (PE) ID from TRAI DLT portal registration for this organisation. Required for SMS to recipients in India on local routes.',
    });
    const eumsInTemplateId = new cdk.CfnParameter(this, 'EumsInTemplateId', {
      type: 'String',
      description: 'India DLT template ID from TRAI DLT portal registration. Cognito message bodies must match the registered template exactly (case-sensitive) or carriers reject the SMS.',
    });

    const stage = this.node.tryGetContext('stage') ?? 'dev';
    const businessEumsSmsRoleName = `kassist-business-eums-sms-${stage}`;
    const businessEumsExternalId = cdk.Names.uniqueId(this.businessPool);

    // Dedicated role Cognito assumes to call sms-voice:SendTextMessage.
    // Trust is pinned to this account, this exact pool ARN, and the ExternalId
    // (confused-deputy protection on both). Permission is scoped to the one
    // registered origination identity supplied above — never "*".
    this.businessEumsSmsRole = new iam.Role(this, 'BusinessEumsSmsRole', {
      roleName: businessEumsSmsRoleName,
      description: 'Assumed by Amazon Cognito (Business pool) to send SMS via AWS End User Messaging SMS direct. Scoped to the registered India origination identity.',
      assumedBy: new iam.ServicePrincipal('cognito-idp.amazonaws.com', {
        conditions: {
          StringEquals: {
            'sts:ExternalId': businessEumsExternalId,
            'aws:SourceAccount': this.account,
          },
          ArnLike: {
            'aws:SourceArn': this.businessPool.userPoolArn,
          },
        },
      }),
      inlinePolicies: {
        'eums-send-text-message': new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: ['sms-voice:SendTextMessage'],
              resources: [eumsOriginationIdentityArn.valueAsString],
            }),
          ],
        }),
      },
    });

    // L1 escape hatch: the L2 UserPool construct only models the legacy SNS
    // SmsConfiguration (SnsCallerArn). Set EumsSms on the CfnUserPool instead;
    // the two configurations are mutually exclusive in Cognito.
    // CallerArn is built from the role's fixed name rather than a GetAtt on
    // the role: the role trust already references the pool ARN, so a GetAtt
    // back from the pool would create a CloudFormation dependency cycle.
    const businessPoolCfn = this.businessPool.node.defaultChild as cognito.CfnUserPool;
    businessPoolCfn.smsConfiguration = {
      eumsSms: {
        callerArn: this.formatArn({
          service: 'iam', resource: 'role', resourceName: businessEumsSmsRoleName, region: '',
        }),
        externalId: businessEumsExternalId,
        originationIdentity: eumsOriginationIdentityArn.valueAsString,
        inEntityId: eumsInEntityId.valueAsString,
        inTemplateId: eumsInTemplateId.valueAsString,
        region: this.region,
      },
    };
    }

    // --- Production pool, demo-auth variant (no SMS) ---
    // Separate pool/client for signed release builds: production app
    // installs authenticate here while dev keeps the original pool above.
    // Identical demo settings (USER_PASSWORD_AUTH behind the demo OTP
    // screen, seeded demo users, no SMS configuration at all). Opt-in:
    //   --context prodPool=true  (always deploy with --context demoAuth=true
    //   exactly as the dev stack was deployed, so the dev pool is untouched)
    // Real SMS OTP remains the EUM path in the block above once the
    // operator-supplied DLT/EUMS values exist.
    const prodPoolRaw = this.node.tryGetContext('prodPool');
    const prodPool = prodPoolRaw === true || prodPoolRaw === 'true';
    if (prodPool) {
      const prodBusinessPool = new cognito.UserPool(this, 'ProdBusinessPool', {
        userPoolName: 'kassist-business-prod',
        selfSignUpEnabled: true,
        signInAliases: { phone: true },
        mfa: cognito.Mfa.OFF,
        enableSmsRole: false,
        passwordPolicy: { minLength: 8, requireSymbols: false },
        accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
        autoVerify: {},
        deletionProtection: true,
        removalPolicy: cdk.RemovalPolicy.RETAIN,
        customAttributes: {
          account_type: new cognito.StringAttribute({ mutable: true, minLen: 1, maxLen: 16 }),
          primary_shop_id: new cognito.StringAttribute({ mutable: true, maxLen: 64 }),
        },
      });
      const prodMobileClient = prodBusinessPool.addClient('ProdMobileClient', {
        userPoolClientName: 'kassist-business-prod-mobile',
        authFlows: { user: true, userSrp: true, userPassword: true },
        accessTokenValidity: cdk.Duration.minutes(60),
        idTokenValidity: cdk.Duration.minutes(60),
        refreshTokenValidity: cdk.Duration.days(30),
      });
      const prodClientCfn = prodMobileClient.node.defaultChild as cognito.CfnUserPoolClient;
      prodClientCfn.allowedOAuthFlowsUserPoolClient = false;
      prodClientCfn.allowedOAuthFlows = undefined;
      prodClientCfn.allowedOAuthScopes = undefined;
      prodClientCfn.callbackUrLs = undefined;
      new cognito.UserPoolGroup(this, 'ProdRetailerGroup', {
        userPool: prodBusinessPool, groupName: 'retailers', precedence: 10,
        description: 'Retailer (shopkeeper) accounts — coarse hint only; Aurora memberships authorise',
      });
      new cognito.UserPoolGroup(this, 'ProdSupplierGroup', {
        userPool: prodBusinessPool, groupName: 'suppliers', precedence: 20,
        description: 'Supplier/wholesaler accounts — coarse hint only',
      });
      new cognito.UserPoolGroup(this, 'ProdStaffGroup', {
        userPool: prodBusinessPool, groupName: 'staff', precedence: 30,
        description: 'Store staff accounts — shop permissions live in Aurora shop_memberships',
      });
      new cdk.CfnOutput(this, 'ProdUserPoolId', { value: prodBusinessPool.userPoolId });
      new cdk.CfnOutput(this, 'ProdUserPoolArn', { value: prodBusinessPool.userPoolArn });
      new cdk.CfnOutput(this, 'ProdMobileClientId', { value: prodMobileClient.userPoolClientId });
    }

    new cdk.CfnOutput(this, 'BusinessUserPoolId', { value: this.businessPool.userPoolId });
    new cdk.CfnOutput(this, 'BusinessUserPoolArn', { value: this.businessPool.userPoolArn });
    if (this.businessEumsSmsRole) {
      new cdk.CfnOutput(this, 'BusinessEumsSmsRoleArn', { value: this.businessEumsSmsRole.roleArn });
    }
    new cdk.CfnOutput(this, 'BusinessMobileClientId', { value: this.businessMobileClient.userPoolClientId });
    new cdk.CfnOutput(this, 'DemoAuthMode', { value: demoAuth ? 'true' : 'false' });
  }
}
