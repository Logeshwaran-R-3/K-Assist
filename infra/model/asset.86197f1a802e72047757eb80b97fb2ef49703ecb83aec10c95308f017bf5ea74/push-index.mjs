// Push dispatcher Lambda (T-AWS-12): device-endpoint registration + hint
// push publish. Event: {action:'register', token, userId} |
// {action:'publish', endpointArn?, token?, title, body, data?, optedOut?}
// Without PUSH_PLATFORM_APP_ARN configured it logs decisions only.
import { SNSClient, CreatePlatformEndpointCommand, PublishCommand } from '@aws-sdk/client-sns';
import { buildEndpointParams, buildPushPublish, pushDecision } from './push.mjs';

const client = new SNSClient({});
const PLATFORM_APP_ARN = process.env.PUSH_PLATFORM_APP_ARN || '';

export async function handler(event) {
  const action = event?.action ?? 'publish';
  if (action === 'register') {
    const params = buildEndpointParams({ token: event.token, platformAppArn: PLATFORM_APP_ARN, attributes: { userId: event.userId } });
    if (!params) return { registered: false, reason: 'push_not_configured' };
    const out = await client.send(new CreatePlatformEndpointCommand(params));
    return { registered: true, endpointArn: out.EndpointArn ?? null };
  }
  const decision = pushDecision({ endpointArn: event.endpointArn, platformAppArn: PLATFORM_APP_ARN, optedOut: event.optedOut });
  if (decision.action !== 'publish') {
    console.log(JSON.stringify({ type: 'push_decision', ...decision }));
    return { published: false, ...decision };
  }
  const params = buildPushPublish({ endpointArn: event.endpointArn, title: event.title ?? 'K-Assist', body: event.body ?? '', data: event.data ?? {} });
  const out = await client.send(new PublishCommand(params));
  return { published: true, messageId: out.MessageId ?? null };
}
