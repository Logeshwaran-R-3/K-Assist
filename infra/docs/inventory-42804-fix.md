# Inventory update 42804 fix — slug variant ids reaching Aurora uuid columns

Date: 2026-12-20 · Status: **COMPLETE** (server deployed, APK rebuilt, verified on the physical Xiaomi)

## Symptom

Updating inventory in the Android app failed with:

`AURORA_UNAVAILABLE: Aurora Data API ExecuteStatement failed(400) ERROR: column "variant_id" is of type uuid but expression is of type text ... Position: 301; SQLState: 42804`

## Root cause

The app's local seed catalogue uses slug variant ids (`v-oil`, `v-atta1k`), while Aurora `variant_id` columns are uuid. The live catalogue hydration
(`GET /shops/{id}/variants`) returned only variants already bound to the shop, and
was only hooked on the Stock/Buy screens. A mutation sent before hydration
finished (Sell, item edit, or Add stock straight after sign-in from persisted
seed state) posted a slug; the movements INSERT then failed 42804 at the
`:variantId` position (character 301 — reproduced verbatim against the deployed
API before fixing).

## Fix (three layers)

1. **Server endpoint** — `GET /shops/{id}/variants` now unions shop bindings with
   the active catalogue (excluding other shops' provisionals and inactive
   variants), so pickers always hold server UUIDs
   (`services/api/src/index.mjs`).
2. **Server guards** — Aurora writes (`inventory.appendMovementRecord`,
   `catalogue.shopVariants.set`, `shelf.put`, procurement request items,
   supplier availability set) reject non-UUID variant ids with a clean
   `400 VALIDATION: unknown variantId … is not a catalogue variant` instead of a
   cryptic 503/42804 (`services/api/src/repositories.mjs`). Memory mode is
   unaffected.
3. **App** — hydration hooked on Home/Sell/Staff as well as Stock/Buy;
   `liveCommit` bridges any remaining seed slug to its server UUID by name
   (force-refresh, unique match only, never guesses) for movements, sale,
   OCR confirm, reconciliation, variant update, shelf, redo, and request
   publish (`apps/mobile/public/app.js`, `resolveLiveVariantId`).

## Tests

New tests were written first and observed failing (3 red), then green:

- `services/api/test/catalogue.test.mjs` — unbound catalogue variants listed.
- `services/api/test/aurora-repositories.test.mjs` — slug variantId rejected as
  VALIDATION at movement/shop-variant/shelf Aurora writes.
- `apps/mobile/test/live-wiring.test.mjs` — hydration hooks + slug bridge pins.

Full root suite after fix: **165 pass, 0 fail**, migrations check OK.

## Live verification

- Deployed API before: slug movement → 503 with the exact user error
  (Position 301, SQLState 42804). After `KassistCompute-dev` redeploy: slug →
  `400 VALIDATION unknown variantId: v-oil is not a catalogue variant`;
  UUID movement → 201.
- Device (Xiaomi `89714201982b`, debug APK SHA-256
  `a707131f0b663d100aeba7d7fa13266388508deecee73205278f06ed28503337`, driven via
  WebView CDP as synthetic taps are blocked): retailer live sign-in →
  Stock hydrated to server UUIDs → Price & place save returned **"Saved."** →
  Add stock +1 returned **"Added."** and server qty moved 40 → 41 → test
  movement netted back to 40 via API. Screenshot:
  `apps/mobile/.android-tmp/inv-stock.png` (gitignored).
- Note: device had no Wi-Fi during the first attempt; cellular worked for the
  app's authenticated calls once tested properly (unauthenticated
  API Gateway 401s look like network failures from a WebView due to missing
  CORS headers — a probe artifact, not an outage).

## Changed files

- `services/api/src/index.mjs`, `services/api/src/repositories.mjs`
- `apps/mobile/public/app.js`
- `services/api/test/catalogue.test.mjs`,
  `services/api/test/aurora-repositories.test.mjs`,
  `apps/mobile/test/live-wiring.test.mjs`
- `infra/docs/inventory-42804-fix.md` (this file)

Uncommitted in the working tree. Debug APK only (`apps/mobile/dist/k-assist-debug.apk`);
no final production APK/AAB per standing instruction.

## Residuals (pre-existing, not part of this fix)

- Seed-era movements in Home > Recent are local-only rows; Undo on them in live
  mode correctly returns server `NOT_FOUND` (observed on device). Fresh live
  installs still seed those demo movements.
- Availability/Request/shelf Aurora guards share the tested pattern but only
  the movement/shop-variant/shelf paths have dedicated tests.
