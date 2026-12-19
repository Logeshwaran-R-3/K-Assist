# Batch 3 — Identity, API & Android Integration: completion report

Date: 2026-12-19 · Region: `ap-south-1` · Stage: `dev`
Constraints honoured: demo OTP `123456` for all three login types; **no
DLT/EUMS values used or fabricated**; no new product features; no DB or
architecture redesign; no Bedrock/optional AI; no material new AWS cost
(Compute redeploys only, same stack shape); backward-compatible with Batch 2;
no unrelated stacks modified.

## Verdict

Acceptance met. One complete retailer-to-supplier journey —
Authentication → Onboarding → Inventory → Procurement Request → Supplier Bid →
Order Acceptance → Dispatch → Receipt — was demonstrated **twice**:

- **Evidence A (prior session):** API script against the deployed backend.
- **Evidence B (this continuation):** driven entirely in the Android app UI on
  the emulator against the deployed API (below), corroborated by live API
  reads (order `Fulfilled`; restocked quantity 0 → 25).

## Deployment status

| Stack | Status | Notes |
|---|---|---|
| `KassistData-dev` | Deployed (Batch 2) | Aurora Serverless v2 + S3 docs bucket + presign; migrations 0001–0003 applied (50 tables per migration checker) |
| `KassistEvents-dev` | Deployed (Batch 2) | EventBridge/SQS/Scheduler |
| `KassistIdentity-dev` | Deployed (Batch 3) | **demoAuth dev variant**: pool `ap-south-1_t4u7zlpJt`, client `2ai9lfscnosnenklfrh37b2o89`, MFA OFF, `USER_PASSWORD_AUTH` behind demo OTP 123456; demo users `+919000000001` (Retailer), `+919000000002` (Supplier), `+919000000003` (Staff) seeded |
| `KassistCompute-dev` | Deployed (Batch 3, redeployed x3 for CORS/token fixes) | API `https://o1nr0ckzbd.execute-api.ap-south-1.amazonaws.com/dev/`; `/health` 200 public, `/me` 200 authenticated, 401 anonymous |

Real-SMS Identity variant (direct EUM, dedicated scoped role) remains coded
and synth-tested but **not deployed**: it waits on operator-supplied DLT
Entity/Template IDs and the EUMS Sender ID ARN. Nothing was fabricated.

Note: direct Aurora SQL from the CLI is unavailable (RDS Data API HTTP
endpoint not enabled on the cluster), so persistence verification below uses
live API reads, which are projections over the same Aurora rows.

## Android artifact

`apps/mobile/dist/k-assist-debug.apk` — SHA-256
`06ba50e8ebd5b6b355cdac7abefa60def945f221345f7f19fa11291c8b012396`
(10.43 MB, debug build, dev config baked: dev stage URL, `apiPrefix ""`,
`demoAuth true`). Installed and driven on the workspace emulator
(`kassist` AVD, `io.kassist.app`).

## Work completed (Batch 3 items 1–9)

1. Cognito/SMS dependency resolved without fabricated DLT values: dev-only
   `demoAuth` Identity variant deployed; production EUM path unchanged.
2. Development-only auth fallback: demo OTP 123456 (USER_PASSWORD_AUTH) for
   Retailer/Supplier/Staff; no real SMS sent.
3. Identity + Compute deployed when prerequisites were satisfied.
4. Android authentication/session management: OTP request/verify, token
   storage, proactive refresh, sign-out returns to login (fixed, below).
5. Retailer and supplier onboarding: shop details → GSTIN verification
   (live `POST /shops/verification`) → Verified.
6. Inventory APIs: catalogue proposal + Opening movement + shop-variant
   price/threshold from the New-item form; live stock reads.
7. Procurement/bidding/order lifecycle APIs: request publish, supplier bid,
   close bidding, bid selection (order freeze), accept, dispatch, receipt.
8. S3 presigned uploads: previously smoked (own-shop 200 signed URL,
   cross-shop 403); shop photo path uses the same presign service.
9. Offline drafts preserved; live-commit error surface (alerts) verified
   on device; retry via proactive token refresh.

## Integration defects found by the app drive (fixed + tested)

