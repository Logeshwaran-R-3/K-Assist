// Canonical catalogue + alias resolver (T-040/041, SDD §12) and
// shop-variant bindings (T-043 slice, FR-CAT-005/007).
// Resolver law (C-06): identity hints (brand/pack/category) filter
// candidates BEFORE alias scoring settles anything — an alias hit that
// disagrees with a supplied hint is an ambiguous candidate, never an
// auto-pick. Shop-local provisional variants never enter other shops'
// resolver candidates.
import { ApiError, errors } from './authz.mjs';

export function createCatalogueStore() {
  return {
    products: new Map(),     // productId -> {id,name,brand,category,status}
    variants: new Map(),     // variantId -> {id,productId,packSize,packUnit,status,provisional,ownerShopId}
    aliases: new Map(),      // aliasId -> {id,variantId,alias,aliasNorm,language,status}
    shopVariants: new Map(), // `${shopId}|${variantId}` -> {pricePaise,threshold,provisional}
    seq: 0,
  };
}

// Async repository-backed: functions below take the catalogue repo
// (repositories.mjs `repos.catalogue`). The in-memory store remains the
// default backing until a catalogue Aurora migration lands.

// Normalisation (SDD §12): NFC, case-fold, trim/collapse whitespace,
// strip punctuation variants. Original text is preserved on the record.
export function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const productKey = (name, brand) => `${normalizeText(name)}|${normalizeText(brand)}`;
const variantKey = (productId, packSize, packUnit) => `${productId}|${String(packSize).toLowerCase()}|${String(packUnit).toLowerCase()}`;

function requireFields(record, fields, label) {
  for (const f of fields) {
    if (record?.[f] === undefined || record?.[f] === null || record?.[f] === '') {
      throw new ApiError(400, 'VALIDATION', `${label} requires ${f}`);
    }
  }
}

export async function addProduct(cat, { name, brand, category }) {
  requireFields({ name, brand }, ['name', 'brand'], 'product');
  const key = productKey(name, brand);
  for (const p of await cat.products.listAll()) {
    if (productKey(p.name, p.brand) === key) throw errors.conflict(`Product '${name}' (${brand}) already exists`);
  }
  const product = { id: cat.nextId('prod'), name, brand, category: category ?? null, status: 'Active' };
  return cat.products.insert(product);
}

export async function addVariant(cat, { productId, packSize, packUnit }) {
  requireFields({ productId, packSize, packUnit }, ['productId', 'packSize', 'packUnit'], 'variant');
  if (!(await cat.products.getById(productId))) throw errors.notFound(`No product ${productId}`);
  const key = variantKey(productId, packSize, packUnit);
  for (const v of await cat.variants.listAll()) {
    if (!v.provisional && variantKey(v.productId, v.packSize, v.packUnit) === key) {
      throw errors.conflict('Variant with this product+pack already exists (natural key)');
    }
  }
  const variant = { id: cat.nextId('var'), productId, packSize, packUnit, status: 'Active', provisional: false, ownerShopId: null };
  return cat.variants.insert(variant);
}

export async function deactivateVariant(cat, variantId) {
  const variant = await cat.variants.getById(variantId);
  if (!variant) throw errors.notFound(`No variant ${variantId}`);
  variant.status = 'Inactive';
  return cat.variants.save(variant);
}

export async function addAlias(cat, { variantId, alias, language = 'en', status = 'Approved' }) {
  requireFields({ variantId, alias }, ['variantId', 'alias'], 'alias');
  if (!(await cat.variants.getById(variantId))) throw errors.notFound(`No variant ${variantId}`);
  const record = { id: cat.nextId('alias'), variantId, alias, aliasNorm: normalizeText(alias), language, status };
  return cat.aliases.insert(record);
}

function productOf(productsById, variant) {
  return productsById.get(variant.productId) ?? { name: variantIdName(variant), brand: null, category: null };
}
function variantIdName(variant) {
  return `${variant.packSize} ${variant.packUnit}`;
}

function variantDisplayName(productsById, variant) {
  const p = productOf(productsById, variant);
  const base = variant.provisional ? (variant.displayName ?? p.name) : p.name;
  return `${base} ${variant.packSize} ${variant.packUnit}`.trim();
}

