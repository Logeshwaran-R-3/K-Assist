// Voice/OCR draft parsing (T-060/T-062/T-070 backend slices, SDD §13/§14):
// quantity parser for EN/TA code-mixed number words + units, draft-line
// builder over the catalogue resolver (C-06), and the golden-set harness
// used to score STT/OCR spike fixtures. Provider accuracy spikes
// (Transcribe ta-IN modes, Textract routing) run against the infra AI
// ports; this module is the deterministic parse/resolve core they feed.
// Drafts always pass a confirm screen (BR-04) — parsing never commits.
import { resolveCatalogue } from './catalogue.mjs';

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7,
  eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, half: 0.5, quarter: 0.25,
  // Tamil number words (code-mixed, romanised — minor-scope per T-062)
  onnu: 1, rendu: 2, irandu: 2, moonu: 3, naalu: 4, anju: 5, aaru: 6, ezhu: 7, ettu: 8, onbadhu: 9, pathu: 10,
};
const UNIT_ALIASES = {
  kg: 'kg', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg',
  g: 'g', gram: 'g', grams: 'g',
  litre: 'litre', liter: 'litre', litres: 'litre', liters: 'litre', l: 'litre',
  ml: 'ml', millilitre: 'ml', millilitres: 'ml',
  piece: 'piece', pieces: 'piece', pc: 'piece', pcs: 'piece',
  packet: 'packet', packets: 'packet', pack: 'packet', packs: 'packet',
  box: 'box', boxes: 'box', dozen: 'dozen',
};

function parseNumberToken(token) {
  const t = String(token).toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t);
  return NUMBER_WORDS[t] ?? null;
}

// parseQuantityText('two kg atta, 500 g sugar and onnu litre milk')
//   -> [{qty:2, unit:'kg', text:'atta'}, {qty:500, unit:'g', text:'sugar'}, ...]
export function parseQuantityText(text) {
  const segments = String(text ?? '')
    .split(/[,;\n+]|\s+and\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
  const lines = [];
  for (const segment of segments) {
    const tokens = segment.split(/\s+/);
    let qty = null;
    let unit = null;
    const rest = [];
    for (const token of tokens) {
      const clean = token.toLowerCase().replace(/[^a-z0-9.]/g, '');
      if (qty === null) {
        const n = parseNumberToken(clean);
        if (n !== null) { qty = n; continue; }
      }
      if (unit === null && UNIT_ALIASES[clean]) { unit = UNIT_ALIASES[clean]; continue; }
      rest.push(token);
    }
    if (qty === null) continue;
    if (unit === 'dozen') { qty *= 12; unit = 'piece'; }
    lines.push({ qty, unit: unit ?? 'piece', text: rest.join(' ').trim() });
  }
  return lines;
}

// Builds confirm-screen draft lines: parse + catalogue resolution per
// line. Unresolved/Ambiguous lines stay explicit for retailer fixing.
export async function parseDraftText(text, catalogue = null, hints = {}) {
  const lines = [];
  for (const line of parseQuantityText(text)) {
    const resolution = catalogue
      ? await resolveCatalogue(catalogue, { text: line.text, hints })
      : { status: 'Unresolved', variant: null, candidates: [] };
    lines.push({
      rawText: line.text,
      qty: line.qty,
      unit: line.unit,
      resolution: resolution.status,
      variantId: resolution.variant?.variantId ?? null,
      candidates: resolution.candidates.map((c) => c.variantId),
    });
  }
  return lines;
}

// OCR register-line normalisation (T-070 harness input shape):
// {name, qtyText, rateText} -> {name, qty, ratePaise}
export function normalizeRegisterLine({ name, qtyText, rateText }) {
  const parsed = parseQuantityText(qtyText ?? '');
  const qty = parsed[0]?.qty ?? (Number.isFinite(Number(qtyText)) ? Number(qtyText) : null);
  const cleaned = String(rateText ?? '').replace(/[₹Rs,]/gi, '').trim();
  const rupees = Number(cleaned);
  return {
    name: String(name ?? '').trim(),
    qty,
    ratePaise: Number.isFinite(rupees) && cleaned !== '' ? Math.round(rupees * 100) : null,
  };
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

// Golden-set harness: score a function against labelled fixtures.
// cases: [{name, input, expected}] — expected compared by stable JSON.
export async function runGoldenCases(cases, evaluate) {
  const failures = [];
  let passed = 0;
  for (const c of cases) {
    const actual = await evaluate(c.input);
    if (stableStringify(actual) === stableStringify(c.expected)) passed += 1;
    else failures.push({ name: c.name, expected: c.expected, actual });
  }
  return { total: cases.length, passed, failed: cases.length - passed, failures };
}
