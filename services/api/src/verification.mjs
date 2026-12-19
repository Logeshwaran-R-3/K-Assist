// Automatic shop verification (revised onboarding workflow, supersedes the
// former administrator-queue verification):
//   1. Mobile number + OTP proves phone control (Cognito Business pool).
//   2. Shop details: name, category, location (address or device pin).
//   3. Background check:
//      - GSTIN provided -> looked up in the GSTIN registry. In production
//        that table is populated from GST records; for now it is seeded
//        with TEST GSTINs (gstin_registry migration 0002 / TEST_GSTIN_REGISTRY
//        below, mirrored in apps/mobile/public/data.js until the Aurora
//        swap). Found + Active -> Verified.
//      - No GSTIN -> photo + name + location alone are sufficient: all
//        three present -> Verified.
//   4. Uncertain/mismatched submissions are Flagged (status
//      'Requires Review', the existing DB enum value) with machine-readable
//      reasons, and flagged shops cannot transact until corrected and
//      resubmitted (BR-12 gate stays in callers).
// Pharmacy category stays behind the regulatory gate (BR-15/OD-06).
// Production ports (T-024/T-025, FR-ONB-009) are appended below: a GSTIN
// provider port (GSP adapter; the test registry is the fake adapter for
// dev/CI) and machine photo checks (board-name OCR, EXIF/address
// distance, duplicate hash). Port outages flag — they never verify.
import { haversineKm } from './supplier.mjs';
import { normalizeText } from './catalogue.mjs';

export const GSTIN_FORMAT_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

// TEST seed only — mirrors db/migrations/0002_gstin_registry.up.sql and
// window.KASSIST_TEST_GSTINS in apps/mobile/public/data.js. A test that
// reads all three guards drift. Replace with the Aurora gstin_registry
// lookup when T-AWS-04 lands; never treat these as real GSTINs.
export const TEST_GSTIN_REGISTRY = [
  { gstin: '33ABCDE1234F1Z5', legalName: 'Meenakshi Stores', tradeName: 'Meenakshi Stores', status: 'Active' },
  { gstin: '33AAKCS9999F1Z5', legalName: 'Sri Lakshmi Traders', tradeName: 'Sri Lakshmi Traders', status: 'Active' },
  { gstin: '33PQRSK4567M1Z8', legalName: 'Anbu Provision Store', tradeName: 'Anbu Provision Store', status: 'Active' },
];

export function normalizeGstin(value) {
  return String(value ?? '').trim().toUpperCase().replace(/\s/g, '');
}

function registryGstins(registry) {
  const source = registry ?? TEST_GSTIN_REGISTRY;
  const active = (record) => !record || typeof record !== 'object' || record.status !== 'Cancelled';
  if (source instanceof Map) return new Set([...source.entries()].filter(([, r]) => active(r)).map(([k]) => normalizeGstin(k)));
  if (source instanceof Set) return new Set([...source].map(normalizeGstin));
  if (Array.isArray(source)) {
    return new Set(source.filter(active).map((r) => normalizeGstin(typeof r === 'string' ? r : r.gstin)));
  }
  if (typeof source === 'object') return new Set(Object.keys(source).map(normalizeGstin));
  return new Set();
}