const PACK_UNIT_ALIASES = { l: 'litre', litre: 'litre', litres: 'litre', liter: 'litre', liters: 'litre' };
function normPackUnit(unit) {
  const s = String(unit ?? '').trim().toLowerCase();
  return PACK_UNIT_ALIASES[s] ?? s;
}
function samePackSize(a, b) {
  const sa = String(a ?? '').trim();
  const sb = String(b ?? '').trim();
  if (sa === sb) return true;
  const na = Number(sa);
  const nb = Number(sb);
  return Number.isFinite(na) && Number.isFinite(nb) && na === nb;
}
// Brands that carry no identity signal (absent, placeholder, or the
// seed catalogue's generic label) never disqualify a match on their own.
const GENERIC_BRAND_NORMS = new Set(['', 'unbranded']);

// FR-CAT-007 mapped case: an Add-Item proposal that duplicates a known
// grocery item must bind to the canonical Active variant (biddable and
// supplier-stockable) instead of minting a shop-local provisional that
// can never be bid on. Conservative by design: exact normalized
// name + pack, brand must agree when the proposer supplied a real one,
// and only a UNIQUE Active match maps — ambiguity falls through to the
// provisional path so genuinely unmappable items stay un-biddable.
async function findMappedCatalogueVariant(cat, { name, brand, packSize, packUnit }) {
  const wantedName = normalizeText(name);
  const wantedBrand = normalizeText(brand ?? '');
  const brandIsGeneric = GENERIC_BRAND_NORMS.has(wantedBrand);
  const productsById = new Map((await cat.products.listAll()).map((p) => [p.id, p]));
  const matches = [];
  for (const v of await cat.variants.listAll()) {
    if (v.provisional || v.status !== 'Active') continue;
    if (!samePackSize(v.packSize, packSize) || normPackUnit(v.packUnit) !== normPackUnit(packUnit)) continue;
    const product = productsById.get(v.productId);
    if (!product || product.status === 'Provisional') continue;
    const names = [product.name, v.displayName].filter(Boolean).map(normalizeText);
    if (!names.includes(wantedName)) continue;
    if (!brandIsGeneric && normalizeText(product.brand ?? '') !== wantedBrand) continue;
    matches.push(v);
  }
  return matches.length === 1 ? matches[0] : null;
}

// T-043: shop-local provisional proposal (FR-CAT-007). Lives only for
// the proposing shop; never a global resolver candidate for others.
export async function proposeProvisionalVariant(cat, { shopId, name, packSize, packUnit, brand }) {
  if (!shopId) throw new ApiError(400, 'VALIDATION', 'shopId is required');
  requireFields({ name, packSize, packUnit }, ['name', 'packSize', 'packUnit'], 'provisional variant');
  const mapped = await findMappedCatalogueVariant(cat, { name, brand, packSize, packUnit });
  if (mapped) {
    const existing = await cat.shopVariants.get(shopId, mapped.id);
    await cat.shopVariants.set(shopId, mapped.id, {
      pricePaise: existing?.pricePaise ?? null,
      threshold: existing?.threshold ?? 0,
      provisional: false,
    });
    return mapped;
  }
  const product = { id: cat.nextId('prod'), name, brand: brand ?? '—', category: null, status: 'Provisional' };
  await cat.products.insert(product);
  const variant = {
    id: cat.nextId('var'), productId: product.id, packSize, packUnit,
    status: 'Provisional', provisional: true, ownerShopId: shopId, displayName: name,
  };
  await cat.variants.insert(variant);
  await cat.shopVariants.set(shopId, variant.id, { pricePaise: null, threshold: 0, provisional: true });
  return variant;
}

export async function setShopVariant(cat, { shopId, variantId, pricePaise, threshold }) {
  if (!shopId) throw new ApiError(400, 'VALIDATION', 'shopId is required');
  if (!(await cat.variants.getById(variantId))) throw errors.notFound(`No variant ${variantId}`);
  if (pricePaise !== undefined && pricePaise !== null && (!Number.isInteger(pricePaise) || pricePaise < 0)) {
    throw new ApiError(400, 'VALIDATION', 'pricePaise must be a non-negative integer');
  }
  if (threshold !== undefined && (!Number.isInteger(threshold) || threshold < 0)) {
    throw new ApiError(400, 'VALIDATION', 'threshold must be a non-negative integer');
  }
  const existing = (await cat.shopVariants.get(shopId, variantId)) ?? { pricePaise: null, threshold: 0, provisional: false };
  const record = {
    ...existing,
    pricePaise: pricePaise === undefined ? existing.pricePaise : pricePaise,
    threshold: threshold === undefined ? existing.threshold : threshold,
  };
  await cat.shopVariants.set(shopId, variantId, record);
  return { shopId, variantId, ...record };
}