1. **CORS preflight missing** — WebView fetch failed with "Failed to fetch"
   before any API call was sent. Fixed: CDK `defaultCorsPreflightOptions`
   (unauthenticated OPTIONS) + `Access-Control-Allow-*` headers on every
   Lambda response (`services/api/src/lambda.mjs`). Live probe after deploy:
   `OPTIONS /dev/health → 204` with ACAO/ACAH; `GET → 200` with ACAO.
   Regression tests in `lambda.test.mjs` + `compute-stack.test.ts`.
2. **Access token rejected by the API Gateway Cognito authorizer (401)** —
   REST authorizer validates the ID token (`aud` = app client); access
   tokens carry `client_id` only. App now sends the ID token
   (`apps/mobile/public/api.js`); access token retained for
   sign-out/refresh. Verified from host: access token → 401, ID token → 200.
   An `UNAUTHORIZED` gateway response with CORS headers was also added, but
   Cognito authorizer 401s bypass gateway responses (verified live: default
   `{"message":"Unauthorized"}` body, no CORS headers) — documented in
   `compute-stack.ts`; proactive refresh is the mitigation.
3. **New-item form lacked `packSize`/`packUnit`** (API requires them for
   provisional variants). Live adapter now parses a trailing "`<n> <unit>`"
   from the item name (`Sugar 1 kg` → 1 kg) and defaults to 1 unit.
4. **Sign-out dead end** — sign-out left `onboardingDone=true` with no path
   back to login, and a stale cached `shopId` leaked across identities.
   Sign-out now returns to onboarding and clears the shop cache; OTP verify
   also clears it; `enter-app` syncs `S.role` from the onboarding account
   type (previously only the demo role switcher set it).
5. **Live-read gap (bounded slice)** — screens rendered seed data with
   seed-only IDs. Added `GET /shops/{shopId}/variants` (owner/shop-scoped)
   and app hydration: server variants replace the local catalogue on
   Stock/Buy screens (UUIDs; quantity-aware fingerprint refresh), live
   writes mirror into local state (variant, request, bid, order, status
   transitions) so cross-role steps on one device use real server IDs.

## Evidence A — API-script journey (prior session record)

Executed from the host with minted demo tokens: `/health` 200, `/me` 200 for
all roles (401 anonymous), presign own-shop 200 / cross-shop 403, then
onboarding → catalogue variant → opening stock → procurement request →
supplier bid → close → select → supplier accept → dispatch → receipt.
Order reached `Fulfilled`; Aurora projections showed the receipt movement
applied. This evidence predates the CORS/ID-token fixes because script
clients ignore CORS and the script sent ID tokens.

## Evidence B — app-driven journey (this continuation, emulator UI)

All steps performed by tapping/typing in the installed APK (`io.kassist.app`)
against the deployed dev API; demo OTP 123456 throughout.

1. **Retailer sign-in + onboarding** (`+919000000001`): OTP verified against
   deployed Cognito → shop details ("AppDrive Retail", Madurai) → GSTIN
   `33ABCDE1234F1Z5` → **Verified ✓ GST number found**.
2. **Inventory**: Stock → New item "AppDrive Sugar 1 kg" (₹45, alert 5,
   Rack 4, Shelf 2, qty 100) → saved live. Stock screen showed the server
   variant (`qty 100`, provisional). Server read-back:
   `AppDrive Sugar 1 kg`, pricePaise 4500, threshold 5, qty 100,
   `provisional: true`.
3. **Procurement**: Buy → publish request (Basmati Rice 5 kg ×25, Normal,
   closes +24h) → "Request sent. Suppliers can bid now."
4. **Supplier sign-in + onboarding** (`+919000000002`, Supplier type,
   "Sri Lakshmi Traders") → **Verified ✓**. Requests tab listed the server
   request via `GET /supplier/requests`.
5. **Bid**: quantity 25, unit price ₹440, expected delivery 20 Dec 2026
   22:53 (date/time picker) → "Your bid v1: 25 at ₹440/unit."
