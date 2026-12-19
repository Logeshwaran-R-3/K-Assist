// Completion validator Lambda (T-AWS-05): S3 ObjectCreated handler.
// Validates key pattern/content-type/extension/size via presign.mjs and
// logs one structured decision line per object to CloudWatch. Objects are
// private by default (Block Public Access + SSE-KMS) regardless of the
// decision; malware scanning / image moderation and Aurora status wiring
// land with T-AWS-06/T-162 — FLAG here never deletes or unblocks anything.
import { validateUploadedObject } from './presign.mjs';

export async function handler(event) {
  const records = event?.Records ?? [];
  const decisions = [];
  for (const record of records) {
    const s3 = record?.s3 ?? {};
    const key = decodeURIComponent(String(s3.object?.key ?? '').replace(/\+/g, ' '));
    const decision = validateUploadedObject({
      key,
      contentType: s3.object?.contentType ?? record?.contentType ?? '',
      contentLength: Number(s3.object?.size ?? NaN),
    });
    decisions.push({ key, bucket: s3.bucket?.bucketArn ?? null, ...decision });
    console.log(JSON.stringify({ type: 'upload_validation', key, decision: decision.decision, kind: decision.kind ?? null, shopId: decision.shopId ?? null, reasons: decision.reasons ?? [] }));
  }
  return { processed: decisions.length, decisions };
}
