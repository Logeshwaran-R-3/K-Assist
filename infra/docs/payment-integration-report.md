# Batch 4 + Batch 5 Integration — Payment P1 Fixes, APK Rebuild, Lifecycle Test

Date: 2026-12-20 (device clock) · Status: **COMPLETE for the requested scope**

Scope: integrate the Batch 4 release preparation and Batch 5 feature work, fix the
Batch 5 P1 payment issues, rebuild the APK, and prove the acknowledgement + payment
lifecycle against the deployed dev backend. **Final production APK/AAB and signing
were excluded per explicit user instruction** — the only artifact produced is a
debug APK. No AWS infrastructure was changed beyond redeploying the existing
Compute stack with the fixed Lambda code; no real SMS was sent (demo auth only).

## Batch 4 preservation

Batch 4 deliverables in [batch-4-report.md](batch-4-report.md) are untouched by this
integration: branded launcher icons/splash, `allowBackup=false`, versionName
`1.0.0`, env-based signing preparation, keystore gitignores, and
`apps/mobile/scripts/release-check.mjs`. No keystore exists and none was created.
None of the Batch 4 files appear in this change set. (The release-check script was
not re-run this round; Batch 4 config files are unmodified.)

Batch 5 (commit `922c49c`) features and its P0 server fix (`payment.record`
`fromShopId`/`toShopId`) are preserved and relied on below.

## P1 fixes implemented

### P1-D1 — cold-start session/state loss

- `apps/mobile/public/api.js`: `refreshSession` now clears the session only on a
  definitive 400/401 rejection; transient failures (network/5xx/timeout) keep the
  stored tokens. `send()` clears the session on 401 only when no refresh token
  exists. `ensureFreshToken` also refreshes when the expiry value is missing.
- `apps/mobile/public/app.js`: every state save also writes a backup key
  (`kassist-demo-v2.bak`); boot falls back main → backup → seed; reset-demo
  removes the backup too.
- Tests: `apps/mobile/test/auth.test.mjs` gained transient-failure-survival and
  definitive-rejection-clears cases; `apps/mobile/test/live-wiring.test.mjs`
  pins the wiring.

### P1-D2 — retailer could not see cross-session bids

- `apps/mobile/public/app.js`: `refreshBidCardsLive` fetches `GET /bid-cards`
  when a request is opened in live mode and merges server bid cards (with bidder
  names) into local state.
- `services/api/src/supplier.mjs`: bid cards now include `supplierName`.
- Not separately driven on device this round (Buy flow not exercised); covered
  by the orders HTTP test and live-wiring pins. The same hydration mechanism was
  proven on device through orders (below).

### P1-D3 — no retailer order/request list endpoint

- `services/api/src/index.mjs`: new party-scoped `GET /orders` (orders where the
  caller is retailer or supplier party, each with its payments and resolved
  `retailerName`/`supplierName`) and `GET /requests` (caller's own published
  requests). Scoping is enforced server-side from the principal's shopIds.
- `services/api/src/repositories.mjs`: Aurora `shops.getById` implemented
  (SELECT name/address/verification) so party names resolve in Aurora mode;
  memory mode still returns null and clients fall back to party labels.
- `apps/mobile/public/app.js`: `refreshOrdersLive` (on Orders render) and
  `refreshRetailerRequestsLive` (on Buy render) hydrate local state from these
  endpoints in live mode; supplier Orders filter also matches `supplierShopId`.
- Tests: `services/api/test/orders.test.mjs` gained HTTP list-scope tests
  (retailer sees own, supplier sees own-as-supplier, staff/other shop sees none).

## Deployment

`KassistCompute-dev` redeployed (`UPDATE_COMPLETE`, Lambda code only; API
Gateway routes unchanged) with the dev `demoAuth=true` context. API base remains
`https://o1nr0ckzbd.execute-api.ap-south-1.amazonaws.com/dev/`.

Route smoke before the device test (demo retailer token):

- `GET /orders` → 200, 4 orders (Meenakshi Stores ↔ Sri Lakshmi Traders),
  payments attached; supplier token sees the same 4 as supplier party; staff
  token sees 0.
- `GET /requests` → 200, 6 retailer requests; supplier/staff see 0.

## Device lifecycle test (physical Xiaomi, `89714201982b`)

