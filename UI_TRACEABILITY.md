# K-Assist UI — requirement → design → task traceability

Built from `SRS.md` (KASSIST-SRS-001) and `SYSTEM_DESIGN.md` (KASSIST-SDD-001).
Implementation tasks in `IMPLEMENTATION_TASKS.md`. This document is the UI lane's
contract with the AWS lane: the UI never touches `infra/` (CDK, T-AWS-01…), and the
AWS lane never needs UI changes to connect — see §3.

## 1. Surfaces

| Surface | Path | Stack | Hosted by (AWS lane) |
|---|---|---|---|
| Retailer / Supplier / Staff app (mobile-web preview of OD-01 native shell, T-013) | `apps/mobile/public/` | Static HTML/CSS/vanilla JS, no build step, no dependencies | Future native binding reuses `apps/mobile/src/index.mjs` logic (`createI18n`, `createDraftStore`) |
| Admin console (T-014 → T-161, hosted T-AWS-07) | `apps/admin/public/` | Static HTML/CSS/vanilla JS; gate logic mirrors `apps/admin/src/queues.mjs` | Amplify Hosting (T-AWS-07) serves this folder |

Local dev (no installs, Node ≥ 20):

```powershell
npm run serve:mobile   # http://localhost:4174 (PORT env overrides)
npm run serve:admin    # http://localhost:4173 (existing script in apps/admin)
```

## 2. Design rules (anti-slop, Flipkart palette)

Palette is exactly the supplied tokens, in `styles.css` of each app (`:root`):
`--flipkart-blue:#1F74BA` (header/brand), `--flipkart-ui-blue:#047BD5` (links,
primary actions), `--flipkart-yellow:#F8D706` (Low-stock flags, brand underline,
price accents — small areas only), `--flipkart-orange:#F09120` (Out-of-stock,
emergency, outstanding — small areas only), `--flipkart-white:#FFFFFF`.
Page ground `#F1F3F6` (Flipkart listing grey), ink `#172337`, hairlines `#E0E4EC`.

Explicitly avoided (taste skill): purple/blue gradients, gradient headline text,
aurora/glow shadows, glassmorphism, `rounded-2xl`-everywhere (buttons 4px, cards
6px, chips pill only for status), Inter-only identity (system stack + Noto Sans
Tamil), grey washed-out body text (full-strength ink), centred marketing hero,
3-card feature grids, emoji icons (inline SVG stroke icons + text labels),
hover-lift cards, scroll fade-ups. Motion: recording pulse only, removed under
`prefers-reduced-motion`. This is a working shop counter, not a landing page:
dense tables, 44px touch targets, Tamil/English toggle that loses no drafts
(FR-XCU-003 / T-013 AC), and honest copy guards from the SRS — no diarization
promise (FR-VOI-007), no forecast copy (FR-LOW-005/BR-13), margin labelled
“Estimated margin (not guaranteed profit)” (FR-BID-006/BR-10), payments never
shown as gateway-verified (FR-PAY-002/003), dispute ≠ fault (FR-DEL-007/BR-14).

## 3. AWS connection contract (for the T-AWS-* session — zero UI edits needed)

The UI talks to the SDD §9 API shape only. `api.js` in each app exposes one
client; today it resolves the **demo adapter** (seed data in-browser,
`localStorage` persistence). When the AWS lane ships T-AWS-03/06, set the config
values below and the same screens call API Gateway with a Cognito Bearer token.
No endpoints, field names or error envelope (`{error:{code,message}}`) change.

How config reaches the browser:

| Route | Mechanism |
|---|---|
| Local `serve.mjs` | Generates `/config.js` from env: `KASSIST_API_BASE_URL`, `KASSIST_AWS_REGION`, `KASSIST_COGNITO_BUSINESS_POOL_ID`, `KASSIST_COGNITO_CLIENT_ID` (no Admin pool vars — Admin login removed) |
| Amplify (admin, T-AWS-07) / any static host | Inject the same `window.KASSIST_CONFIG` object as `config.js` from environment variables at build/serve time; the committed `config.js` ships empty values = demo mode |
| Shape | `{ apiBaseUrl, region, cognito:{businessPoolId, businessClientId}, demoMode }` — `demoMode` auto-derives: true iff `apiBaseUrl` is empty |

