import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3n from 'aws-cdk-lib/aws-s3-notifications';
import { Construct } from 'constructs';

// DataStack (SDD §28/§29, T-AWS-04/05): KMS key + docs bucket (SSE-KMS, Block
// Public Access, access logging, audio lifecycle) + presign/validator
// Lambdas + Aurora Serverless v2 PostgreSQL cluster. Connection strategy:
// Aurora Data API (HTTPS, no VPC endpoints/NAT fixed cost at dev scale) —
// revisit RDS Proxy at the T-AWS-06 load spike. The VPC is CDK-created (no
// fromLookup) so env-agnostic `cdk synth` stays lookup-free; it carries no
// NAT gateway. Migrations run via the CI step (db/migrations) for dev; a
// Lambda one-shot job is deferred.
export class KassistDataStack extends cdk.Stack {
  public readonly docsBucket: s3.Bucket;
  public readonly accessLogsBucket: s3.Bucket;
  public readonly kmsKey: kms.Key;
  public readonly auroraCluster: rds.DatabaseCluster;
  public readonly presignFunction: lambda.Function;
  public readonly uploadValidatorFunction: lambda.Function;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const stage = this.node.tryGetContext('stage') ?? 'dev';
    const isDev = stage === 'dev';

    this.kmsKey = new kms.Key(this, 'KassistKey', {
      enableKeyRotation: true,
      // Stage-scoped alias: alias names are account-global, so a second
      // stage stack would collide on a fixed 'alias/kassist'.
      alias: `alias/kassist-${stage}`,
      description: 'K-Assist customer-managed KMS key (S3 SSE + Aurora, SDD §24)',
    });

    // S3 server-access-logs target (SSE-S3: access-logs buckets do not
    // support SSE-KMS). Dev retention 90 days; OD-18 may revise.
    this.accessLogsBucket = new s3.Bucket(this, 'AccessLogsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: false,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
      lifecycleRules: [
        { id: 'AccessLogsExpire90d', expiration: cdk.Duration.days(90) },
      ],
    });

    this.docsBucket = new s3.Bucket(this, 'DocsBucket', {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.KMS,
      encryptionKey: this.kmsKey,
      enforceSSL: true,
      versioned: true,
      serverAccessLogsBucket: this.accessLogsBucket,
      serverAccessLogsPrefix: 'access-logs/',
      removalPolicy: cdk.RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
      lifecycleRules: [
        // Audio discard (OD-21 default): lifecycle expiry bounds retention;
        // terminal-state deletion in Aurora wiring lands with T-AWS-06/11.
        { id: 'AudioDiscard7d', prefix: 'audio/', expiration: cdk.Duration.days(7) },
        { id: 'AbortIncompleteMultipart', abortIncompleteMultipartUploadAfter: cdk.Duration.days(1) },
      ],
    });

    // Minimal VPC for the cluster subnet group: isolated private subnets, no
    // NAT gateway (Data API is HTTPS; Lambda access pattern lands in T-AWS-06).
    const auroraVpc = new ec2.Vpc(this, 'AuroraVpc', {
      maxAzs: 2,
      natGateways: 0,
      subnetConfiguration: [
        { name: 'Private', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
      ],
    });

    this.auroraCluster = new rds.DatabaseCluster(this, 'AuroraCluster', {
      engine: rds.DatabaseClusterEngine.auroraPostgres({
        version: rds.AuroraPostgresEngineVersion.VER_16_13,
      }),
      vpc: auroraVpc,
      credentials: rds.Credentials.fromGeneratedSecret('kassist_admin'),
      defaultDatabaseName: 'kassist',
      writer: rds.ClusterInstance.serverlessV2('Writer', { scaleWithWriter: true }),
      // Serverless v2: scale-to-zero in dev (auto-pause), small floor elsewhere.
      // Dev ceiling 4 ACU bounds runaway cost while budget alarms are pending
      // (OD-26); raise per stage as load evidence arrives.
      serverlessV2MinCapacity: isDev ? 0 : 0.5,
      serverlessV2MaxCapacity: isDev ? 4 : 16,
      storageEncrypted: true,
      storageEncryptionKey: this.kmsKey,
      backup: {
        retention: cdk.Duration.days(7),
        preferredWindow: '03:00-04:00',
      },
      deletionProtection: !isDev,
      enableDataApi: true,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // --- Upload path (T-AWS-05): presign + completion validator ----------
    // Clients never hold AWS keys: presign Lambda signs <=900s URLs after
    // shop-scope/content checks (presign.mjs); its role may only Put/Get
    // under the tenant prefixes below — never "*" and never other buckets.
    const tenantPrefixes = ['shops/*', 'registers/*', 'receipts/*', 'discrepancy/*', 'catalogue/proposals/*', 'audio/*'];
    const tenantResources = tenantPrefixes.map((p) => this.docsBucket.arnForObjects(p));

    this.presignFunction = new lambda.Function(this, 'PresignFunction', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'presign')),
      timeout: cdk.Duration.seconds(10),
      environment: {
        DOCS_BUCKET_NAME: this.docsBucket.bucketName,
        UPLOAD_TTL_SECONDS: '900',
      },
      description: 'Signs short-lived shop-scoped S3 presigned URLs (T-AWS-05)',
    });
    this.presignFunction.addToRolePolicy(new iam.PolicyStatement({
      sid: 'PresignTenantPrefixesOnly',
      actions: ['s3:PutObject', 's3:GetObject'],
      resources: tenantResources,
    }));
    this.kmsKey.grantDecrypt(this.presignFunction);

    this.uploadValidatorFunction = new lambda.Function(this, 'UploadValidatorFunction', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'validator.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'presign')),
      timeout: cdk.Duration.seconds(30),
      description: 'Validates uploaded object key/type/size on ObjectCreated (T-AWS-05; decisions logged, scan wiring T-AWS-06/T-162)',
    });
    for (const prefix of ['shops/', 'registers/', 'receipts/', 'discrepancy/', 'catalogue/', 'audio/']) {
      this.docsBucket.addEventNotification(
        s3.EventType.OBJECT_CREATED,
        new s3n.LambdaDestination(this.uploadValidatorFunction),
        { prefix },
      );
    }

    new cdk.CfnOutput(this, 'DocsBucketName', { value: this.docsBucket.bucketName });
    new cdk.CfnOutput(this, 'AccessLogsBucketName', { value: this.accessLogsBucket.bucketName });
    new cdk.CfnOutput(this, 'PresignFunctionName', { value: this.presignFunction.functionName });
    new cdk.CfnOutput(this, 'UploadValidatorFunctionName', { value: this.uploadValidatorFunction.functionName });
    new cdk.CfnOutput(this, 'KmsKeyId', { value: this.kmsKey.keyId });
    new cdk.CfnOutput(this, 'AuroraClusterArn', { value: this.auroraCluster.clusterArn });
    new cdk.CfnOutput(this, 'AuroraClusterEndpoint', { value: this.auroraCluster.clusterEndpoint.hostname });
    new cdk.CfnOutput(this, 'AuroraClusterIdentifier', { value: this.auroraCluster.clusterIdentifier });
    // fromGeneratedSecret always creates the master secret.
    new cdk.CfnOutput(this, 'DatabaseSecretArn', { value: this.auroraCluster.secret!.secretArn });
  }
}
