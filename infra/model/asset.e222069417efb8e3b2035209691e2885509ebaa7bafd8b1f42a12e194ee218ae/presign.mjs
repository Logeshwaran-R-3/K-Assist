// Presign authorization + key policy (T-AWS-05, FR-AWS-002, SDD §24/§29).
// Pure logic shared by the presign Lambda (index.mjs) and unit tests.
// Clients never hold AWS keys: the Lambda signs short-lived (<=900s) URLs
// only after these checks pass. Canonical prefixes (SDD §29 layout):
//   shops/{shopId}/shop-photo|verification/, registers/{shopId}/{batchId}/,
//   receipts/{shopId}/{batchId}/, discrepancy/{shopId}/{orderId}/,
//   catalogue/proposals/{shopId}/, audio/{shopId}/{draftId}/
// Shop scope is resolved server-side from Aurora memberships in AWS; here
// the principal's shopIds mirror that resolution (same contract as the API
// skeleton). There is no Admin bypass.

export class PresignError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MB = 1024 * 1024;
const SEGMENT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export const UPLOAD_KINDS = {
  shopPhoto: {
    prefix: (shopId) => `shops/${shopId}/shop-photo/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp'],
    maxBytes: 10 * MB,
  },
  verificationDoc: {
    prefix: (shopId) => `shops/${shopId}/verification/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp', '.pdf'],
    maxBytes: 15 * MB,
  },
  register: {
    prefix: (shopId, subId) => `registers/${shopId}/${subId}/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp', '.pdf'],
    maxBytes: 25 * MB,
    requiresSubId: true,
  },
  receipt: {
    prefix: (shopId, subId) => `receipts/${shopId}/${subId}/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp', '.pdf'],
    maxBytes: 25 * MB,
    requiresSubId: true,
  },
  discrepancy: {
    prefix: (shopId, subId) => `discrepancy/${shopId}/${subId}/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp'],
    maxBytes: 15 * MB,
    requiresSubId: true,
  },
  catalogueProposal: {
    prefix: (shopId) => `catalogue/proposals/${shopId}/`,
    contentTypes: ['image/jpeg', 'image/png', 'image/webp'],
    extensions: ['.jpg', '.jpeg', '.png', '.webp'],
    maxBytes: 10 * MB,
  },
  audio: {
    prefix: (shopId, subId) => `audio/${shopId}/${subId}/`,
    contentTypes: ['audio/mp4', 'audio/x-m4a', 'audio/mpeg', 'audio/webm', 'audio/aac', 'audio/ogg', 'video/mp4'],
    extensions: ['.m4a', '.mp3', '.webm', '.aac', '.ogg', '.mp4'],
    maxBytes: 25 * MB,
    requiresSubId: true,
  },
};

export const PRESIGN_TTL_SECONDS = 900; // SDD §24: presigned PUT/GET <= 15 min

function shopsOf(principal) {
  return principal.shopIds ?? (principal.shopId ? [principal.shopId] : []);
}

function requireShopScope(principal, shopId) {
  if (!principal || !principal.userId) throw new PresignError(401, 'UNAUTHENTICATED', 'Authentication required');
  if (principal.status === 'Suspended') throw new PresignError(403, 'SUSPENDED', 'This account is suspended');
  if (!SEGMENT_RE.test(String(shopId ?? ''))) throw new PresignError(400, 'VALIDATION', 'shopId is required and must be a safe segment');
  if (!shopsOf(principal).includes(shopId)) throw new PresignError(403, 'FORBIDDEN', 'Outside shop scope');
}

function extensionOf(fileName, kind) {
  const name = String(fileName ?? '');
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot).toLowerCase() : '';
  if (!UPLOAD_KINDS[kind].extensions.includes(ext)) {
    throw new PresignError(400, 'VALIDATION', `File extension ${ext || '(none)'} is not allowed for ${kind}`);
  }
  return ext;
}

// Authorize a PUT presign. Returns the canonical object key to sign.
// subId = batchId (register/receipt), orderId (discrepancy), draftId (audio).
export function authorizePresignPut({ principal, kind, shopId, subId, contentType, contentLength, fileName, uuid }) {
  requireShopScope(principal, shopId);
  const spec = UPLOAD_KINDS[kind];
  if (!spec) throw new PresignError(400, 'VALIDATION', `Unknown upload kind: ${kind}`);
  if (spec.requiresSubId && !SEGMENT_RE.test(String(subId ?? ''))) {
    throw new PresignError(400, 'VALIDATION', `${kind} requires a valid sub-resource id (batch/order/draft)`);
  }
  if (!spec.contentTypes.includes(contentType)) {
    throw new PresignError(400, 'VALIDATION', `Content-Type ${contentType} is not allowed for ${kind}`);
  }
  if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > spec.maxBytes) {
    throw new PresignError(400, 'VALIDATION', `Content-Length must be 1..${spec.maxBytes} bytes for ${kind}`);
  }
  const ext = extensionOf(fileName, kind);
  const id = String(uuid ?? '');
  if (!SEGMENT_RE.test(id)) throw new PresignError(400, 'VALIDATION', 'uuid must be a safe segment');
  return { kind, bucketKind: 'docs', key: `${spec.prefix(shopId, subId)}${id}${ext}`, expiresIn: PRESIGN_TTL_SECONDS };
}

const KEY_KINDS = [
  ['shops/', 'shop', 2], // shops/{shopId}/...
  ['registers/', 'register', 2],
  ['receipts/', 'receipt', 2],
  ['discrepancy/', 'discrepancy', 2],
  ['catalogue/proposals/', 'catalogueProposal', 1],
  ['audio/', 'audio', 2],
];

// Authorize a GET presign for an existing object: the key must sit under a
// shop-scoped prefix belonging to the principal's shop.
export function authorizePresignGet({ principal, kind, shopId, key }) {
  requireShopScope(principal, shopId);
  const spec = UPLOAD_KINDS[kind];
  if (!spec) throw new PresignError(400, 'VALIDATION', `Unknown download kind: ${kind}`);
  const keyStr = String(key ?? '');
  if (!keyStr.startsWith(`shops/${shopId}/`) && !keyStr.startsWith(`registers/${shopId}/`)
    && !keyStr.startsWith(`receipts/${shopId}/`) && !keyStr.startsWith(`discrepancy/${shopId}/`)
    && !keyStr.startsWith(`catalogue/proposals/${shopId}/`) && !keyStr.startsWith(`audio/${shopId}/`)) {
    throw new PresignError(403, 'FORBIDDEN', 'Object key is outside the principal shop scope');
  }
  if (kind === 'shopPhoto' && !keyStr.startsWith(`shops/${shopId}/shop-photo/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'verificationDoc' && !keyStr.startsWith(`shops/${shopId}/verification/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'catalogueProposal' && !keyStr.startsWith(`catalogue/proposals/${shopId}/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'register' && !keyStr.startsWith(`registers/${shopId}/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'receipt' && !keyStr.startsWith(`receipts/${shopId}/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'discrepancy' && !keyStr.startsWith(`discrepancy/${shopId}/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  if (kind === 'audio' && !keyStr.startsWith(`audio/${shopId}/`)) throw new PresignError(403, 'FORBIDDEN', 'Object kind does not match key prefix');
  return { kind, key: keyStr, expiresIn: PRESIGN_TTL_SECONDS };
}

// Completion validation for uploaded objects (validator Lambda decision).
// ACCEPT only when the key pattern, content type, extension and size all
// match the kind spec; otherwise FLAG with reasons (object stays private;
// scan/moderation wiring lands with T-AWS-06/T-162).
export function validateUploadedObject({ key, contentType, contentLength }) {
  const reasons = [];
  const parts = String(key ?? '').split('/');
  const root = parts[0] === 'catalogue' && parts[1] === 'proposals' ? 'catalogue/proposals' : parts[0];
  const entry = KEY_KINDS.find(([p]) => p === `${root}/`);
  if (!entry) return { decision: 'FLAG', reasons: ['unknown_prefix'] };
  const [, kind] = entry;
  const shopId = root === 'catalogue/proposals' ? parts[2] : parts[1];
  if (!shopId || !SEGMENT_RE.test(shopId)) reasons.push('invalid_shop_segment');
  const specKind = kind === 'shop' ? (parts[2] === 'shop-photo' ? 'shopPhoto' : parts[2] === 'verification' ? 'verificationDoc' : 'shopPhoto') : kind;
  const spec = UPLOAD_KINDS[specKind];
  if (kind === 'shop' && parts[2] !== 'shop-photo' && parts[2] !== 'verification') reasons.push('unknown_shop_prefix');
  if (!spec.contentTypes.includes(contentType)) reasons.push('content_type_mismatch');
  const dot = String(key).lastIndexOf('.');
  const ext = dot >= 0 ? String(key).slice(dot).toLowerCase() : '';
  if (!spec.extensions.includes(ext)) reasons.push('extension_mismatch');
  if (!Number.isFinite(contentLength) || contentLength <= 0 || contentLength > spec.maxBytes) reasons.push('size_out_of_bounds');
  return reasons.length
    ? { decision: 'FLAG', kind: specKind, shopId: shopId ?? null, reasons }
    : { decision: 'ACCEPT', kind: specKind, shopId };
}