Expected connection points once provisioned (all already stubbed UI-side):

| AWS piece (task) | UI hook |
|---|---|
| Cognito Business pool OTP (T-AWS-03, `KassistIdentity-dev` outputs `BusinessUserPoolId`) | Onboarding OTP step + `Authorization: Bearer <accessToken>` from `localStorage.kassist_token`; swap is inside `api.js#send()` only. Shop verification is automatic (GSTIN test registry / photo+name+location, `POST /shops/verification`) — never a Cognito claim, and there is no Admin pool/login |
| Ops console (no login) | `apps/admin` opens straight into the demo queue board; no sign-in gate, no `authorizeAdmin()` |
| API Gateway + WAF (T-AWS-06) base `/api/v1` | `apiBaseUrl` + endpoint paths in §4 table (SDD §9 normative set) |
| Aurora Serverless v2 (T-AWS-04) | Invisible to UI; all reads/writes go through API above |
| S3 presigned PUT (T-AWS-05, `POST /uploads/intents`) | Shop photo, register photo, discrepancy photos, catalogue images — file inputs call the intent flow in live mode, local object-URL preview in demo mode |
| Transcribe (T-AWS-09, gated T-AWS-02/OD-23) | Voice screen polls `GET /voice/drafts/{id}`; until validated, demo mode uses typed/mock transcript and the screen says so. No diarization copy anywhere |
| Textract / alt-OCR (T-AWS-10, gated OD-24) | OCR review batch screen; Tamil handwriting routes to fallback/human label, never silent auto-insert (BR-04) |
| EventBridge/SQS/SNS inbox (T-AWS-08) | Notifications inbox reads `GET /notifications`; push is a channel, inbox is the record (FR-NOT-002) |
| Amplify admin hosting (T-AWS-07) | `apps/admin/public/` is deploy-ready as-is |

Outputs the AWS lane must publish for the UI (CDK outputs already stubbed in
`infra/lib/identity-stack.ts`): `BusinessUserPoolId`, `AdminUserPoolId` (+ client
ids when user-pool clients are added), and the API Gateway URL from T-AWS-06.
Bucket name (`DocsBucketName`) is never needed browser-side (presigned PUTs only).

## 4. Requirement → screen → task → endpoint map

### Retailer/Supplier/Staff app (`apps/mobile/public/`)

