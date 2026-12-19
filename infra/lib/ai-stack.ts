import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEvents from 'aws-cdk-lib/aws-lambda-event-sources';
import * as location from 'aws-cdk-lib/aws-location';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

// AiStack (SDD §28, T-AWS-09/10/14/17): AI/geo ports as queue-driven
// Lambdas over shared pure logic in lib/ai/. Language rulings come from
// T-AWS-02 (batch ta-IN/en-IN; Textract EN-printed only). Bedrock assist
// is flag-gated OFF by default (parity). Live golden accuracy (T-060/
// T-070) needs real audio/documents at deploy time — handlers are
// contract-faithful skeletons with SDK calls behind the pure logic.
export interface KassistAiStackProps extends cdk.StackProps {
  readonly docsBucket: s3.IBucket;
  readonly kmsKey: kms.IKey;
  readonly sttQueue: sqs.IQueue;
  readonly ocrFollowupQueue: sqs.IQueue;
}

export class KassistAiStack extends cdk.Stack {
  public readonly transcribeConsumer: lambda.Function;
  public readonly ocrConsumer: lambda.Function;
  public readonly geocodeFunction: lambda.Function;
  public readonly bedrockAssistFunction: lambda.Function;
  public readonly altOcrSecret: secretsmanager.Secret;
  public readonly placeIndexName: string;

  constructor(scope: Construct, id: string, props: KassistAiStackProps) {
    super(scope, id, props);

    const stage = this.node.tryGetContext('stage') ?? 'dev';
    const aiDir = path.join(__dirname, 'ai');
    const code = lambda.Code.fromAsset(aiDir);

    // Alt-OCR provider credential (operator rotates the generated placeholder
    // value when a provider is procured; never committed).
    this.altOcrSecret = new secretsmanager.Secret(this, 'AltOcrSecret', {
      secretName: `kassist/${stage}/alt-ocr`,
      encryptionKey: props.kmsKey,
      generateSecretString: { passwordLength: 32, excludePunctuation: true },
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // Place index for write-time geocoding (T-AWS-14).
    this.placeIndexName = `kassist-places-${stage}`;
    new location.CfnPlaceIndex(this, 'PlaceIndex', {
      indexName: this.placeIndexName,
      dataSource: 'Esri',
      pricingPlan: 'RequestBasedUsage',
    });

    const makeFn = (fnId: string, handler: string, description: string, timeoutSec = 60) => new lambda.Function(this, fnId, {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler,
      code,
      timeout: cdk.Duration.seconds(timeoutSec),
      tracing: lambda.Tracing.ACTIVE,
      description,
    });

    // --- Transcribe consumer (T-AWS-09) -------------------------------------
    this.transcribeConsumer = makeFn('TranscribeConsumer', 'transcribe-index.handler', 'Starts Transcribe batch jobs from stt-jobs (T-AWS-09)', 120);
    this.transcribeConsumer.addEnvironment('DOCS_BUCKET_NAME', props.docsBucket.bucketName);
    this.transcribeConsumer.addEnvironment('STAGE', stage);
    this.transcribeConsumer.addEnvironment('TRANSCRIBE_ENABLED', this.node.tryGetContext('transcribeEnabled') === 'false' ? 'false' : 'true');
    const jobArnPattern = this.formatArn({
      service: 'transcribe', resource: 'transcription-job', resourceName: `kassist-${stage}-*`,
    });
    this.transcribeConsumer.addToRolePolicy(new iam.PolicyStatement({
      sid: 'TranscribeOwnJobsOnly',
      actions: ['transcribe:StartTranscriptionJob', 'transcribe:GetTranscriptionJob'],
      resources: [jobArnPattern],
    }));
    this.transcribeConsumer.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ReadAudioWriteTranscript',
      actions: ['s3:GetObject'],
      resources: [props.docsBucket.arnForObjects('audio/*')],
    }));
    this.transcribeConsumer.addEventSource(new lambdaEvents.SqsEventSource(props.sttQueue));

