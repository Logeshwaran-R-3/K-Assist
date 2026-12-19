// Transcribe consumer Lambda (T-AWS-09): stt-jobs SQS records (S3
// ObjectCreated via EventBridge) -> StartTranscriptionJob (batch).
// Skeleton boundary: job completion handling (poll/EventBridge
// Transcribe state-change -> draft builder) lands with T-060/T-061 when
// golden accuracy is measured on real audio; here we submit + log.
// Set TRANSCRIBE_ENABLED=false to park submissions (fallback ruling:
// manual entry) without undeploying.
import { TranscribeClient, StartTranscriptionJobCommand } from '@aws-sdk/client-transcribe';
import { buildStartJobParams, parseAudioKey, validateLanguageMode } from './transcribe.mjs';

const client = new TranscribeClient({});
const BUCKET = process.env.DOCS_BUCKET_NAME;
const STAGE = process.env.STAGE ?? 'dev';
const ENABLED = process.env.TRANSCRIBE_ENABLED !== 'false';

function objectKeyOf(record) {
  try {
    const body = JSON.parse(record.body ?? '{}');
    return body?.detail?.object?.key ?? body?.object?.key ?? body?.key ?? null;
  } catch { return null; }
}

export async function handler(event) {
  const results = [];
  for (const record of event?.Records ?? []) {
    const key = objectKeyOf(record);
    const parsed = key ? parseAudioKey(key) : null;
    if (!parsed) { results.push({ key, decision: 'SKIP', reason: 'not_an_audio_key' }); continue; }
    const languageCode = record?.messageAttributes?.languageCode?.stringValue ?? 'ta-IN';
    const ruling = validateLanguageMode(languageCode, 'batch');
    if (!ruling.ok) { results.push({ key, decision: 'FLAG', reason: ruling.reason }); continue; }
    if (!ENABLED) { results.push({ key, decision: 'PARKED', reason: 'transcribe_disabled_manual_fallback' }); continue; }
    const outputKey = `audio/${parsed.shopId}/${parsed.draftId}/transcript.json`;
    const params = buildStartJobParams({
      stage: STAGE, mediaUri: `s3://${BUCKET}/${key}`, outputBucket: BUCKET, outputKey,
      languageCode, jobId: record.messageId ?? `${parsed.shopId}-${parsed.draftId}`,
    });
    await client.send(new StartTranscriptionJobCommand(params));
    results.push({ key, decision: 'SUBMITTED', jobName: params.TranscriptionJobName, languageCode });
  }
  console.log(JSON.stringify({ type: 'transcribe_submit', results }));
  return { results };
}
