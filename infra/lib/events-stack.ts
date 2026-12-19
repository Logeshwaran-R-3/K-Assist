import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as lambdaEvents from 'aws-cdk-lib/aws-lambda-event-sources';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import { Construct } from 'constructs';

// EventsStack (SDD §29, T-AWS-08): domain event bus + queue catalogue
// (each queue: visibility 6 min > Lambda timeouts, DLQ + max-receives →
// alarm wiring lands T-AWS-15), FIFO order-events (GroupId = orderId at
// publish time; dedupe in Aurora event_key), bus rules per the §29 event
// catalogue, Scheduler recurring sweeps, SNS notify-hints topic, outbox
// publisher + notify dispatcher scaffolds. Step Functions
// (RegisterOcrWorkflow/OrderOrchestration) land under T-AWS-11 — the
// ocr-followup/order-events queues buffer their inputs until then.
// Aurora outbox is the publisher of record; bus/SQS carry delivery only.
export class KassistEventsStack extends cdk.Stack {
  public readonly bus: events.EventBus;
  public readonly notifyQueue: sqs.Queue;
  public readonly notifyDlq: sqs.Queue;
  public readonly sttQueue: sqs.Queue;
  public readonly ocrFollowupQueue: sqs.Queue;
  public readonly deadlineQueue: sqs.Queue;
  public readonly orderEventsQueue: sqs.Queue;
  public readonly hintsTopic: sns.Topic;
  public readonly outboxPublisher: lambda.Function;
  public readonly notifyDispatcher: lambda.Function;
  public readonly pushDispatcher: lambda.Function;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    this.bus = new events.EventBus(this, 'DomainBus', {
      eventBusName: 'kassist-domain',
    });

    const queueProps = (dlq: sqs.Queue, maxReceiveCount: number, fifo = false): sqs.QueueProps => ({
      retentionPeriod: cdk.Duration.days(14),
      visibilityTimeout: cdk.Duration.minutes(6),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      deadLetterQueue: { queue: dlq, maxReceiveCount },
      ...(fifo ? { fifo: true, contentBasedDeduplication: false } : {}),
    });
    const makeDlq = (dlqId: string, queueName: string, fifo = false): sqs.Queue => new sqs.Queue(this, dlqId, {
      queueName,
      retentionPeriod: cdk.Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      ...(fifo ? { fifo: true } : {}),
    });
    const makeQueue = (qid: string, queueName: string, dlqName: string, maxReceiveCount: number, fifo = false) => {
      const dlq = makeDlq(`${qid}Dlq`, dlqName, fifo);
      const queue = new sqs.Queue(this, qid, { queueName, ...queueProps(dlq, maxReceiveCount, fifo) });
      return { queue, dlq };
    };

    // notify-queue reuses the pre-existing DLQ construct (contract preserved).
    this.notifyDlq = makeDlq('NotifyDlq', 'kassist-notify-dlq');
    this.notifyQueue = new sqs.Queue(this, 'NotifyQueue', {
      queueName: 'kassist-notify-queue',
      ...queueProps(this.notifyDlq, 3),
    });

    const stt = makeQueue('SttQueue', 'kassist-stt-jobs', 'kassist-stt-jobs-dlq', 3);
    this.sttQueue = stt.queue;
    const ocr = makeQueue('OcrFollowupQueue', 'kassist-ocr-followup', 'kassist-ocr-followup-dlq', 3);
    this.ocrFollowupQueue = ocr.queue;
    const deadline = makeQueue('DeadlineQueue', 'kassist-deadline-queue', 'kassist-deadline-queue-dlq', 3);
    this.deadlineQueue = deadline.queue;
    const order = makeQueue('OrderEventsQueue', 'kassist-order-events.fifo', 'kassist-order-events-dlq.fifo', 5, true);
    this.orderEventsQueue = order.queue;

    // SNS hint fan-out (per-shop retailer-{shopId}/supplier-{supplierId}
    // topics are created by the dispatcher at runtime, T-AWS-12; Aurora
    // inbox remains the record — §20).
    this.hintsTopic = new sns.Topic(this, 'NotifyHintsTopic', {
      topicName: 'kassist-notify-hints',
      displayName: 'K-Assist notify hints',
    });

    const publisherCode = lambda.Code.fromAsset(path.join(__dirname, 'events-publisher'));

