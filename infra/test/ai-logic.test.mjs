// T-AWS-09/10/14/17 unit tests: Transcribe/Textract/Location/Bedrock port logic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateLanguageMode, parseAudioKey, buildStartJobParams, parseTranscriptResult, scoreTranscript } from '../lib/ai/transcribe.mjs';
import { classifyDocument, buildAnalyzeParams, parseAnalyzeResult, ROUTES } from '../lib/ai/textract.mjs';
import { buildGeocodeParams, parseGeocodeResult, geocodeOrFallback } from '../lib/ai/location.mjs';
import { assistCandidates, parseRanking } from '../lib/ai/bedrock.mjs';

test('Transcribe language ruling: batch ta/en, streaming en only with batch fallback', () => {
  assert.deepEqual(validateLanguageMode('ta-IN', 'batch').ok, true);
  assert.equal(validateLanguageMode('ta-IN', 'streaming').fallback, 'batch');
  assert.equal(validateLanguageMode('en-IN', 'streaming').ok, true);
  assert.equal(validateLanguageMode('hi-IN', 'batch').ok, false);
});

test('Transcribe job params + audio key parsing', () => {
  assert.deepEqual(parseAudioKey('audio/shop-1/draft-7/sale.m4a'), { shopId: 'shop-1', draftId: 'draft-7', fileName: 'sale.m4a' });
  assert.equal(parseAudioKey('shops/shop-1/x.jpg'), null);
  const params = buildStartJobParams({
    stage: 'dev', mediaUri: 's3://b/audio/shop-1/draft-7/sale.m4a', outputBucket: 'b',
    outputKey: 'audio/shop-1/draft-7/transcript.json', languageCode: 'ta-IN', jobId: 'm1',
  });
  assert.equal(params.TranscriptionJobName, 'kassist-dev-m1');
  assert.equal(params.LanguageCode, 'ta-IN');
  assert.equal(params.MediaFormat, 'mp4');
  assert.throws(() => buildStartJobParams({ mediaUri: 's3://b/x.m4a', outputBucket: 'b', outputKey: 'k', languageCode: 'fr-FR', jobId: 'm' }), /language_not_validated/);
});

test('Transcribe result parsing + golden scoring (WER / quantity recall)', () => {
  const parsed = parseTranscriptResult({ results: { transcripts: [{ transcript: 'two packets' }], items: [
    { type: 'pronunciation', start_time: '0.1', end_time: '0.3', alternatives: [{ content: 'two', confidence: '0.9' }] },
  ] } });
  assert.equal(parsed.text, 'two packets');
  assert.equal(parsed.segments[0].text, 'two');
  const perfect = scoreTranscript('two packets of sugar', 'two packets of sugar');
  assert.equal(perfect.wer, 0); assert.equal(perfect.qtyRecall, 1);
  const flawed = scoreTranscript('two packets of sugar', 'three packets sugar');
  assert.ok(flawed.wer > 0); assert.ok(flawed.qtyRecall < 1);
});

test('Textract routing: EN printed -> Textract; Tamil/handwritten -> alt OCR or human', () => {
  assert.equal(classifyDocument({ key: 'registers/s/b/x.jpg', hints: { languageCode: 'en-IN', printed: true } }).route, ROUTES.TEXTRACT);
  assert.equal(classifyDocument({ key: 'registers/s/b/x.jpg', hints: { languageCode: 'ta-IN', handwritten: true, altOcrAvailable: true } }).route, ROUTES.ALT_OCR);
  assert.equal(classifyDocument({ key: 'registers/s/b/x.jpg', hints: { languageCode: 'ta-IN', handwritten: true } }).route, ROUTES.HUMAN);
  assert.equal(classifyDocument({ key: 'k', hints: { humanRequired: true } }).route, ROUTES.HUMAN);
  assert.equal(buildAnalyzeParams({ bucket: 'b', key: 'k' }).FeatureTypes.includes('TABLES'), true);
  const parsed = parseAnalyzeResult({ Blocks: [
    { BlockType: 'LINE', Text: 'Sugar 2', Confidence: 95 },
    { BlockType: 'LINE', Text: '???', Confidence: 40 },
  ] });
  assert.equal(parsed.lineCount, 2);
  assert.equal(parsed.lines[1].needsReview, true);
});

test('Location: geocode hit + outage fallback (never fabricated coords)', () => {
  assert.deepEqual(buildGeocodeParams({ indexName: 'kassist-places', address: ' Madurai ' }).Text, 'Madurai');
  const hit = parseGeocodeResult({ Results: [{ Place: { Geometry: { Point: [78.12, 9.93] }, Label: 'Madurai' } }] });
  assert.deepEqual([hit.lat, hit.lng], [9.93, 78.12]);
  const miss = geocodeOrFallback({ Results: [] });
  assert.equal(miss.geocoded, false);
  assert.equal(miss.lat, null);
  assert.equal(miss.discoveryRadiusReduced, true);
});

test('Bedrock assist: flag OFF is exact passthrough; ranking parse is bounded', () => {
  const candidates = [{ id: 'a', displayName: 'Sugar 1kg' }, { id: 'b', displayName: 'Sugar 500g' }];
  const off = assistCandidates({ enabled: false, modelId: 'm', candidates, query: 'sugar' });
  assert.equal(off.assisted, false);
  assert.deepEqual(off.candidates, candidates);
  const noModel = assistCandidates({ enabled: true, modelId: '', candidates, query: 'sugar' });
  assert.equal(noModel.reason, 'model_not_configured');
  assert.deepEqual(parseRanking('2,1', candidates).map((c) => c.id), ['b', 'a']);
  assert.deepEqual(parseRanking('garbage', candidates), []);
});