export async function getShopVariant(cat, shopId, variantId) {
  return cat.shopVariants.get(shopId, variantId);
}

// Bid-publish guard (FR-CAT-007): provisional and inactive variants are
// not biddable until mapped to the canonical catalogue.
export async function assertBiddableVariant(cat, variantId) {
  const variant = await cat.variants.getById(variantId);
  if (!variant) throw errors.notFound(`No variant ${variantId}`);
  if (variant.provisional || variant.status === 'Provisional') {
    throw new ApiError(400, 'VALIDATION', `variant ${variantId} is provisional and cannot be bid on until mapped to the catalogue`);
  }
  if (variant.status === 'Inactive') throw new ApiError(400, 'VALIDATION', `variant ${variantId} is inactive`);
  return variant;
}

const AUTO_THRESHOLD = 60;

export async function resolveCatalogue(cat, { text, hints = {} }) {
  const raw = String(text ?? '');
  const needle = normalizeText(raw);
  if (!needle) return { status: 'Unresolved', variant: null, candidates: [] };
  const variants = await cat.variants.listAll();
  const productsById = new Map((await cat.products.listAll()).map((p) => [p.id, p]));
  const aliases = await cat.aliases.listAll();
  const shopVariantIds = hints.shopId
    ? new Set((await cat.shopVariants.listByShop(hints.shopId)).map((r) => r.variantId))
    : new Set();
  const candidates = [];
  for (const variant of variants) {
    if (variant.status === 'Inactive') continue;
    const product = productOf(productsById, variant);
    // Provisional variants are shop-local: only the owning shop sees them.
    if (variant.provisional && hints.shopId !== variant.ownerShopId) continue;
    const isOwnProvisional = variant.provisional && hints.shopId === variant.ownerShopId;
    const nameNorm = normalizeText(variantDisplayName(productsById, variant));
    let score = 0;
    let matchedBy = null;
    if (nameNorm === needle) { score = 100; matchedBy = 'name'; }
    for (const alias of aliases) {
      if (alias.variantId !== variant.id || alias.status !== 'Approved') continue;
      if (alias.aliasNorm === needle) { score = Math.max(score, 95); matchedBy = 'alias'; }
      else if (needle.length >= 3 && (alias.aliasNorm.includes(needle) || needle.includes(alias.aliasNorm))) {
        score = Math.max(score, 60); matchedBy = 'alias-partial';
      }
    }
    if (score === 0 && normalizeText(product.name) === needle) { score = 70; matchedBy = 'product'; }
    if (score === 0) continue;
    // C-06 identity filter: supplied hints that disagree demote the
    // candidate to ambiguous — it can be listed, never auto-picked.
    let hintConflict = null;
    if (hints.brand && normalizeText(product.brand) !== normalizeText(hints.brand)) hintConflict = 'brand';
    if (hints.packSize !== undefined && String(variant.packSize) !== String(hints.packSize)) hintConflict = hintConflict ?? 'packSize';
    if (hints.packUnit && String(variant.packUnit).toLowerCase() !== String(hints.packUnit).toLowerCase()) hintConflict = hintConflict ?? 'packUnit';
    if (hints.category && product.category && normalizeText(product.category) !== normalizeText(hints.category)) hintConflict = hintConflict ?? 'category';
    const shopStocks = hints.shopId ? shopVariantIds.has(variant.id) : false;
    candidates.push({
      variantId: variant.id,
      productId: variant.productId,
      name: variantDisplayName(productsById, variant),
      brand: product.brand ?? null,
      packSize: variant.packSize,
      packUnit: variant.packUnit,
      provisional: Boolean(variant.provisional),
      score: score + (shopStocks ? 5 : 0),
      matchedBy,
      hintConflict,
      shopStocks,
      _isOwnProvisional: isOwnProvisional,
    });
  }
  candidates.sort((a, b) => b.score - a.score || a.variantId.localeCompare(b.variantId));
  const top = candidates[0] ?? null;
  const second = candidates[1] ?? null;
  const autoPickable = top && top.score >= AUTO_THRESHOLD && !top.hintConflict
    && (!second || second.score < top.score || second.hintConflict !== null);
  const clean = candidates.slice(0, 5).map(({ _isOwnProvisional, ...rest }) => rest);
  if (autoPickable) {
    const { _isOwnProvisional, ...variant } = top;
    return { status: 'Resolved', variant, candidates: clean };
  }
  if (candidates.length > 0) return { status: 'Ambiguous', variant: null, candidates: clean };
  return { status: 'Unresolved', variant: null, candidates: [] };
}