// input: {gstin?, shopName?, address?, lat?, lng?, photoRef?, photoAttached?, category?}
// registry: Map/Set/array/object of GSTIN records (defaults to the test seed).
// returns: {status:'Verified'|'Requires Review', method, reasons[], gstin}
export function evaluateShopVerification(input = {}, registry) {
  const gstin = normalizeGstin(input.gstin);
  const shopName = String(input.shopName ?? input.shopname ?? '').trim();
  const hasLocation = Boolean(
    String(input.address ?? input.locationText ?? '').trim()
    || (Number.isFinite(input.lat) && Number.isFinite(input.lng)),
  );
  const hasPhoto = Boolean(input.photoRef || input.shopPhotoRef || input.photoAttached);

  if (input.category === 'Pharmacy') {
    return { status: 'Requires Review', method: 'REGULATORY_GATE', reasons: ['pharmacy_regulatory_gate'], gstin: gstin || null };
  }
  if (gstin) {
    if (!GSTIN_FORMAT_RE.test(gstin)) {
      return { status: 'Requires Review', method: 'GSTIN_DB', reasons: ['gstin_format_invalid'], gstin };
    }
    return registryGstins(registry).has(gstin)
      ? { status: 'Verified', method: 'GSTIN_DB', reasons: ['gstin_found_in_test_registry'], gstin }
      : { status: 'Requires Review', method: 'GSTIN_DB', reasons: ['gstin_not_in_test_registry'], gstin };
  }
  const reasons = [];
  if (!hasPhoto) reasons.push('missing_shop_photo');
  if (!shopName) reasons.push('missing_shop_name');
  if (!hasLocation) reasons.push('missing_location');
  return reasons.length
    ? { status: 'Requires Review', method: 'PHOTO_NAME_LOCATION', reasons, gstin: null }
    : { status: 'Verified', method: 'PHOTO_NAME_LOCATION', reasons: ['photo_name_location_complete'], gstin: null };
}

// ---------- T-024: GSTIN verification port (GSTN via licensed GSP) ----------

function findRegistryRecord(registry, gstin) {
  const source = registry ?? TEST_GSTIN_REGISTRY;
  if (source instanceof Map) return source.get(gstin) ?? null;
  const list = Array.isArray(source) ? source : Object.values(source ?? {});
  return list.find((r) => typeof r === 'object' && normalizeGstin(r.gstin) === gstin) ?? null;
}

export function createTestGstinPort(registry) {
  return {
    source: 'TEST_REGISTRY',
    async lookup(gstin) {
      const record = findRegistryRecord(registry, normalizeGstin(gstin));
      return record ? { ...record, source: 'TEST_REGISTRY', fetchedAt: new Date().toISOString() } : null;
    },
  };
}

export function createGspGstinPort({ baseUrl, apiKey, fetchImpl = globalThis.fetch }) {
  if (!baseUrl) throw new Error('GSP port requires baseUrl (operator-supplied GSTIN_PROVIDER_URL)');
  return {
    source: 'GSP',
    async lookup(gstin) {
      const res = await fetchImpl(`${String(baseUrl).replace(/\/$/, '')}/gstin/${encodeURIComponent(normalizeGstin(gstin))}`, {
        headers: { authorization: `Bearer ${apiKey ?? ''}`, accept: 'application/json' },
      });
      if (!res.ok) throw new Error(`gstin_provider_unavailable:${res.status}`);
      const body = await res.json();
      return {
        gstin: normalizeGstin(body.gstin ?? gstin),
        legalName: body.legalName ?? body.legal_name ?? null,
        tradeName: body.tradeName ?? body.trade_name ?? null,
        status: body.status ?? null,
        registrationDate: body.registrationDate ?? body.registration_date ?? null,
        source: 'GSP',
        fetchedAt: new Date().toISOString(),
      };
    },
  };
}

const isActiveStatus = (s) => ['active', 'act'].includes(String(s ?? '').trim().toLowerCase());

export async function evaluateGstinWithPort(input = {}, port) {
  const gstin = normalizeGstin(input.gstin);
  const shopName = String(input.shopName ?? input.shopname ?? '').trim();
  const flagged = (reasons, record = null) => ({ status: 'Requires Review', method: 'GSTIN_DB', reasons, gstin, record });
  if (!GSTIN_FORMAT_RE.test(gstin)) return flagged(['gstin_format_invalid']);
  let record;
  try {
    record = await port.lookup(gstin);
  } catch {
    return flagged(['gstin_provider_unavailable']); // outage never verifies
  }
  if (!record) return flagged(['gstin_not_found']);
  const auditRecord = {
    legalName: record.legalName ?? null, tradeName: record.tradeName ?? null,
    status: record.status ?? null, registrationDate: record.registrationDate ?? null,
    source: record.source ?? port.source ?? 'GSP', fetchedAt: record.fetchedAt ?? null,
  };
  if (!isActiveStatus(record.status)) return flagged(['gstin_not_active'], auditRecord);
  const wanted = normalizeText(shopName);
  const candidates = [record.tradeName, record.legalName].filter(Boolean).map(normalizeText);
  if (wanted && candidates.includes(wanted)) {
    return { status: 'Verified', method: 'GSTIN_DB', reasons: ['gstin_verified', `source_${auditRecord.source}`], gstin, record: auditRecord };
  }
  return flagged(['gstin_name_mismatch'], auditRecord);
}

