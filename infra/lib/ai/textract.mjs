// Textract port logic (T-AWS-10 / FR-AWS-003, T-070 spike contract).
// Region rulings (T-AWS-02): Textract = English printed documents;
// Tamil handwriting is explicitly OUT of Textract support -> alt-OCR
// adapter or human transcription. Routing is decided from document
// hints + key prefix; the SFN workflow (T-AWS-11) consumes `route`.

export const ROUTES = { TEXTRACT: 'TEXTRACT', ALT_OCR: 'ALT_OCR', HUMAN: 'HUMAN' };

// hints: {languageCode?, script?, handwritten?, printed?} from app/classify.
export function classifyDocument({ key, hints = {} } = {}) {
  const lang = String(hints.languageCode ?? '');
  const script = String(hints.script ?? '').toLowerCase();
  if (hints.humanRequired) return { route: ROUTES.HUMAN, reason: 'caller_requested_human' };
  if (lang === 'ta-IN' || script.includes('tamil') || hints.handwritten === true || hints.printed === false) {
    return hints.altOcrAvailable
      ? { route: ROUTES.ALT_OCR, reason: 'tamil_or_handwritten_alt_ocr' }
      : { route: ROUTES.HUMAN, reason: 'tamil_or_handwritten_human_fallback' };
  }
  if (lang === 'en-IN' || lang === '' || hints.printed === true) {
    return { route: ROUTES.TEXTRACT, reason: 'english_printed_textract' };
  }
  return { route: ROUTES.HUMAN, reason: 'unclassified_document_human_fallback' };
}

export function buildAnalyzeParams({ bucket, key }) {
  if (!bucket || !key) throw new Error('bucket and key are required');
  return {
    Document: { S3Object: { Bucket: bucket, Name: key } },
    FeatureTypes: ['TABLES', 'FORMS'],
  };
}

// Parse AnalyzeDocument output -> review lines (confidence preserved;
// low-confidence lines are flagged for per-line retailer review, T-071).
export function parseAnalyzeResult(response, { minConfidence = 80 } = {}) {
  const blocks = response?.Blocks ?? [];
  const lines = [];
  for (const block of blocks) {
    if (block.BlockType !== 'LINE' && block.BlockType !== 'WORD') continue;
    if (block.BlockType === 'WORD' && block.Confidence !== undefined && lines.some((l) => l.text === block.Text)) continue;
    const confidence = Number(block.Confidence ?? 0);
    lines.push({ text: block.Text ?? '', confidence, needsReview: confidence < minConfidence });
  }
  // Prefer LINE blocks when present (avoid WORD duplication).
  const lineBlocks = blocks.filter((b) => b.BlockType === 'LINE');
  const count = lineBlocks.length || lines.length;
  return { lines, lineCount: count };
}

export function isOcrKey(key) {
  return /^(registers|receipts)\//.test(String(key ?? ''));
}