| SRS FR | Screen / component | Task | SDD §9 endpoint (live mode) |
|---|---|---|---|
| FR-ONB-001 lang + OTP, throttle copy | Onboarding step 1 | T-020 / T-AWS-03 | Cognito USER_AUTH OTP direct (no gateway endpoint); `api.js` `auth.*` |
| FR-ONB-002 type/category, pharmacy BR-15 gate copy | Onboarding step 2 | T-021 | sent with verification submit (below); no separate shop-create endpoint in skeleton yet |
| FR-ONB-003 GSTIN-or-alternative, field-local GSTIN error | Onboarding step 3 | T-021 | `POST /shops/verification` (Session A skeleton route; auto-evaluation T-022) |
| FR-ONB-004 photo/details/location consent + manual fallback | Onboarding step 3 | T-021 / T-AWS-05 | `POST /uploads/intents` → complete — **not published yet**; client sends `photoAttached` flag only |
| FR-ONB-005 status visible, Pending ≠ Verified (BR-11/12) | Onboarding step 4 + Settings>Profile | T-022 | `GET /me` |
| FR-ONB-006 staff invite (idempotent), permissions | Settings>Staff | T-023 | `POST /shops/{id}/memberships` |
| FR-ONB-007 identity edit → Requires Review warning | Settings>Profile | T-023 | `PATCH /me/profile` |
| FR-CAT-005 selling price | Inventory row/detail | T-043 | shop-variant binding (inventory API) |
| FR-CAT-006 alias-aware search, variants distinct | Inventory search, Staff search | T-042 | `GET /products/search?q&lang` |
| FR-CAT-007 provisional proposal, blocked from bids | Inventory “Propose product” | T-043 | `POST /catalogue/proposals` |
| FR-INV-001/010 ledger-backed list | Inventory list | T-050/051 | `GET /shops/{id}/inventory` |
| FR-INV-002 register OCR init, per-line review | Sell>Register photo (review batch) | T-071 / T-AWS-10/11 | `POST /ocr/batches`, `…/lines/{id}/confirm` |
| FR-INV-003 manual init | Inventory>Add | T-051 | `POST /inventory/manual-init` |
| FR-INV-004/LOC-001 shelf location | Inventory detail | T-053 | `PUT /shops/{id}/variants/{vid}/location` |
| FR-INV-005 manual purchase | Inventory>Add purchase | T-051 | `POST /inventory/manual-purchase` |
| FR-INV-006 purchase OCR | Sell>Register photo (Purchase purpose) | T-071 | `POST /ocr/batches` (purpose=Purchase) |
| FR-INV-008 latest five + reverse w/ reason | Home peek + Inventory detail | T-052 | `…/movements?limit=5`, `POST /inventory/{id}/reverse` |
| FR-INV-009 reconciliation proposes adjustments | Inventory>Reconcile | T-052 | `POST /reconciliations` |
| FR-VOI-001 push-to-talk only, recording indicator, mic-denied fallback | Sell>Voice | T-061 / T-AWS-09 | `POST /voice/drafts` |
| FR-VOI-002 quantity extraction display, noise→no items | Sell>Voice draft | T-062 | draft items from `GET /voice/drafts/{id}` |
| FR-VOI-003/004 draft + Resolved/Ambiguous/Unresolved | Sell>Voice draft rows | T-062 / T-041 | `GET /voice/drafts/{id}` |
| FR-VOI-005 confirm, idempotent double-tap guard, negative override | Sell>Confirm sale | T-062 | `POST /voice/drafts/{id}/confirm` + `Idempotency-Key` |
| FR-VOI-006/INV-008 correction via reversal | Inventory detail>Reverse | T-063 | `POST /inventory/{id}/reverse` |
| FR-VOI-007 no diarization copy | Voice screen footnote | T-061 | — (copy guard) |
| FR-VOI-008 deferrable confirm, draft expiry note | Sell>Voice (“Confirm later”) | T-062 | draft persisted locally (FR-XCU-003) |
| FR-LOW-001 threshold edit reclassifies | Inventory detail | T-080 | shop-variant binding |
| FR-LOW-002 prioritised dashboard (near-empty first) | Home>Low & out | T-080 | `GET /inventory/low-stock?shopId=` (published) |
| FR-LOW-003 edge alerts (inbox copy) | Home + Notifications | T-080 | `GET /notifications` |
| FR-LOW-004 preventive/emergency Replenish prefill | Home>Replenish → Procure | T-080/T-100 | `POST /procurement-requests` |
| FR-LOW-005 7/30-day sold rate, labelled window, no forecast | Inventory detail insights | T-081 | movements-derived |
| FR-DIS-002 service area + radius | Supplier>Service area | T-090 | supplier profile API |
| FR-DIS-003 supplier search (no other retailer’s prices) | Procure>Suppliers | T-090 | discovery search |
| FR-DIS-004 availability declaration + “updated on” | Supplier>Availability | T-090 | supplier availability API |
| FR-BID-001 multi-item request, windows OD-12, provisional blocked | Procure>New request | T-100 | `POST /procurement-requests` |
| FR-BID-002 publish, precise location withheld | Procure>Publish | T-100 | `POST /procurement-requests/{id}/publish` |
| FR-BID-003/009 bid submit/edit version/withdraw | Supplier>Open requests | T-101 | `POST /requests/{id}/bids` |
| FR-BID-004 server-time deadline countdown + `serverNow` | Bid cards + supplier bid form | T-101 | deadlines in payload (BR-17) |
| FR-BID-006 cards: coverage/shortfall, margin vs markup labelled, missing-SP state | Procure>Bid cards | T-102 | `GET /bid-cards?requestId=` (published; client computes in demo, sorts/filters app-side) |
| FR-BID-007 shortfall: accept-available / follow-up / rebid / cancel; no auto-split | Bid card actions | T-102 | `POST /requests/{id}/rounds/{n}/select` |
| FR-BID-008 “No bids — Cancel / Re-run” | Procure empty state | T-102 | `POST /requests/{id}/rebid\|cancel` |
| FR-ORD-001/003 frozen terms + status history | Orders>Detail timeline | T-110 | `GET /orders/{id}` |
| FR-ORD-002 accept/reject (reason), expiry | Orders (supplier actions) | T-110 | `POST /orders/{id}/accept\|reject` |
| FR-ORD-004 retailer cancel, remainder-only post-receipt | Orders>Cancel | T-111 | `POST /orders/{id}/retailer-cancel` |
| FR-ORD-005 supplier cancel, mandatory reason dropdown | Orders>Cancel (supplier) | T-111 | `POST /orders/{id}/supplier-cancel` |
| FR-ORD-006/DEL-010 dispatch (Δstock = 0 stated), delay note | Orders>Dispatch | T-120 | `POST /orders/{id}/deliveries` |
| FR-ORD-007 outstanding qty derived (60+30+10) | Orders>Detail qty bars | T-111 | derived from receipts/adjustments |
| FR-DEL-003 Full/Partial receipt, extra-qty flag | Orders>Confirm receipt | T-121 | `POST /deliveries/{id}/receipts` |
| FR-DEL-006 discrepancy report (type/qty/comment/photos) | Orders>Report issue | T-122 | `POST /orders/{id}/discrepancies` |
| FR-DEL-007 respond/resolve, remedy needs new receipt for stock | Orders>Discrepancy thread | T-122 | `POST /discrepancies/{id}/respond\|resolve` |
| FR-DEL-008 remainder adjustment | Orders>Adjust remainder | T-122 | `POST /orders/{id}/quantity-adjustments` |
| FR-PAY-001 payable basis + adjustments visible | Orders>Payments | T-130 | `GET /orders/{id}/payable` |
| FR-PAY-002 record split payments, Recorded ≠ settled | Orders>Record payment | T-131 | `POST /orders/{id}/payments` |
| FR-PAY-003 acknowledge/dispute (reason) | Orders>Payments actions | T-131 | `POST /payments/{id}/acknowledge\|dispute` |
| FR-PAY-004 outstanding (acknowledged basis) + recorded-unack split | Orders summary + Home | T-132 | derived (C-03) |
| FR-PAY-005 statement reconciles | Orders>Statement | T-132 | `GET /counterparties/{id}/statement` |
| FR-PAY-007 overpay shows as credit | Orders>Payments | T-132 | derived, display-only (OD-16) |
| FR-PAY-008 staff sees no payment actions | Role switch = Staff | T-131/T-162 | 403 enforced API-side; UI hides by permission |
| FR-REV-001/002 two-way review gated on transaction | Orders>Review | T-140 | `POST /orders/{id}/reviews` |
| FR-REV-004 facts + rating separate on bid cards, “No ratings yet” honest | Bid cards, Suppliers | T-141 | `GET /suppliers/{id}/fulfilment` |
| FR-LOC-002/003 “Where is shampoo?” permission-filtered answer | Staff>Search | T-150 | `GET /shops/{id}/staff-search?q` |
| FR-LOC-004 location edit, no stock effect (stated) | Staff/Inventory detail | T-150 | shelf-location PUT |
| FR-LOC-005 voice lookup staged behind flag copy | Staff>Voice lookup | T-150 | stub until T-060/T-AWS-09 |
| FR-SHR-001 precise location only after acceptance, per order | Orders>Delivery location | T-151 | order-grant endpoint |
| FR-SHR-002 location/mic consent toggles, revocable | Settings>Privacy | T-151 | consent state in profile |
| FR-NOT-001…004 inbox, event-time shown, dedupe copy | Notifications (bell) | T-160 | `GET /notifications`, `POST /notifications/{id}/read` |
| FR-XCU-003 offline drafts + sync queue, idempotency keys retained | Sell drafts persist; offline banner; Settings>Sync | T-013 | local draft store = `createDraftStore` contract |