    this.outboxPublisher = new lambda.Function(this, 'OutboxPublisher', {
      runtime: lambda.Runtime.NODEJS_22_X,
      tracing: lambda.Tracing.ACTIVE,
      handler: 'index.handler',
      code: publisherCode,
      timeout: cdk.Duration.seconds(30),
      environment: { EVENT_BUS_NAME: this.bus.eventBusName },
      description: 'Publishes Aurora outbox rows to the domain EventBridge bus (T-AWS-08)',
    });
    this.outboxPublisher.addToRolePolicy(new iam.PolicyStatement({
      sid: 'PublishToDomainBusOnly',
      actions: ['events:PutEvents'],
      resources: [this.bus.eventBusArn],
    }));

    this.notifyDispatcher = new lambda.Function(this, 'NotifyDispatcher', {
      runtime: lambda.Runtime.NODEJS_22_X,
      tracing: lambda.Tracing.ACTIVE,
      handler: 'dispatcher-index.handler',
      code: publisherCode,
      timeout: cdk.Duration.seconds(30),
      environment: { NOTIFY_HINTS_TOPIC_ARN: this.hintsTopic.topicArn },
      description: 'Consumes notify-queue and publishes SNS hints (T-AWS-08 scaffold)',
    });
    this.notifyDispatcher.addToRolePolicy(new iam.PolicyStatement({
      sid: 'PublishHintsTopicOnly',
      actions: ['sns:Publish'],
      resources: [this.hintsTopic.topicArn],
    }));
    this.notifyDispatcher.addEventSource(new lambdaEvents.SqsEventSource(this.notifyQueue));

    // Push dispatcher (T-AWS-12): SNS platform endpoints per device token.
    // Platform application ARNs are operator-created (FCM/APNS) and supplied
    // via context; until then the handler is log-only and holds no SNS IAM.
    const pushPlatformAppArn = this.node.tryGetContext('pushPlatformApplicationArn') as string | undefined;
    this.pushDispatcher = new lambda.Function(this, 'PushDispatcher', {
      runtime: lambda.Runtime.NODEJS_22_X,
      tracing: lambda.Tracing.ACTIVE,
      handler: 'push-index.handler',
      code: publisherCode,
      timeout: cdk.Duration.seconds(30),
      environment: { PUSH_PLATFORM_APP_ARN: pushPlatformAppArn ?? '' },
      description: 'Device endpoint registration + push publish hints (T-AWS-12; inbox is truth)',
    });
    if (pushPlatformAppArn) {
      this.pushDispatcher.addToRolePolicy(new iam.PolicyStatement({
        sid: 'PlatformEndpointsOnly',
        actions: ['sns:CreatePlatformEndpoint', 'sns:SetEndpointAttributes', 'sns:Publish'],
        resources: [pushPlatformAppArn],
      }));
    }

    // DLQ depth alarms + ops dashboard (T-AWS-15 plane-2 visibility).
    const dlqs: Array<[string, sqs.Queue]> = [
      ['Notify', this.notifyDlq],
      ['Stt', stt.dlq],
      ['OcrFollowup', ocr.dlq],
      ['Deadline', deadline.dlq],
      ['OrderEvents', order.dlq],
    ];
    for (const [name, dlq] of dlqs) {
      new cloudwatch.Alarm(this, `${name}DlqAlarm`, {
        alarmName: `${dlq.queueName}-depth`,
        alarmDescription: `Messages in ${dlq.queueName} DLQ — inspect poison payloads before replay (T-AWS-08/15)`,
        metric: dlq.metricApproximateNumberOfMessagesVisible({ statistic: 'Maximum', period: cdk.Duration.minutes(5) }),
        threshold: 1,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });
    }
    new cloudwatch.Dashboard(this, 'OpsDashboard', {
      dashboardName: 'kassist-ops',
      widgets: [
        [new cloudwatch.GraphWidget({
          title: 'DLQ depth (messages visible)',
          left: dlqs.map(([, dlq]) => dlq.metricApproximateNumberOfMessagesVisible()),
        })],
        [new cloudwatch.GraphWidget({
          title: 'Notify queue backlog',
          left: [this.notifyQueue.metricApproximateNumberOfMessagesVisible()],
        })],
      ],
    });

    // --- Bus rules (§29 event catalogue) -----------------------------------
    new events.Rule(this, 'NotifyRule', {
      eventBus: this.bus,
      description: 'Domain events needing a counterparty/applicant notification',
      eventPattern: {
        detailType: [
          'verification.evaluated',
          'inventory.movement_recorded',
          'lowstock.entered',
          'lowstock.recovered',
          'request.published',
          'bid.submitted',
          'bidding.closed',
          'review.published',
          'review.moderated',
          'payment.recorded',
          'payment.acknowledged',
          'payment.disputed',
        ],
      },
      targets: [new targets.SqsQueue(this.notifyQueue)],
    });