6. **Retailer**: request detail showed the bid (Sri Lakshmi Traders, ₹440,
   total ₹11,000) → **Close bid** → **Choose supplier** → order
   `95ce196f-03ab-4b07-b3d7-2d0acf0c3f6e` created, "Pending Supplier
   Acceptance", 25 × ₹440.
7. **Supplier**: order detail showed the retailer delivery address (visible
   only after selection, by design) → **Accept order** → Accepted →
   Dispatch qty 25 with delivery person Ramesh K. → Dispatched
   (25 → 25 → 0).
8. **Retailer receipt**: **Received full (25 on load)** → "Received in Full",
   25 → 25 → 25, 0 left (screenshot `batch-3-evidence/01-receipt-received-in-full.png`).
9. **Server corroboration** (host, retailer ID token):
   `GET /orders/outstanding` →
   `{"orderId":"95ce196f-…","status":"Fulfilled","items":[{"variantId":"85d60754-…","committedQty":25,"dispatchedQty":25,"receivedQty":25,"cancelledQty":0,"outstandingQty":0}]}`
   and `GET /shops/{shopId}/variants` shows Basmati Rice 5 kg qty **25**
   (was 0 before the receipt) and the Sugar provisional at qty 100.
   Stock screen after the quantity-refresh fix shows "In stock · 25"
   (`batch-3-evidence/02-stock-after-receipt.png`).

## Remaining blockers (operator/external inputs)

- **Real SMS**: DLT Entity ID + Template IDs and EUMS Sender ID ARN must be
  supplied by the operator; then redeploy Identity without `demoAuth` and
  exit the SMS sandbox under separate approval. No values were fabricated.
- **OD-26**: budget amount + notification email gate the Observability stack.
- **OD-28**: ops authorization model gates any public ops console (T-AWS-07).
- **T-024**: licensed GSTIN GSP provider (endpoint/keys) for production
  GSTIN verification; dev uses the test registry.
- Live OCR/geocode/STT ports, real AI spike samples, Bedrock model ruling:
  unchanged from Batch 2 readiness.

## Known limitations (dev/demo scope)

- Shops onboarded without captured GPS have no coordinates; the app falls
  back to Madurai demo coordinates for delivery-point/service-area posts in
  dev. Production path is onboarding geolocate → shop lat/lng.
- No retailer `GET /requests` list route yet: bid visibility across devices
  relies on same-device local state (this demonstration) — multi-device
  needs a retailer request read + bid-cards supplier-name mapping.
- New-item Shelf value is not yet persisted server-side in live mode
  (Rack/Shelf display "—" for server variants).
- Dispatch stores the delivery-person name as personnelRef; vehicle/contact
  display on the order detail shows "—" until person details are resolved
  server-side.
- Authorizer 401 responses carry no CORS headers (gateway responses are
  bypassed), so an expired-token response can surface as a fetch failure;
  the app's proactive refresh (30s before expiry) mitigates.
- Demo password (`Demo1234`) is baked into the dev APK config — dev only.
- Aurora min-ACU 0 auto-pause: first call after idle can be slow; the API
  client retries the resume.

## Deferred beyond Batch 3

Real-SMS Identity deployment; Observability stack (OD-26 inputs);
AI/Workflows stacks (T-AWS-09…12 live wiring); baseline Git commit
(working tree intentionally left uncommitted for operator decision).

## Tests

- Root (`npm test`): **158 pass, 0 fail** + migration checker OK (50 tables).
- Mobile (`apps/mobile`): **32 pass, 0 fail** (includes ID-token assertion).
- Infra (`npm --prefix infra test`): all suites pass; `typecheck` clean.
  New/updated coverage: Lambda CORS headers, compute CORS preflight +
  UNAUTHORIZED gateway response, `GET /shops/{shopId}/variants`
  (200 shape/qty + cross-shop 403).

## Hours consumed

This continuation (app-driven demonstration, three integration fixes,
three Compute redeploys, three APK rebuilds, verification): **≈2.2 hours**
by device clock (21:23–23:31, 2026-12-19, plus test sweeps).
Earlier Batch 3 segments (prior sessions: Identity/Compute first deploys,
API-script journey, presign smoke) were delivered before this continuation
and are recorded in their session records; they are not re-estimated here.

