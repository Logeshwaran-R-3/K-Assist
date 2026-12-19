// Dev teardown reminder (T-AWS-16 skeleton): logs what a human operator
// must do to tear down dev stacks (see infra/docs/dev-deployment-plan.md
// §5). It NEVER deletes stacks programmatically — deletion of protected
// pools/clusters stays a deliberate manual runbook step.
export async function handler(event) {
  const plan = [
    'cdk destroy KassistCompute-dev (API/WAF/Lambda)',
    'disable deletion protection + delete Cognito Business pool manually (RETAIN by design)',
    'cdk destroy KassistIdentity-dev KassistEvents-dev KassistAi-dev KassistWorkflows-dev',
    'snapshot/export Aurora before any cluster deletion; cdk destroy KassistData-dev last',
  ];
  console.log(JSON.stringify({ type: 'dev_teardown_reminder', scheduled: event?.time ?? null, steps: plan }));
  return { reminded: true, steps: plan };
}