### Admin console (`apps/admin/public/`)

| SRS FR | Screen / component | Task | SDD §9 endpoint (live mode) |
|---|---|---|---|
| FR-ADM-001/Admin gate, suspend (history preserved) | Sign-in gate + Users table | T-014/T-161 | `GET/POST /admin/*` |
| FR-ONB-005 verification queue: Verified/Rejected/Requires Review + reason | Verifications queue | T-022/T-161 | `GET /admin/queues/*`, `POST /admin/*` |
| FR-ADM-002 catalogue/alias/image moderation | Catalogue proposals queue | T-161 | `GET/POST /admin/catalogue/*` |
| FR-ADM-003 review reports + discrepancy escalations | Review reports / Escalations queues | T-161 | admin queue APIs |
| FR-ADM-004 suspicious flags — honest flags only, no invented scores | Escalations queue flags | T-161 | admin queue APIs |
| FR-ADM-005 config: categories, cancel reasons (OD-13), windows (OD-12) | Config panel (read in demo) | T-161 | `admin_config` via admin API |

Every mutation in both apps carries an `Idempotency-Key` (generated once per
user intent, retained across retries — FR-XCU-001/C-05) and the demo adapter
enforces replay-returns-original, mirroring `services/api` T-012 behaviour.

## 5. Non-goals for this UI pass

