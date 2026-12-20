# Batch 5 — MVP Feature Verification Report

Date: 2026-12-20 · App: `apps/mobile` (io.kassist.app, emulator `kassist`)
Backend: deployed AWS dev (`ap-south-1`, API `…/dev/`, demoAuth Cognito
variant from Batch 3; no DLT/EUMS values used). Grocery data only.

Boundaries honoured: no AWS infrastructure changes or deployments, no API
contract/schema changes, no redesign, no catalogue expansion, Batch 4
release/signing/branding files untouched. One critical-defect fix applied
(P0, client-only, §4). No commits/pushes.

**Status: PARTIALLY COMPLETE** — all eight verification areas were exercised
with backend corroboration, and the one P0 defect was fixed in source and
proven against the live API; however the fix is not yet device-verified
(requires an APK rebuild, deliberately not done in this batch), and two P1
integration gaps are documented unfixed (§4). Methods are labelled per row:
**UI** = driven through the Android UI on the emulator; **API** = direct
authenticated calls to the deployed backend (same endpoints the UI uses);
**UI+API** = UI action corroborated by backend reads.

## 1. Verification matrix

### 1. Inventory — LIVE (UI+API)

| Check | Result | Evidence |
|---|---|---|
| View products & quantities | Pass. UI Stock == backend `GET /shops/{id}/variants` (7 items): Sugar 100, Basmati Rice 25→(see below), 5× e2e Basmati variants | `00-current-state.png`, backend reads |
| Add/update items | Pass. Add stock +5 Basmati via UI popup (search + typed qty) → backend 25→30. New-item/count/reverse/reconcile routes exist; count exercised below | `01-add-stock-popup.png`, `02-after-add-stock.png` |
| Low-stock status & refresh | Pass. Count stock 30→8 (native confirm "Adjustment of -22") → backend qty 8, low-stock row `{qty:8, threshold:10, flag:Low}`, Ok→Low transition, UI Low filter immediate. Restore +22 → 30, Low→Ok transition, rows empty | `03-count-stock-popup.png`, `19-count-submitted.png`, `20-low-filter.png` |
| Persistence after restart | Pass with valid token: force-stop + relaunch → straight to Stock, values intact; emulator restart → Basmati 40 after receipt. **Exception:** first cold start with an expired access token dropped to onboarding (see P1-D1) | `16-stock-restored.png`, `18-restart2.png` |

### 2. Procurement — LIVE writes/reads, PARTIAL retailer bid view (UI+API)

| Check | Result | Evidence |
|---|---|---|
| Create & publish request | Pass (UI). Buy → Basmati ×10, closesAt customised to 03:05 (+2h) → "Open for Bids" | `22-buy.png`, `23-bid-card.png` |
| Supplier visibility | Pass. Supplier `GET /supplier/requests` contains the UI-created request (id `e9f32887…`, closesAt stored 21:35 UTC = 03:05 IST) | backend probe |
| Bid submission | Pass (API as supplier, ₹420/unit ×10 → 201). UI supplier-persona bidding is same-device demo only (see P1-D2) | backend probe |
| Retailer selection | Backend pass (`/requests/close` → `/requests/select` 201, order created). **UI limitation:** retailer request popup renders local bids only — client never calls `GET /bid-cards` (endpoint exists and returns the host-submitted bid), so a bid submitted from another session/device is invisible and unselectable in the retailer UI (P1-D2) | `23-bid-card.png` ("No bids yet" despite backend bid) |

### 3. Orders — LIVE lifecycle (UI Batch 3 + API here)

Batch 3's UI journey (acceptance→dispatch→receipt, order `95ce196f…`
Fulfilled 25/25/25) re-corroborated read-only: `GET /orders/outstanding`
and `/orders/payable` agree; stock +25 movement present in
`/inventory/latest`. The new Batch-5 order was driven accept → dispatch →
receipt via API: status `Pending Supplier Acceptance → Accepted →
Dispatched → Fulfilled`, committed/dispatched/received 10/10/10, retailer
stock 30→40. UI Orders list itself is **local-state only** (no
`GET /orders` route — 404 probed): it shows seed/local orders
(ORD-1042/1043/1044), not backend-created orders, until they are created
through the same UI session's commit flow (`24-orders.png`,
`25-payment-attempt.png` shows the rich order popup: history timeline,
delivery person/vehicle/contact, quantities).

### 4. Payments — backend LIVE; UI recording was P0-broken, FIXED in source (UI+API)

