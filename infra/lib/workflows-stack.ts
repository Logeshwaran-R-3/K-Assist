import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as stepfunctions from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';

// WorkflowsStack (SDD §29, T-AWS-11): RegisterOcrWorkflow +
// OrderOrchestration as synthesised definitions over stub state Lambdas
// (handlers.mjs). Retries/timeouts/Catch per §29; Aurora writes land with
// domain Lambdas (T-070/T-110) — SFN↔Aurora divergence checker is T-170.
export interface KassistWorkflowsStackProps extends cdk.StackProps {
  readonly auroraCluster: rds.DatabaseCluster;
  readonly docsBucket: s3.IBucket;
}

export class KassistWorkflowsStack extends cdk.Stack {
  public readonly registerOcrWorkflow: stepfunctions.StateMachine;
  public readonly orderOrchestration: stepfunctions.StateMachine;

  constructor(scope: Construct, id: string, props: KassistWorkflowsStackProps) {
    super(scope, id, props);

    const stage = this.node.tryGetContext('stage') ?? 'dev';
    const code = lambda.Code.fromAsset(path.join(__dirname, 'workflows'));

    const stateFn = (fnId: string, handler: string, description: string) => new lambda.Function(this, fnId, {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler,
      code,
      tracing: lambda.Tracing.ACTIVE,
      timeout: cdk.Duration.seconds(60),
      description,
    });

    const classifyFn = stateFn('ClassifyFunction', 'handlers.classify', 'OCR workflow: classify document route');
    const extractTextractFn = stateFn('ExtractTextractFunction', 'handlers.extractTextract', 'OCR workflow: Textract extract (EN printed)');
    const extractAltFn = stateFn('ExtractAltFunction', 'handlers.extractAlt', 'OCR workflow: alt-OCR extract');
    const humanFallbackFn = stateFn('HumanFallbackFunction', 'handlers.humanFallback', 'OCR workflow: human transcription fallback');
    const normaliseFn = stateFn('NormaliseFunction', 'handlers.normalise', 'OCR workflow: normalise extracted lines');
    const persistFn = stateFn('PersistFunction', 'handlers.persist', 'OCR workflow: persist review batch (Aurora wiring T-070)');
    const markFailedFn = stateFn('MarkFailedFunction', 'handlers.markFailed', 'OCR workflow: mark batch failed + notify');
    const awaitAcceptanceFn = stateFn('AwaitAcceptanceFunction', 'handlers.awaitAcceptance', 'Order workflow: await acceptance callback');
    const dispatchRecordedFn = stateFn('DispatchRecordedFunction', 'handlers.dispatchRecorded', 'Order workflow: record dispatch');
    const awaitReceiptFn = stateFn('AwaitReceiptFunction', 'handlers.awaitReceipt', 'Order workflow: await receipts per load');
    const reconcileFn = stateFn('ReconcileFunction', 'handlers.reconcile', 'Order workflow: reconcile order totals');
    const notifyRetailerFn = stateFn('NotifyRetailerFunction', 'handlers.notifyRetailer', 'Order workflow: notify retailer of terminal outcome');

    // Scoped IAM: extractors read register/receipt objects only; persist /
    // order-state functions get Data API on this cluster + secret only.
    for (const fn of [extractTextractFn, extractAltFn]) {
      fn.addToRolePolicy(new iam.PolicyStatement({
        sid: 'ReadRegisterReceiptsOnly',
        actions: ['s3:GetObject'],
        resources: [
          props.docsBucket.arnForObjects('registers/*'),
          props.docsBucket.arnForObjects('receipts/*'),
        ],
      }));
    }
    const dataApiGrant = (fn: lambda.Function, sid: string) => {
      fn.addToRolePolicy(new iam.PolicyStatement({
        sid,
        actions: [
          'rds-data:ExecuteStatement',
          'rds-data:BatchExecuteStatement',
          'rds-data:BeginTransaction',
          'rds-data:CommitTransaction',
          'rds-data:RollbackTransaction',
        ],
        resources: [props.auroraCluster.clusterArn],
      }));
      fn.addToRolePolicy(new iam.PolicyStatement({
        sid: `${sid}Secret`,
        actions: ['secretsmanager:GetSecretValue'],
        resources: [props.auroraCluster.secret!.secretArn],
      }));
    };
    dataApiGrant(persistFn, 'PersistViaDataApi');
    dataApiGrant(markFailedFn, 'MarkFailedViaDataApi');
    for (const fn of [awaitAcceptanceFn, dispatchRecordedFn, awaitReceiptFn, reconcileFn, notifyRetailerFn]) {
      dataApiGrant(fn, 'OrderStateViaDataApi');
    }

    const retry3 = { errors: ['States.ALL'], interval: cdk.Duration.seconds(2), maxAttempts: 3, backoffRate: 2 };
    const logGroup = (name: string) => new logs.LogGroup(this, name, {
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    // --- RegisterOcrWorkflow ---------------------------------------------------
    const ocrDone = new stepfunctions.Succeed(this, 'OcrDone');
    const markFailed = new tasks.LambdaInvoke(this, 'MarkBatchFailed', { lambdaFunction: markFailedFn })
      .next(new stepfunctions.Fail(this, 'OcrFailed', { cause: 'OCR workflow failed; batch flagged for retailer review' }));
    const persist = new tasks.LambdaInvoke(this, 'PersistReviewBatch', { lambdaFunction: persistFn });
    persist.addRetry(retry3);
    const normalise = new tasks.LambdaInvoke(this, 'NormaliseLines', { lambdaFunction: normaliseFn }).next(persist.next(ocrDone));
    const branch = (stateId: string, fn: lambda.Function, timeout?: cdk.Duration) => {
      const t = new tasks.LambdaInvoke(this, stateId, { lambdaFunction: fn, ...(timeout ? { taskTimeout: stepfunctions.Timeout.duration(timeout) } : {}) });
      t.addRetry(retry3);
      t.addCatch(markFailed, { resultPath: '$.error' });
      return t.next(normalise);
    };
    const ocrChoice = new stepfunctions.Choice(this, 'RouteDocument')
      .when(stepfunctions.Condition.stringEquals('$.route', 'TEXTRACT'), branch('ExtractTextract', extractTextractFn))
      .when(stepfunctions.Condition.stringEquals('$.route', 'ALT_OCR'), branch('ExtractAlt', extractAltFn))
      .otherwise(branch('HumanTranscription', humanFallbackFn, cdk.Duration.hours(72)));
    const ocrDefinition = new tasks.LambdaInvoke(this, 'ClassifyDocument', { lambdaFunction: classifyFn }).next(ocrChoice);

    this.registerOcrWorkflow = new stepfunctions.StateMachine(this, 'RegisterOcrWorkflow', {
      stateMachineName: `RegisterOcrWorkflow-${stage}`,
      definitionBody: stepfunctions.DefinitionBody.fromChainable(ocrDefinition),
      timeout: cdk.Duration.hours(96),
      tracingEnabled: true,
      logs: { destination: logGroup('RegisterOcrWorkflowLogs'), level: stepfunctions.LogLevel.ERROR },
    });

    // --- OrderOrchestration ---------------------------------------------------
    const orderClosed = new stepfunctions.Succeed(this, 'OrderClosed');
    const orderEnded = new stepfunctions.Fail(this, 'OrderEnded', { cause: 'Order ended without acceptance (rejected/expired/cancelled)' });
    const notifyEnd = new tasks.LambdaInvoke(this, 'NotifyRetailerEnd', { lambdaFunction: notifyRetailerFn }).next(orderEnded);
    const reconcileTask = new tasks.LambdaInvoke(this, 'Reconcile', { lambdaFunction: reconcileFn }).next(orderClosed);
    const dispatchRecorded = new tasks.LambdaInvoke(this, 'DispatchRecorded', { lambdaFunction: dispatchRecordedFn });
    const awaitReceipt = new tasks.LambdaInvoke(this, 'AwaitReceipt', { lambdaFunction: awaitReceiptFn });
    const receiptChoice = new stepfunctions.Choice(this, 'OutstandingLoads')
      .when(stepfunctions.Condition.numberGreaterThan('$.outstanding', 0), dispatchRecorded)
      .otherwise(reconcileTask);
    dispatchRecorded.next(awaitReceipt.next(receiptChoice));
    const awaitAcceptance = new tasks.LambdaInvoke(this, 'AwaitAcceptance', {
      lambdaFunction: awaitAcceptanceFn,
      payload: stepfunctions.TaskInput.fromObject({ taskToken: stepfunctions.JsonPath.taskToken }),
      integrationPattern: stepfunctions.IntegrationPattern.WAIT_FOR_TASK_TOKEN,
      taskTimeout: stepfunctions.Timeout.duration(cdk.Duration.days(7)),
    });
    awaitAcceptance.addCatch(notifyEnd, { resultPath: '$.error' });
    const acceptanceChoice = new stepfunctions.Choice(this, 'Accepted?')
      .when(stepfunctions.Condition.stringEquals('$.outcome', 'ACCEPTED'), dispatchRecorded)
      .otherwise(notifyEnd);
    const orderDefinition = awaitAcceptance.next(acceptanceChoice);

    this.orderOrchestration = new stepfunctions.StateMachine(this, 'OrderOrchestration', {
      stateMachineName: `OrderOrchestration-${stage}`,
      definitionBody: stepfunctions.DefinitionBody.fromChainable(orderDefinition),
      timeout: cdk.Duration.days(365),
      tracingEnabled: true,
      logs: { destination: logGroup('OrderOrchestrationLogs'), level: stepfunctions.LogLevel.ERROR },
    });

    new cdk.CfnOutput(this, 'RegisterOcrWorkflowArn', { value: this.registerOcrWorkflow.stateMachineArn });
    new cdk.CfnOutput(this, 'OrderOrchestrationArn', { value: this.orderOrchestration.stateMachineArn });
  }
}