Backend endpoints beyond the existing T-012 skeleton, the CDK stacks, DB
migrations, and real STT/OCR quality (native binding OD-01 is resolved:
Capacitor Android app in `apps/mobile/android`, see
`apps/mobile/docs/ANDROID_BUILD.md` + `ANDROID_TEST_REPORT.md`)
(T-060/T-070 spikes) are owned by their tasks above. Demo-mode adapters are
labelled “Demo data” in-product until `KASSIST_API_BASE_URL` is set; nothing in
demo mode claims AWS verification, gateway payment, forecast, or diarization.

## 6. Session B client-wiring status

Session B owns `apps/mobile/**`, `apps/admin/**`, this file. Session A owns
`services/api/**`, `infra/**`, `db/**`. Handoffs are sequential: A publishes
endpoint + sample payload, then B wires the screen. Config (API URL, region,
Business pool/client IDs) arrives via `KASSIST_*` env at sync time and is
never committed filled.

- **T-020 (item 1) — client complete, untestable live until A deploys.**
  `api.js` `auth.*`: Cognito-direct USER_AUTH OTP (SIGNIN_CONFIRMATION_CODE;
  SIGN_UP_CONFIRMATION_CODE + SignUp fallback for new numbers), token storage
  (access/id/refresh/expiry), proactive + 401 refresh-once-retry in `send()`,
  GlobalSignOut logout (Profile → Sign out, live only). Demo mode keeps the
  123456 rule behind the same surface. 9 unit tests (stubbed Cognito).
  Blockers: deployed pool + client ID from A; implicit-signup vs SignUp
  fallback depends on pool trigger config (T-AWS-03).
- **T-021/T-022 (item 2) — screens done earlier; live submit wired.**
  Onboarding submit posts to A's `POST /shops/verification` in live mode,
  local mirror in demo. Remaining: presigned photo upload (no
  `/uploads/intents` published yet), device-location capture (manual address
  fallback already present), separate shop-create endpoint if A splits it.