- Backend lifecycle proven live on order `7863e98a…` (₹4,200 = 10 × ₹420):
  record → `recordedUnacknowledgedPaise 420000` → supplier acknowledge →
  `acknowledgedPaise 420000`, `outstandingPaise 0`. Statement endpoint
  agrees. Batch 3 order shows ₹11,000 outstanding with zero payments ever
  recorded — consistent with the UI defect below (nobody could record).
- **P0 defect:** the mobile client's `payment.record` omitted
  `fromShopId`/`toShopId`, which `POST /payments` requires (400
  "fromShopId/toShopId must be the two order parties"). Every UI payment
  recording failed. Fixed client-side (§4); corrected payload proven
  against the live API (201 → ack → outstanding 0). Device re-verification
  needs an APK rebuild — not performed in this batch.
- Payment *methods* are manual records by design (Cash/UPI/Other enums
  match UI↔API; UI copy states "not gateway-verified" / "transfer happens
  outside"). No gateway is integrated or implied — that part is honestly
  labelled in-product, not mocked silently.
- UI attempt on current build captured the honest failure path
  (`NOT_FOUND. No order ORD-1042` for a seed order — errors propagate to a
  banner; there is no silent local fallback for live commits):
  `25-payment-attempt.png`.

### 5. Notifications — in-app LIVE; push NOT integrated (UI+API)

- Server notifications merge into the inbox above local ones; the count
  adjustment produced a new server notification (count 1→2). Mark-read via
  UI button persisted server-side (`read:true` re-read). Tap behaviour:
  panel closes to Home (no contextual deep-link to Stock for low-stock
  alerts) — partial (§4 P2). Badge (2) vs panel "4 new" (server+local
  merged) counts differ — cosmetic.
- **Push is a registration hook only:** `POST /devices/push-tokens` →
  404 `No route` on the deployed backend; the client swallows the error
  ("token stays on device"). No FCM/APNs delivery exists or was tested.
  Any future push claim requires the endpoint + sender credentials.
- Backend-generated low-stock titles embed the raw variant UUID instead
  of the product name (cosmetic, P2).

### 6. Reports — backend reads LIVE; admin UI is a demo shell (API + code)

- Transaction report: `GET /counterparties/statement` and
  `GET /orders/payable` return accurate per-order figures (verified
  against order/payment records above, incl. the older ₹40,000
  outstanding order). Inventory report = Stock screen + `GET
  /inventory/latest` movements + low-stock endpoint — all consistent
  with UI values.
- `apps/admin` ops console is explicitly an unauthenticated **local demo
  shell** (localStorage state, demo operator; its own comments/UI say
  so). It does not read backend data. Any admin "report" figures are
  demo-only and must not be cited as backend truth.

### 7. Language & usability — LIVE switching, partial coverage (UI)

EN↔TA switch works instantly, persists, layout intact on Home/Stock
(screenshots `27-tamil-home.png`, `29-tamil-stock.png`). Coverage gaps
(English remnants): "Compare bids" heading/button, "Confirm receipt"
button + delivered body copy, Count stock/New item buttons, filter chips
(All/Low/Out/In stock), Stock heading, table headers, role tabs, demo
banner. Workflows remain fully usable in Tamil; gaps are cosmetic (P2).
Navigation, popups, typed quantities, star reviews, and bottom nav all
behaved in both languages/spot-checks.

### 8. Feature integrity — see classification (§3)

## 2. Backend persistence evidence (summary)

All reads below are authenticated live-API reads (ID tokens, demo users
`+919000000001/2/3`); UI actions corroborated within seconds:

| Action (method) | Backend proof |
|---|---|
| Add stock +5 Basmati (UI) | variants qty 25 → 30 |
| Count stock to 8 (UI, confirm dialog) | qty 8; low-stock row Low; Ok→Low transition; notification count 1→2 |
| Add stock +22 (UI) | qty 30; Low→Ok transition; rows empty |
| Publish request ×10 (UI) | supplier-visible request `e9f32887…`, closesAt honoured |
| Bid ₹420 (API, supplier) | 201; `GET /bid-cards` returns it |
| Close + select (API, retailer) | order `7863e98a…` Pending Supplier Acceptance, committed 10 |
| Accept/dispatch/receipt (API) | Fulfilled 10/10/10; stock 30 → 40 |
| Record payment ₹4,200 (API, corrected payload) | 201 Recorded → acknowledgedPaise 420000, outstanding 0 after supplier ack |
| Mark notification read (UI click) | `read:true` on re-read |
| Force-stop restart (valid token) | session + Stock intact (Basmati 30; 40 after receipt + emulator restart) |

## 3. Live vs partial vs mocked classification

**Genuinely live (backend-persisted, verified):** Cognito demoAuth sign-in
(dev variant; real SMS/DLT pending operator registration — *not* claimed
live); shop verification/onboarding (`/shops/verification`, GSTIN test
fixture → Verified; existing shop correctly re-resolved on fresh install);
inventory reads (variants, latest movements, low-stock) and writes
(movements, count/reconciliation, reverse); request create/publish/close;
supplier request visibility; bid submit/edit/withdraw; bid-cards read;
order select/respond/dispatch/receipt/discrepancy/review routes;
payments record/acknowledge/dispute/reverse + payable/outstanding/
statement reads; in-app notifications list + mark-read; voice **text**
draft (`POST /voice/draft` 200, real resolution); EN/TA switching.

**Partially integrated:**
- Retailer bid visibility/selection — backend ready (`/bid-cards`), client
  never fetches it; bids are visible/selectable only when submitted
  through the same device's demo persona flow (P1-D2).
- Retailer Orders & My-Requests lists — local-state driven (no list
  endpoints; `GET /orders` 404). Same-session UI-created orders appear;
  orders created elsewhere (other device/API) do not. Home "Compare bids"
  and "Recent" widgets likewise show local/seed data after a fresh
  install, while the low-stock to-do is live.
- Payments from the UI — fixed in source (§4), pending APK rebuild +
  device retest. Until rebuilt, the shipped build cannot record payments.
- Push notifications — registration hook only; endpoint 404; no delivery.
- Admin console — demo shell (no backend reads).
- Staff scope — staff `/me` returns empty `shopIds`; shop access resolves
  via memberships at request time (works, but indirect).
- Nearby-suppliers ratings/reviews displayed in-app are local seed data
  (reputation endpoint exists server-side; client does not consume it).

**Demo-only / mocked (honestly labelled in code/UI where noted):**
- OCR capture — `POST /ocr/batches` 404; client substitutes canned mock
  lines (`mock:true` in the adapter result).
- Commit types without dedicated routes (e.g. remainder-adjust,
  deliveryPerson.add) fall through to the skeleton `POST /commits/demo`
  sink — recorded locally, no domain effect server-side.
- Photo upload — preview-only on device; S3 presign path not exercised in
  this batch (photos vanish after confirm per design, storage unverified
  here). Voice *audio* → STT is not integrated (text draft only).
- Seed catalogue/orders/notifications (Meenakshi Stores demo data) —
  visible whenever local state is unset (fresh install before live
  rehydrate, or after the P1-D1 reset).

## 4. Defects and fixes

**P0-D0 (FIXED, client-only): UI payment recording always failed.**
`POST /payments` requires `fromShopId`/`toShopId` (the two order
parties); `liveCommit('payment.record')` sent neither → HTTP 400 for
every recording. Fix in `apps/mobile/public/app.js`: store
`retailerShopId`/`supplierShopId` on the local order at `bid.select`
(from the select response) and send them (own-shop fallback for
`fromShopId`) on `payment.record`. No API contract change. Proven:
corrected payload against live API → 201 Recorded → supplier acknowledge
→ outstanding ₹0. **Device re-verification requires rebuilding/reinstalling
the APK (Batch 4 artifact) — not done under this batch's time/boundary
rules; treat UI payments as "fixed in source, pending rebuild".**

**P1-D1 (documented, not fixed): cold start with expired access token
loses the session and local state.** Observed once: after token expiry +
force-stop, relaunch landed on onboarding with tokens cleared; the
persisted local state was subsequently found reset to the demo seed
(shopId gone, seed catalogue) — cause not fully isolated (boot
401→`clearSession` path; refresh endpoint itself verified healthy
host-side, and valid-token restarts restore cleanly). Backend data was
never affected (full recovery via fresh login + `/shops/verification`
re-resolving the same shop). Risk: unsynced local drafts/sync queue
could be lost in this path. Needs owner investigation before claiming
offline-draft durability across token expiry.

**P1-D2 (documented, not fixed): retailer cannot see/select bids
submitted outside the current UI session.** Client never calls
`GET /bid-cards`; request popups render the local `bids[]` only. With
real multi-device usage the retailer's core selection step is blind.
Fix sketch (client-only): fetch bid-cards when opening a request (and on
My-Requests refresh), merge by bidId into local state; ~tens of lines in
`app.js` + mobile tests. Backend needs no change. Not attempted: time
box consumed by verification; flagged here as the top post-Batch-5 fix.

**P1-D3 (documented): no retailer order/request list endpoints**
(`GET /orders` 404; retailer requests list likewise local). Acceptable
for the single-device demo; required for multi-device integrity.

**P2 (cosmetic, documented only):** backend notification titles embed
variant UUIDs; header badge vs panel unread counts differ; low-stock
notification tap lands on Home (no contextual deep-link); Tamil coverage
gaps listed in §1.7; Count-stock confirmation uses a native `confirm()`
dialog (functional, unstyled, blocks automation); Buy item dropdown
includes Batch 3/4 `e2e…` test variants (test-data pollution; catalogue
cleanup is an operator decision); splash/boot on this emulator is slow
(7–12s, emulator-grade, not app-evidence).

## 5. Test results

- Baseline (pre-fix): `npm test` **158/158 pass** + `check-migrations OK
  (50 tables)`.
- After the P0 fix: `npm test` **159/159 pass** + migration check OK
  (services/api + apps/mobile + apps/admin suites). No existing test was
  modified/skipped for this batch; no new test added (device/API evidence
  above is the verification for the fix; a mobile unit test for the
  payment payload is recommended with the rebuild).
- Infra suites were not re-run in this batch (no infra changes; last
  known green from Batch 2 preparation, plus deployed stacks healthy).
- Device evidence: 28 screenshots in `infra/docs/batch-5-evidence/`
  (key frames: 00 boot state, 01 add-stock popup, 03 count popup,
  16/18 stock restored/restart, 19 count submitted, 20 low filter, 22 buy,
  23 bid popup, 24 orders, 25 payment attempt error, 26 notifications,
  27/29 Tamil). Note 05–07/08-after-tap capture the pre-dismissal confirm
  dialog during the tap-coordinate miss later resolved via UIAutomator
  bounds (OK button [810,1238]–[978,1380]).

## 6. Known limitations & non-claims

- Nothing here verifies real-SMS auth (DLT/EUMS pending), FCM push
  delivery, S3 photo persistence, STT audio, live OCR, or admin-console
  backend reads — each is classified above at its true level.
- Supplier-side UI bidding and staff-persona flows were not driven
  end-to-end in the UI this batch (single-device demoAuth session);
  their backend routes were exercised as the seeded supplier/staff
  identities via API (`/me`, requests, bid, ack, dispatch all 200/201).
- The P0 payment fix is source-verified, not device-verified, pending an
  APK rebuild/reinstall and one UI recording against a live order.
- Emulator only (AVD `kassist`, Android 16 image). No physical-device
  radio/camera/mic behaviour is claimed.
- Batch 5 test data left in dev backend (all clearly verification-scoped):
  Basmati movements (30→8→30→40), request `e9f32887…` + bid + order
  `7863e98a…` (Fulfilled, fully paid/acknowledged), one payment record,
  low-stock notifications. No other shops' data touched.

## Status

**PARTIALLY COMPLETE** — verification matrix complete for all eight
areas with backend corroboration; P0 fixed in source and API-proven;
device retest of the fix, P1-D1 (session/state reset on expired-token
cold start), and P1-D2 (bid-cards client fetch) remain as listed.

## Addendum — post-Batch-5 change: To-do "Buy urgently" → Buy Stock

At the retailer's request, the Home To-do stock actions ("Buy urgently"
for out-of-stock, "Buy now" for low) now navigate **directly to the Buy
Stock form with the tapped item preselected**, instead of opening the
variant-detail popup over the Buy view. Changes in
`apps/mobile/public/app.js` (`goto-action` handler): for
`view=procure` + variant, seed `S.ui.reqLines` with the tapped variant
(qty 25) and skip `openTargetPopups`; the request-form item dropdown now
also includes the seeded line's variant when provisional (shop-created
items like AppDrive Sugar were previously filtered out, which would have
preselected the wrong item). Verified on the emulator with a rebuilt
debug APK (SHA-256 `9e31c2c8…`): tapping Sugar's "Buy urgently" lands on
Buy Stock with "AppDrive Sugar 1 kg" preselected and no popup
(evidence `37-…`, `40-b6-buy-landing3.png` in `batch-5-evidence/`).
Root suite green after the change. Note: the first rebuild attempt
baked a wrong `apiPrefix` (`/api/v1`) because PowerShell cannot hold an
empty env var for sync — rebuilding via a Node driver that sets
`KASSIST_API_PREFIX=''`, `KASSIST_DEMO_AUTH='1'` preserved the dev
config; future rebuilds on this machine should use that pattern (see
`scripts/android-sync.mjs` header comment).
