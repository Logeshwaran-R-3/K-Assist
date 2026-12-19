import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as apig from 'aws-cdk-lib/aws-apigateway';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as wafv2 from 'aws-cdk-lib/aws-wafv2';
import { Construct } from 'constructs';

// ComputeStack (SDD §9/§10, T-AWS-06 chassis): API Gateway + WAF + Lambda
// core over shared layers. Vertical slice: GET /health (public),
// GET /me + POST /shops/verification (single Business Cognito authorizer —
// no Admin authorizer exists). Per-function IAM is scoped to the Aurora
// Data API cluster + DB secret ARNs (cross-stack refs from Data/Identity).
// Function code is the framework-free services/api core (lambda.mjs
// adapter); stores are in-memory skeleton until domain Lambdas swap to
// Aurora (T-AWS-04 stores already provisioned).
export interface KassistComputeStackProps extends cdk.StackProps {
  readonly businessPool: cognito.IUserPool;
  readonly auroraCluster: rds.DatabaseCluster;
}

export class KassistComputeStack extends cdk.Stack {
  public readonly api: apig.RestApi;
  public readonly apiHandler: lambda.Function;
  public readonly chassisLayer: lambda.LayerVersion;
  public readonly webAcl: wafv2.CfnWebACL;

  constructor(scope: Construct, id: string, props: KassistComputeStackProps) {
    super(scope, id, props);

    const stage = this.node.tryGetContext('stage') ?? 'dev';
    const apiSrcDir = path.join(__dirname, '..', '..', 'services', 'api');

    // Shared chassis layer (authz guards; canonical kassist-chassis module).
    this.chassisLayer = new lambda.LayerVersion(this, 'ChassisLayer', {
      layerVersionName: `kassist-chassis-${stage}`,
      description: 'Shared authz/idempotency-clean chassis guards (SDD §10, T-AWS-06)',
      compatibleRuntimes: [lambda.Runtime.NODEJS_22_X],
      code: lambda.Code.fromAsset(path.join(apiSrcDir, 'layer')),
    });

    this.apiHandler = new lambda.Function(this, 'ApiHandler', {
      runtime: lambda.Runtime.NODEJS_22_X,
      // Handler lives at services/api/src/lambda.mjs inside the asset root.
      handler: 'src/lambda.handler',
      code: lambda.Code.fromAsset(apiSrcDir, { exclude: ['test'] }),
      layers: [this.chassisLayer],
      tracing: lambda.Tracing.ACTIVE,
      // 29s: Data API round-trips plus Serverless v2 resume-from-zero headroom
      // (API GW REST integration ceiling is 29s).
      timeout: cdk.Duration.seconds(29),
      memorySize: 256,
      // Aurora Data API wiring (Batch 1 env contract, aurora-client.mjs):
      // both ARNs present selects the Aurora repositories; absent would
      // silently select in-memory repositories — never deploy without these.
      environment: {
        AURORA_SECRET_ARN: props.auroraCluster.secret!.secretArn,
        AURORA_RESOURCE_ARN: props.auroraCluster.clusterArn,
        AURORA_DB_NAME: 'kassist',
      },
      description: 'K-Assist API core handler (framework-free core + Lambda adapter)',
    });

    // Per-function least privilege: Data API execution against this cluster
    // only + read of its generated master secret only. No wildcard resources.
    const clusterArn = props.auroraCluster.clusterArn;
    const secretArn = props.auroraCluster.secret!.secretArn;
    this.apiHandler.addToRolePolicy(new iam.PolicyStatement({
      sid: 'AuroraDataApiThisClusterOnly',
      actions: [
        'rds-data:ExecuteStatement',
        'rds-data:BatchExecuteStatement',
        'rds-data:BeginTransaction',
        'rds-data:CommitTransaction',
        'rds-data:RollbackTransaction',
      ],
      resources: [clusterArn],
    }));
    this.apiHandler.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ReadDbMasterSecretOnly',
      actions: ['secretsmanager:GetSecretValue'],
      resources: [secretArn],
    }));

    this.api = new apig.RestApi(this, 'Api', {
      restApiName: `kassist-api-${stage}`,
      description: 'K-Assist API (single Business Cognito authorizer; no Admin authorizer)',
      endpointTypes: [apig.EndpointType.REGIONAL],
      // Android WebView calls from origin https://localhost with
      // Authorization + Idempotency-Key headers; unauthenticated OPTIONS
      // preflight methods are required or the WebView fetch fails before
      // the request is sent (found in Batch 3 app-driven drive).
      defaultCorsPreflightOptions: {
        allowOrigins: ['*'],
        allowMethods: apig.Cors.ALL_METHODS,
        allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
      },
      deployOptions: {
        stageName: stage,
        throttlingBurstLimit: 100,
        throttlingRateLimit: 50,
      },
    });

    // Answer gateway-generated UNAUTHORIZED with CORS headers. Note:
    // Cognito authorizer 401s bypass gateway responses (verified live —
    // default {"message":"Unauthorized"} body, no CORS headers), so the
    // WebView still cannot read an expired-token 401; the app's proactive
    // refresh (api.js ensureFreshToken) is the mitigation.
    new apig.CfnGatewayResponse(this, 'UnauthorizedCors', {
      restApiId: this.api.restApiId,
      responseType: 'UNAUTHORIZED',
      responseParameters: {
        'gatewayresponse.header.Access-Control-Allow-Origin': "'*'",
        'gatewayresponse.header.Access-Control-Allow-Headers': "'Authorization,Content-Type,Idempotency-Key'",
      },
      responseTemplates: { 'application/json': '{"error":{"code":"UNAUTHORIZED","message":"Unauthorized"}}' },
    });

    const businessAuthorizer = new apig.CognitoUserPoolsAuthorizer(this, 'BusinessAuthorizer', {
      cognitoUserPools: [props.businessPool],
      authorizerName: 'kassist-business',
      identitySource: 'method.request.header.Authorization',
    });

    const integration = new apig.LambdaIntegration(this.apiHandler, { proxy: true });

    const health = this.api.root.addResource('health');
    health.addMethod('GET', integration);

    const me = this.api.root.addResource('me');
    me.addMethod('GET', integration, { authorizer: businessAuthorizer });

    const shops = this.api.root.addResource('shops');
    const verification = shops.addResource('verification');
    verification.addMethod('POST', integration, { authorizer: businessAuthorizer });

    // Catch-all: the framework-free core routes every other path/method
    // (orders, payments, bids, ...). Without this the chassis would 404
    // all domain routes at the gateway even though the handler supports
    // them. Authenticated like every non-health route.
    const proxy = this.api.root.addResource('{proxy+}');
    proxy.addMethod('ANY', integration, { authorizer: businessAuthorizer });

    const managedRule = (name: string, priority: number) => ({
      name,
      priority,
      overrideAction: { none: {} },
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: name,
        sampledRequestsEnabled: true,
      },
      statement: {
        managedRuleGroupStatement: { vendorName: 'AWS', name },
      },
    });

    this.webAcl = new wafv2.CfnWebACL(this, 'ApiWaf', {
      name: `kassist-api-waf-${stage}`,
      scope: 'REGIONAL',
      description: 'K-Assist API WAF managed rule sets T-AWS-06',
      defaultAction: { allow: {} },
      rules: [
        managedRule('AWSManagedRulesCommonRuleSet', 1),
        managedRule('AWSManagedRulesSQLiRuleSet', 2),
        managedRule('AWSManagedRulesKnownBadInputsRuleSet', 3),
      ],
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: `kassist-api-waf-${stage}`,
        sampledRequestsEnabled: true,
      },
    });

    // Stage ARN has no CfnStage attribute getter; build it from the API id.
    // WAFv2 expects arn:aws:apigateway:<region>::/restapis/<id>/stages/<stage>
    // (leading slash, concrete region) — both were rejected live in Batch 3.
    const stageArn = cdk.Fn.join('', [
      'arn:aws:apigateway:', this.region, '::/restapis/', this.api.restApiId, '/stages/', stage,
    ]);
    const wafAssociation = new wafv2.CfnWebACLAssociation(this, 'ApiWafAssociation', {
      resourceArn: stageArn,
      webAclArn: this.webAcl.attrArn,
    });
    // The stage must exist before WAF can associate with it (live deploy
    // otherwise fails NotFound despite a valid ARN).
    if (this.api.deploymentStage) wafAssociation.node.addDependency(this.api.deploymentStage);

    new cdk.CfnOutput(this, 'ApiUrl', { value: this.api.url });
    new cdk.CfnOutput(this, 'ApiHandlerFunctionName', { value: this.apiHandler.functionName });
    new cdk.CfnOutput(this, 'ChassisLayerArn', { value: this.chassisLayer.layerVersionArn });
  }
}