    // --- OCR consumer (T-AWS-10) ---------------------------------------------
    this.ocrConsumer = makeFn('OcrConsumer', 'textract-index.handler', 'Routes OCR jobs: Textract EN-printed, alt/human fallback (T-AWS-10)', 120);
    this.ocrConsumer.addEnvironment('DOCS_BUCKET_NAME', props.docsBucket.bucketName);
    this.ocrConsumer.addEnvironment('ALT_OCR_SECRET_ARN', this.altOcrSecret.secretArn);
    this.ocrConsumer.addToRolePolicy(new iam.PolicyStatement({
      // Textract does not support resource-level permissions (documented
      // exception, audited in T-AWS-13); scope is by action + bucket reads.
      sid: 'TextractActionsOnly',
      actions: ['textract:AnalyzeDocument', 'textract:DetectDocumentText'],
      resources: ['*'],
    }));
    this.ocrConsumer.addToRolePolicy(new iam.PolicyStatement({
      sid: 'ReadRegisterReceipts',
      actions: ['s3:GetObject'],
      resources: [
        props.docsBucket.arnForObjects('registers/*'),
        props.docsBucket.arnForObjects('receipts/*'),
      ],
    }));
    this.ocrConsumer.addEventSource(new lambdaEvents.SqsEventSource(props.ocrFollowupQueue));

    // --- Geocode (T-AWS-14) ----------------------------------------------------
    this.geocodeFunction = makeFn('GeocodeFunction', 'location-index.handler', 'Write-time geocoding with manual-pin fallback (T-AWS-14)', 30);
    this.geocodeFunction.addEnvironment('PLACE_INDEX_NAME', this.placeIndexName);
    const placeIndexArn = this.formatArn({
      service: 'location', resource: 'place-index', resourceName: this.placeIndexName,
    });
    this.geocodeFunction.addToRolePolicy(new iam.PolicyStatement({
      sid: 'SearchOwnPlaceIndexOnly',
      actions: ['location:SearchPlaceByText'],
      resources: [placeIndexArn],
    }));

    // --- Bedrock assist, flag OFF by default (T-AWS-17) ------------------------
    const bedrockEnabled = this.node.tryGetContext('bedrockAssistEnabled') === 'true';
    const bedrockModelArn = this.node.tryGetContext('bedrockModelArn') as string | undefined;
    this.bedrockAssistFunction = makeFn('BedrockAssistFunction', 'bedrock-index.handler', 'Optional Bedrock candidate ranking, flag-gated OFF (T-AWS-17)', 30);
    this.bedrockAssistFunction.addEnvironment('BEDROCK_ASSIST_ENABLED', bedrockEnabled ? 'true' : 'false');
    this.bedrockAssistFunction.addEnvironment('BEDROCK_MODEL_ID', (this.node.tryGetContext('bedrockModelId') as string | undefined) ?? '');
    if (bedrockEnabled && bedrockModelArn) {
      this.bedrockAssistFunction.addToRolePolicy(new iam.PolicyStatement({
        sid: 'InvokeConfiguredModelOnly',
        actions: ['bedrock:InvokeModel'],
        resources: [bedrockModelArn],
      }));
    }

    new cdk.CfnOutput(this, 'TranscribeConsumerFunctionName', { value: this.transcribeConsumer.functionName });
    new cdk.CfnOutput(this, 'OcrConsumerFunctionName', { value: this.ocrConsumer.functionName });
    new cdk.CfnOutput(this, 'GeocodeFunctionName', { value: this.geocodeFunction.functionName });
    new cdk.CfnOutput(this, 'BedrockAssistFunctionName', { value: this.bedrockAssistFunction.functionName });
    new cdk.CfnOutput(this, 'AltOcrSecretArn', { value: this.altOcrSecret.secretArn });
    new cdk.CfnOutput(this, 'PlaceIndexName', { value: this.placeIndexName });
  }
}