The phone blocks `adb input` taps (`INJECT_EVENTS` SecurityException), so the
app was driven through its WebView debugging socket (CDP `Runtime.evaluate`:
form fills/submits/clicks on the real UI), with `screencap` screenshots as
visual evidence. Screenshots live in `apps/mobile/.android-tmp/` (gitignored).

Target: Batch 3 order `95ce196f-03ab-4b07-b3d7-2d0acf0c3f6e` — 25 × ₹440,
basis ₹11,000, previously zero payments.

1. **Retailer** (`+919000000001`, demo OTP `123456`) signed in live, completed
   onboarding (GSTIN test-registry route; server reused the existing shop via
   membership `desiredShopId`). Orders tab hydrated from the server: target
   order showed payable ₹11,000, outstanding ₹11,000. Recorded payment:
   ₹11,000 UPI, note "P1 device payment test" → status **Recorded**, "Waiting
   for approval ₹11,000". Screenshot `p1-pay-recorded.png`.
2. **Supplier** (`+919000000002`) signed in on the same device. Home To-do
   showed "₹11,000 payment to confirm". Opened the order (hydrated from
   server), clicked **Acknowledge** → status **Acknowledged**, "To pay
   ₹0 — settled", waiting ₹0, ledger outstanding ₹0. Screenshot
   `p1-acked.png` (settled ledger + supplier-perspective review form).
3. **Independent API read-back** (retailer token, `GET /orders`): payment
   `7cc76627…`, `amountPaise 1100000`, `method UPI`, `status Acknowledged`,
   `kind Payment`, retailer→supplier shop ids, note preserved.
4. **Cold-start (P1-D1)**: `am force-stop` + relaunch restored the supplier
   session and state directly (no onboarding), with the settled order intact
   and the `.bak` state key present.

Note: the phone's clock/timezone display differs from server timestamps;
server `recordedAt` is authoritative.

## APK artifact

- `apps/mobile/dist/k-assist-debug.apk` — 10.33 MB, SHA-256
  `0a8fa3deb89a19daf5d0bdeb215c09d0bfab01bb6b71f7c549d9f7fde64bf0e4`,
  `assembleDebug` (debug-signed only). Live dev config baked in (dev API base,
  empty prefix, demoAuth, demo pool/client). Installed and exercised on the
  Xiaomi above.
- **No final production APK/AAB was generated** (excluded per instruction).

## Tests

- Root suite `npm test`: **162 pass, 0 fail** (API 124 incl. new P1-D3 HTTP
  tests; mobile incl. new P1-D1 auth tests; admin), plus migration check OK
  (50 tables up/down, indexes, seeds, grants).

## Changed files

- `services/api/src/index.mjs` — `GET /orders`, `GET /requests` handlers
- `services/api/src/supplier.mjs` — `supplierName` on bid cards
- `services/api/src/repositories.mjs` — Aurora `shops.getById`
- `services/api/test/orders.test.mjs` — list-scope HTTP tests
- `apps/mobile/public/app.js` — state backup/restore, live hydration
  (orders/requests/bid-cards), payment local mirrors from Batch 5 session
- `apps/mobile/public/api.js` — session-refresh survival rules (P1-D1)
- `apps/mobile/public/config.js` — dev config refresh (2 lines)
- `apps/mobile/test/auth.test.mjs`, `apps/mobile/test/live-wiring.test.mjs` — tests
- `.gitignore` — ignore `apps/mobile/.android-tmp/`
- `infra/docs/payment-integration-report.md` — this report

Changes are uncommitted in the working tree for review.

## Deferred / blockers (unchanged)

- Real SMS remains blocked on operator-supplied DLT/EUMS values; demo OTP only.
  No Entity IDs, Template IDs, or Sender-ID ARNs were fabricated.
- OD-26 budget amount/email (Observability) and OD-28 ops auth (T-AWS-07)
  still await operator input; production GSTIN GSP provider unprocured.
- Dev limitations carry over: demo password baked into the dev APK config,
  Madurai geo fallback when shop GPS is absent, shelf not persisted live from
  New-item, dispatch vehicle/contact display "—", authorizer 401 bodies
  unreadable in WebView (mitigated by proactive refresh), Aurora auto-pause
  latency on first request.
- Retailer-side "settled" rendering after supplier acknowledgement was verified
  via API read-back and supplier UI; a retailer re-sign-in visual pass was not
  repeated this round.
