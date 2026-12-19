// Bedrock assist Lambda (T-AWS-17): flag-OFF passthrough by default.
// Only when BEDROCK_ASSIST_ENABLED=true AND a model id is configured does
// it InvokeModel; every failure path returns candidates unchanged (the
// resolver never depends on Bedrock). Kill-switch = env flag.
import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import { assistCandidates, parseRanking } from './bedrock.mjs';

const client = new BedrockRuntimeClient({});
const ENABLED = process.env.BEDROCK_ASSIST_ENABLED === 'true';
const MODEL_ID = process.env.BEDROCK_MODEL_ID || '';

export async function handler(event) {
  const candidates = event?.candidates ?? [];
  const plan = assistCandidates({ enabled: ENABLED, modelId: MODEL_ID, candidates, query: event?.query ?? '' });
  if (!plan.assisted) return { assisted: false, reason: plan.reason, candidates };
  try {
    const out = await client.send(new InvokeModelCommand({
      modelId: MODEL_ID,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({ prompt: plan.prompt }),
    }));
    const text = new TextDecoder().decode(out.body ?? new Uint8Array());
    const ranked = parseRanking(text, candidates);
    return { assisted: true, candidates: ranked.length ? [...ranked, ...candidates.filter((c) => !ranked.includes(c))] : candidates };
  } catch {
    return { assisted: false, reason: 'model_invocation_failed', candidates };
  }
}
