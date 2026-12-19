import * as path from 'node:path';
import * as cdk from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import { Construct } from 'constructs';

// ObservabilityStack (T-AWS-16): monthly cost budget with 50/80/100 ACTUAL
// notifications. The amount and alert email are operator-supplied stack
// parameters with NO defaults (OD-26 decides the pilot envelope — never
// invented here). Dev teardown automation is a logged reminder only;
// stack deletion stays a manual runbook (deployment plan §5).
export class KassistObservabilityStack extends cdk.Stack {
  public readonly budget: budgets.CfnBudget;
  public readonly teardownReminder: lambda.Function;

  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    const stage = this.node.tryGetContext('stage') ?? 'dev';

    const monthlyBudgetUsd = new cdk.CfnParameter(this, 'MonthlyBudgetUsd', {
      type: 'Number',
      description: 'Monthly cost budget in USD for this stage (OD-26 pilot envelope). Required at deploy; no default by design.',
    });
    const budgetAlertEmail = new cdk.CfnParameter(this, 'BudgetAlertEmail', {
      type: 'String',
      description: 'Email receiving 50/80/100% ACTUAL budget notifications. Required at deploy; no default by design.',
    });

    this.budget = new budgets.CfnBudget(this, 'MonthlyBudget', {
      budget: {
        budgetName: `kassist-${stage}`,
        budgetType: 'COST',
        timeUnit: 'MONTHLY',
        budgetLimit: { amount: monthlyBudgetUsd.valueAsNumber, unit: 'USD' },
      },
    });
    // Raw override: the generated renderer swaps NotificationType/ThresholdType
    // for this nested shape; set the exact CFN notification objects instead.
    this.budget.addPropertyOverride('NotificationsWithSubscribers', [50, 80, 100].map((threshold) => ({
      Notification: {
        ComparisonOperator: 'GREATER_THAN',
        NotificationType: 'ACTUAL',
        Threshold: threshold,
        ThresholdType: 'PERCENTAGE',
      },
      Subscribers: [{ SubscriptionType: 'EMAIL', Address: budgetAlertEmail.valueAsString }],
    })));

    this.teardownReminder = new lambda.Function(this, 'TeardownReminder', {
      runtime: lambda.Runtime.NODEJS_22_X,
      handler: 'teardown.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, 'observability')),
      timeout: cdk.Duration.seconds(30),
      description: 'Dev teardown reminder (log-only; deletion stays manual, T-AWS-16)',
    });

    new scheduler.Schedule(this, 'TeardownReminderSchedule', {
      scheduleName: `kassist-teardown-reminder-${stage}`,
      schedule: scheduler.ScheduleExpression.expression('cron(0 23 * * ? *)'),
      timeWindow: scheduler.TimeWindow.off(),
      target: new schedulerTargets.LambdaInvoke(this.teardownReminder),
    });

    new cdk.CfnOutput(this, 'MonthlyBudgetName', { value: `kassist-${stage}` });
    new cdk.CfnOutput(this, 'TeardownReminderFunctionName', { value: this.teardownReminder.functionName });
  }
}
