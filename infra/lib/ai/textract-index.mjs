// OCR consumer Lambda (T-AWS-10): ocr-followup SQS records ->
// classify route (textract.mjs) -> Textract AnalyzeDocument for the
// TEXTRACT route; ALT_OCR/HUMAN routes are logged + returned for the
// SFN workflow (T-AWS-11) to drive (alt adapter needs the operator
// secret in ALT_OCR_SECRET_ARN; human task-token flow is SFN-owned).
import { TextractClient, AnalyzeDocumentCommand } from '@aws-sdk/client-textract';
import { classifyDocument, buildAnalyzeParams, parseAnalyzeResult, isOcrKey } from './textract.mjs';

const client = new TextractClient({});
const BUCKET = process.env.DOCS_BUCKET_NAME;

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
    if (!key || !isOcrKey(key)) { results.push({ key, decision: 'SKIP', reason: 'not_an_ocr_key' }); continue; }
    const hints = record?.messageAttributes?.hints?.stringValue ? JSON.parse(record.messageAttributes.hints.stringValue) : {};
    const { route, reason } = classifyDocument({ key, hints: { ...hints, altOcrAvailable: Boolean(process.env.ALT_OCR_SECRET_ARN) } });
    if (route !== 'TEXTRACT') { results.push({ key, decision: 'ROUTED', route, reason }); continue; }
    const out = await client.send(new AnalyzeDocumentCommand(buildAnalyzeParams({ bucket: BUCKET, key })));
    const { lines, lineCount } = parseAnalyzeResult(out);
    results.push({ key, decision: 'EXTRACTED', route, reason, lineCount, needsReview: lines.filter((l) => l.needsReview).length });
  }
  console.log(JSON.stringify({ type: 'ocr_extract', results }));
  return { results };
}