// ---------- T-025: non-GSTIN photo checks ----------

export async function evaluatePhotoChecks(input = {}, ports, { existingPhotoHashes = [], maxDistanceKm = 2 } = {}) {
  const shopName = String(input.shopName ?? input.shopname ?? '').trim();
  const address = String(input.address ?? input.locationText ?? '').trim();
  const hasPin = Number.isFinite(input.lat) && Number.isFinite(input.lng);
  const photoRef = input.photoRef || input.shopPhotoRef || null;
  const missing = [];
  if (!photoRef) missing.push('missing_shop_photo');
  if (!shopName) missing.push('missing_shop_name');
  if (!address && !hasPin) missing.push('missing_location');
  if (missing.length) return { status: 'Requires Review', method: 'PHOTO_NAME_LOCATION', reasons: missing, gstin: null, checks: {} };

  const reasons = [];
  const checks = {};
  // Board-name OCR vs entered shop name.
  try {
    if (typeof ports?.ocrBoardName !== 'function') throw new Error('ocr port not configured');
    const ocr = await ports.ocrBoardName(photoRef);
    if (!ocr) reasons.push('board_name_unreadable');
    else {
      checks.boardName = { ocr, match: normalizeText(ocr) === normalizeText(shopName) };
      if (!checks.boardName.match) reasons.push('board_name_mismatch');
    }
  } catch {
    reasons.push('board_name_check_unavailable');
  }
  // Device pin vs geocoded address distance.
  if (hasPin && address) {
    try {
      if (typeof ports?.geocode !== 'function') throw new Error('geocode port not configured');
      const geo = await ports.geocode(address);
      if (!geo) reasons.push('location_check_unavailable');
      else {
        const distanceKm = Math.round(haversineKm({ lat: input.lat, lng: input.lng }, geo) * 100) / 100;
        checks.locationDistanceKm = distanceKm;
        if (distanceKm > maxDistanceKm) reasons.push('location_mismatch');
      }
    } catch {
      reasons.push('location_check_unavailable');
    }
  }
  // Duplicate photo (hash) detection.
  try {
    if (typeof ports?.photoHash !== 'function') throw new Error('hash port not configured');
    const hash = await ports.photoHash(photoRef);
    checks.photoHash = hash ?? null;
    if (hash && existingPhotoHashes.includes(hash)) reasons.push('duplicate_photo');
  } catch {
    reasons.push('duplicate_check_unavailable');
  }
  return reasons.length
    ? { status: 'Requires Review', method: 'PHOTO_NAME_LOCATION', reasons, gstin: null, checks }
    : { status: 'Verified', method: 'PHOTO_NAME_LOCATION', reasons: ['photo_checks_passed'], gstin: null, checks };
}

// Async evaluator used by the route when ports are configured; falls
// back to the synchronous test-registry/trio evaluation otherwise.
export async function evaluateShopVerificationAsync(input = {}, { registry, gstinPort, photoPorts, existingPhotoHashes } = {}) {
  if (input.category === 'Pharmacy') return evaluateShopVerification(input, registry);
  const gstin = normalizeGstin(input.gstin);
  if (gstin) {
    return gstinPort ? evaluateGstinWithPort(input, gstinPort) : evaluateShopVerification(input, registry);
  }
  return photoPorts ? evaluatePhotoChecks(input, photoPorts, { existingPhotoHashes }) : evaluateShopVerification(input, registry);
}