- **Item 3 catalogue/inventory (T-042/043/051/052/053) — wired.** Live
  commit adapter (`liveCommit` in `app.js`): movements (manual add, sale,
  OCR confirm), reverse, reconciliation (`countedQty` lines), shop-variants
  (price/threshold), shelf-locations, catalogue proposals (+opening
  movement). Home merges `GET /inventory/low-stock` rows when live.
  Demo seed SKUs remain until A publishes the T-040 catalogue export.
- **Item 4 voice/OCR (T-061/062/063/071) — wired to contracts.** Voice:
  live `POST /voice/draft` mapped to the client line shape, local parser
  fallback. OCR: `api.js` mock provider (`ocr.extractBatch`) — review UI
  unchanged; live attempts `POST /ocr/batches` and falls back to mock until
  published (T-070 spike). Confirms post `/inventory/movements`.
- **Item 5 low-stock/insights (T-080/081) — wired.** To-do merges live
  low-stock rows (qty/threshold). Insights: variant detail shows labelled
  7/30-day sold windows (seeded in demo); server-true rates need a range
  read (missing below).
- **Item 6 discovery/requests/bids (T-090 FR-DIS-003, T-100, T-102) —
  wired.** Multi-item request builder (add/remove lines; publish =
  create+publish chain), follow-up via `/requests/follow-up`, select
  (incl. accept-available split consent), rebid/close/cancel. Bid sorting
  + new Full-quantity-only filter. Nearby Suppliers search filters the
  local directory. `POST /requests` requires `deliveryPoint {lat,lng}` —
  onboarding now captures device coordinates ("Use my current location");
  text-only shops still need the geocode endpoint below.
- **Item 7 live screens — wired.** Orders respond/cancel/dispatch/receipt,
  discrepancies report/respond/resolve, payments record/acknowledge/
  dispute, reviews submit, staff invite, live staff search
  (`POST /staff/search`, debounced; qty shown only when server returns
  it), location-consent toggle, shelf locations. `ensureShopId()` resolves
  the shop from `GET /me` once (server-defaulted elsewhere).
- **Item 8 inbox/push (T-160) — wired.** Inbox fetches
  `GET /notifications?shopId=` on open (merged, server rows flagged);
  mark-read posts `/notifications/read`. Push: native token → guarded
  `POST /devices/push-tokens` when live; endpoint unpublished, token stays
  on device meanwhile.
- **Missing endpoints (concrete — for Session A/coordinator):**
  `POST /uploads/intents` (+complete) presigned photo upload ·
  `POST /ocr/batches` (202 + batch) · `POST /devices/push-tokens` ·
  `GET /products/search?q&lang` (T-042 read) · `GET /shops/{id}/inventory`
  full list (only latest/low-stock exist) · `GET /suppliers/search`
  (FR-DIS-003 discovery read) · `POST /geocode` address→lat/lng (or
  geocode-on-write at onboarding) · `POST /delivery-personnel` ·
  `PATCH /me/profile` (shop demographic edits) · `POST /onboarding/shops`
  (split from verification submit) · `GET /inventory/movements?from&to`
  (T-081 server-true rates) · order remainder-adjust route ·
  T-040 catalogue seed export file. Unmapped commit types fall back to
  the skeleton `POST /commits/demo` until their routes land.
- **Tests:** Session B suites 33/33 (`apps/mobile/test` + `apps/admin/test`,
  incl. new `live-wiring.test.mjs`). Root suite currently red only inside
  Session A's `services/api` tests (T-090 availability upsert; orders HTTP
  integration returning 500) while A is mid-edit — not B files.
- **T-161 (item 9):** unauthenticated local demo ops console complete
  (no login gate; `demo-operator` actions). Live ops APIs blocked on OD-28.
- **T-171/T-172 (item 10):** demo content + device verification ongoing per
  slice; user docs in `apps/mobile/docs/`.
- **Android (item 11):** Session B runs all sync/APK builds. Debug APK
  rebuilt per slice; release AAB process in `docs/ANDROID_BUILD.md`.
