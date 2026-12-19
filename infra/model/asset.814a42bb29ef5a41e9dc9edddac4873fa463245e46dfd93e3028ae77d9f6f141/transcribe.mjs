// Transcribe port logic (T-AWS-09 / FR-AWS-004, T-060 spike contract).
// Region rulings (T-AWS-02, region-service-matrix): batch ta-IN + en-IN
// validated; streaming en-IN only. This module builds batch job params,
// validates the language/mode ruling, parses results, and scores goldens
// (TC-VOI harness) — the live golden accuracy run needs real shop audio
// at deploy time. Streaming is never requested unless mode='streaming'
// AND language is en-IN (otherwise the documented fallback is batch).

export const BATCH_LANGUAGES = ['ta-IN', 'en-IN'];
export const STREAMING_LANGUAGES = ['en-IN'];

export function validateLanguageMode(languageCode, mode = 'batch') {
  if (mode === 'streaming') {
    return STREAMING_LANGUAGES.includes(languageCode)
      ? { ok: true, mode, languageCode }
      : { ok: false, mode: 'batch', languageCode, fallback: 'batch', reason: 'streaming_not_validated_for_language' };
  }
  return BATCH_LANGUAGES.includes(languageCode)
    ? { ok: true, mode, languageCode }
    : { ok: false, mode, languageCode, reason: 'language_not_validated' };
}

// Parse an audio object key audio/{shopId}/{draftId}/{file} from an S3
// ObjectCreated event (or SQS-wrapped EventBridge event).
export function parseAudioKey(key) {
  const parts = String(key ?? '').split('/');
  if (parts[0] !== 'audio' || parts.length < 4 || !parts[1] || !parts[2]) return null;
  return { shopId: parts[1], draftId: parts[2], fileName: parts.slice(3).join('/') };
}

export function buildStartJobParams({ stage = 'dev', mediaUri, outputBucket, outputKey, languageCode = 'ta-IN', jobId }) {
  const ruling = validateLanguageMode(languageCode, 'batch');
  if (!ruling.ok) throw new Error(`language_not_validated: ${languageCode}`);
  if (!mediaUri || !outputBucket || !outputKey || !jobId) throw new Error('mediaUri, outputBucket, outputKey and jobId are required');
  return {
    TranscriptionJobName: `kassist-${stage}-${jobId}`,
    LanguageCode: languageCode,
    MediaFormat: mediaUri.split('.').pop().toLowerCase().replace('m4a', 'mp4'),
    Media: { MediaFileUri: mediaUri },
    OutputBucketName: outputBucket,
    OutputKey: outputKey,
    Settings: { ShowSpeakerLabels: false, MaxSpeakerLabels: 1 },
  };
}

// Parse a Transcribe batch result JSON -> plain text + timed segments.
export function parseTranscriptResult(json) {
  const results = json?.results ?? {};
  const transcript = results.transcripts?.[0]?.transcript ?? '';
  const segments = (results.items ?? [])
    .filter((i) => i.type === 'pronunciation' && i.alternatives?.[0]?.content)
    .map((i) => ({
      text: i.alternatives[0].content,
      start: Number(i.start_time ?? 0),
      end: Number(i.end_time ?? 0),
      confidence: Number(i.alternatives[0].confidence ?? 0),
    }));
  return { text: transcript, segments };
}

// Golden-set scoring (T-060/TC-VOI): word error rate + quantity-token recall.
export function scoreTranscript(expectedText, actualText) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  const expected = norm(expectedText);
  const actual = norm(actualText);
  // Levenshtein over word sequences.
  const dp = Array.from({ length: expected.length + 1 }, (_, i) => [i, ...Array(actual.length).fill(0)]);
  for (let j = 0; j <= actual.length; j++) dp[0][j] = j;
  for (let i = 1; i <= expected.length; i++) {
    for (let j = 1; j <= actual.length; j++) {
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + (expected[i - 1] === actual[j - 1] ? 0 : 1),
      );
    }
  }
  const errors = dp[expected.length][actual.length];
  const wer = expected.length ? errors / expected.length : 0;
  const qty = (words) => words.filter((w) => /^\d+(\.\d+)?$/.test(w) || ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'].includes(w));
  const expectedQty = qty(expected);
  const actualSet = new Set(qty(actual));
  const qtyRecall = expectedQty.length ? expectedQty.filter((q) => actualSet.has(q)).length / expectedQty.length : 1;
  return { wer, errors, expectedWords: expected.length, qtyRecall };
}