    new events.Rule(this, 'OrderEventsRule', {
      eventBus: this.bus,
      description: 'Order lifecycle events buffered FIFO per order (SFN orchestration T-AWS-11)',
      eventPattern: {
        detailType: [
          'order.pending_acceptance',
          'order.accepted',
          'order.rejected',
          'order.expired',
          'order.cancelled',
          'delivery.dispatched',
          'delivery.receipt_confirmed',
          'delivery.discrepancy_opened',
        ],
      },
      // FIFO queue targets require SqsParameters (message group) or the
      // EventBridge API rejects the rule at deploy time.
      targets: [new targets.SqsQueue(this.orderEventsQueue, { messageGroupId: 'order-events' })],
    });

    new events.Rule(this, 'AudioObjectsRule', {
      eventBus: this.bus,
      description: 'S3 audio uploads to STT jobs',
      eventPattern: {
        source: ['aws.s3'],
        detailType: ['Object Created'],
        detail: { object: { key: [{ prefix: 'audio/' }] } },
      },
      targets: [new targets.SqsQueue(this.sttQueue)],
    });

    new events.Rule(this, 'RegisterObjectsRule', {
      eventBus: this.bus,
      description: 'S3 register/receipt uploads to OCR follow-up (RegisterOcrWorkflow T-AWS-11)',
      eventPattern: {
        source: ['aws.s3'],
        detailType: ['Object Created'],
        detail: { object: { key: [{ prefix: 'registers/' }, { prefix: 'receipts/' }] } },
      },
      targets: [new targets.SqsQueue(this.ocrFollowupQueue)],
    });

    // --- Schedules (§29): recurring sweeps + outbox poll -------------------
    // One-shot bid/acceptance deadlines are runtime-created schedules
    // (CreateSchedule by domain Lambdas) targeting deadline-queue; only the
    // recurring sweeps are IaC-managed here.
    const sweepTarget = (sweep: string) => new schedulerTargets.SqsSendMessage(this.deadlineQueue, {
      input: scheduler.ScheduleTargetInput.fromObject({ sweep }),
    });
    const sweepSchedule = (sid: string, name: string, expression: string, sweep: string) => new scheduler.Schedule(this, sid, {
      scheduleName: name,
      schedule: scheduler.ScheduleExpression.expression(expression),
      timeWindow: scheduler.TimeWindow.off(),
      target: sweepTarget(sweep),
    });
    sweepSchedule('LowStockSweep', 'kassist-lowstock-sweep', 'rate(15 minutes)', 'lowstock');
    sweepSchedule('ReplayCheckSweep', 'kassist-replay-check', 'cron(0 2 * * ? *)', 'replay-check');
    sweepSchedule('ReputationSweep', 'kassist-reputation-sweep', 'cron(30 2 * * ? *)', 'reputation');
    sweepSchedule('RetentionSweep', 'kassist-retention-sweep', 'cron(0 3 * * ? *)', 'retention');

    new scheduler.Schedule(this, 'OutboxPollSchedule', {
      scheduleName: 'kassist-outbox-poll',
      schedule: scheduler.ScheduleExpression.expression('rate(1 minute)'),
      timeWindow: scheduler.TimeWindow.off(),
      target: new schedulerTargets.LambdaInvoke(this.outboxPublisher),
    });

    new cdk.CfnOutput(this, 'EventBusName', { value: this.bus.eventBusName });
    new cdk.CfnOutput(this, 'NotifyDlqUrl', { value: this.notifyDlq.queueUrl });
    new cdk.CfnOutput(this, 'NotifyQueueUrl', { value: this.notifyQueue.queueUrl });
    new cdk.CfnOutput(this, 'SttQueueUrl', { value: this.sttQueue.queueUrl });
    new cdk.CfnOutput(this, 'OcrFollowupQueueUrl', { value: this.ocrFollowupQueue.queueUrl });
    new cdk.CfnOutput(this, 'DeadlineQueueUrl', { value: this.deadlineQueue.queueUrl });
    new cdk.CfnOutput(this, 'OrderEventsQueueUrl', { value: this.orderEventsQueue.queueUrl });
    new cdk.CfnOutput(this, 'NotifyHintsTopicArn', { value: this.hintsTopic.topicArn });
    new cdk.CfnOutput(this, 'OutboxPublisherFunctionName', { value: this.outboxPublisher.functionName });
    new cdk.CfnOutput(this, 'PushDispatcherFunctionName', { value: this.pushDispatcher.functionName });
  }
}
