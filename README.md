# K-Assist — Festive Retail Operations & Nearby Supplier Procurement

**Android-first grocery platform for Tamil Nadu kirana shops and their nearby suppliers.**
A retailer manages stock and sales on the phone, reorders from nearby wholesalers through a timed bidding round, receives partial deliveries, records payments, and tracks exactly what is outstanding — with staff helping inside the same shop, under controlled permissions.

Region: `ap-south-1` (Mumbai) · App ID: `io.kassist.app` · Language: Tamil + English · Scope: **grocery only**

Design docs: [SRS](Spec%20documents/SRS.md) · [System Design](Spec%20documents/SYSTEM_DESIGN.md) · [Implementation Tasks](Spec%20documents/IMPLEMENTATION_TASKS.md)

---

## ▶ Try the demo (2 minutes)

Install the APK, open **K-Assist**, choose your account type, and sign in with a seeded demo number below. On the OTP screen enter **`123456`** for every role — no real SMS is sent in demo mode.

| Role | Mobile number (enter exactly) | OTP screen code | What you will see |
|---|---|---|---|
| **Retailer** (shop owner) | `+919000000001` | `123456` | Seeded grocery shop, stock, Buy/Sell, orders & payments |
| **Supplier** (wholesaler) | `+919000000002` | `123456` | Nearby requests to bid on, orders to dispatch, payments to acknowledge |
| **Staff** (shop employee) | `+919000000003` | `123456` | Sign-in works; shop access follows the retailer's invitation & permissions (see [Staff](#10-staff-management)) |

**How demo sign-in actually works (dev environments only):** the app's OTP screen is backed by Cognito `USER_PASSWORD_AUTH` with the seeded demo password `Demo1234` (baked into dev/signed-demo builds by design). There is no Cognito client secret. Real SMS OTP via AWS End User Messaging is coded but **not deployed** — it waits on operator-supplied TRAI DLT Entity/Template IDs and an EUMS Sender ID ARN. Demo numbers can be signed into by anyone who knows them, so demo data only — never use this mode with real business data.

> **Test GSTINs for onboarding a new demo shop** (seeded registry `TEST_SEED`, *not* government verification): `33ABCDE1234F1Z5` (Meenakshi Stores) · `33AAKCS9999F1Z5` (Sri Lakshmi Traders) · `33PQRSK4567M1Z8` (Anbu Provision Store). Or skip GSTIN and verify with shop photo + name + location.

**Suggested 5-minute demo path:** Retailer sign-in → Stock (add/count) → Sell (type or speak a sale) → Buy (publish a request) → sign out → Supplier sign-in (`+919000000002`) → bid → Retailer: select bid → Supplier: accept & dispatch → Retailer: receive → Retailer: record payment → Supplier: acknowledge → outstanding ₹0.

---

## Contents

1. [What K-Assist does](#1-what-k-assist-does)
2. [Installation & authentication](#2-installation--authentication)
3. [The three roles](#3-the-three-roles)
4. [Retailer onboarding & verification](#4-retailer-onboarding--verification)
5. [Home screen & inventory](#5-home-screen--inventory)
6. [Sell — voice, text & photo sales](#6-sell--voice-text--photo-sales)
7. [Buy — procurement & bidding](#7-buy--procurement--bidding)
8. [Orders & fulfilment](#8-orders--fulfilment)
9. [Payments & outstanding balances](#9-payments--outstanding-balances)
10. [Staff management](#10-staff-management)
11. [AWS architecture — what runs where](#11-aws-architecture--what-runs-where)
12. [Data flow & security](#12-data-flow--security)
13. [Steps to reproduce](#13-steps-to-reproduce)
14. [Production readiness & limitations](#14-production-readiness--limitations)
15. [Project structure](#15-project-structure)
16. [Evidence index & glossary](#16-evidence-index--glossary)

---

## 1. What K-Assist does

Kirana shops lose money two ways during festival season: stock runs out quietly, and reordering means phoning wholesalers with no price comparison. Suppliers, in turn, can't see nearby demand. K-Assist puts both sides in one Android app:

- **Retailers** track stock, record sales (including by voice in Tamil/English), get low-stock alerts, publish a purchase request, compare supplier bids, receive partial deliveries, and settle payments with a clear outstanding balance.
- **Suppliers** discover nearby requests, quote quantity/price/delivery time, dispatch accepted orders, and acknowledge payments.
- **Staff** help the retailer search shelf locations and record sales — with only the permissions the owner grants.

Three rules shape the whole system (they are enforced in the backend, not just in the UI):

1. **Stock only moves on verified events.** A sale confirm, a stock count, or a verified receipt changes stock. Dispatch alone never does. Orders never auto-increase stock.
2. **Recording a payment is not receiving money.** A retailer *records* cash/UPI; the supplier *acknowledges* it. Outstanding balance counts acknowledged money only.
3. **Corrections never erase history.** Ledgers are append-only; mistakes are fixed with reversal/adjustment rows, so every rupee and quantity can be traced.

```mermaid
flowchart LR
    A["Retailer<br/>onboards shop"] --> B["Adds stock<br/>& prices"]
    B --> C["Records sales<br/>(voice / text / photo)"]
    C --> D{"Low stock?"}
    D -->|"Yes"| E["Publishes Buy request"]
    E --> F["Suppliers bid<br/>before deadline"]
    F --> G["Retailer selects<br/>best bid → order frozen"]
    G --> H["Supplier accepts<br/>& dispatches"]
    H --> I["Retailer verifies<br/>receipt (partial OK)"]
    I --> J["Record payment →<br/>supplier acknowledges"]
    J --> K["Outstanding ₹0<br/>· rate delivery"]
    D -->|"No"| C
```

---

## 2. Installation & authentication

### Installing the app

K-Assist is a **signed Android APK** (sideload) / **AAB** (Play Store), package `io.kassist.app`, version `1.0.0` (`versionCode 1`), min Android 8 (API 26). The signed production APK/AAB have been generated and their signatures verified; the production API URL and Cognito IDs are baked into that build. **Signed-build installation and end-to-end production validation on the physical Xiaomi device are still pending** — a signature was verified, a phone journey was not (see [Production readiness](#14-production-readiness--limitations)).

Fresh install (sideload):

```powershell
adb install app-release.apk
# or copy the APK to the phone and tap it (allow "Install via unknown apps" for the file manager)
```

Upgrading only works with the **same signing key**: `adb install -r app-release.apk`. A debug-signed build already on the phone cannot be upgraded in place by a release-signed build — uninstall it first (app data resets; server data is safe). This exact conflict currently exists on the demo Xiaomi and must be resolved that way, deliberately, before the signed build can be installed there.

### How the phone talks to the backend

```mermaid
sequenceDiagram
    participant App as Android app (WebView)
    participant Cog as Amazon Cognito
    participant GW as API Gateway (+ Cognito authorizer + WAF)
    participant Lam as AWS Lambda
    participant DB as Aurora PostgreSQL
    App->>Cog: Sign in (demo: USER_PASSWORD_AUTH<br/>production design: phone OTP)
    Cog-->>App: ID token (+ access / refresh tokens)
    App->>GW: HTTPS plus Authorization Bearer ID token
    GW->>GW: Validate token (pool, client, expiry)
    GW->>Lam: Invoke with verified claims (sub, phone, account_type)
    Lam->>DB: SQL transaction (Data API, shop-scoped)
    DB-->>Lam: Rows
    Lam-->>GW: JSON response
    GW-->>App: HTTP response → UI renders
```

| Environment | API base URL | Cognito pool | Client |
|---|---|---|---|
| Development (demonstrated) | `https://o1nr0ckzbd.execute-api.ap-south-1.amazonaws.com/dev/` | `ap-south-1_t4u7zlpJt` | `2ai9lfscnosnenklfrh37b2o89` |
| Production (deployed, device validation pending) | `https://0ridh27fo9.execute-api.ap-south-1.amazonaws.com/prod/` | `ap-south-1_FjsyRkUDm` | `23548narruoojs8hj8cp5e307m` |

Both pools live in `ap-south-1`. Pool/client IDs are **public identifiers, not secrets** — it's safe for them to be in the app. What must never be in the APK: a Cognito **client secret** (this app client has none), AWS access keys, or database credentials. The phone never connects to Aurora directly; only Lambda does, using credentials from Secrets Manager. Anyone can extract an APK, so anything in it must be treated as public.

### Authentication vs authorization — the distinction that matters

- **Authentication (Cognito):** *Who are you?* The user proves control of a mobile number (real design: SMS OTP; current deployed builds: seeded demo sign-in behind the `123456` screen). Cognito issues a JWT ID token. API Gateway's Cognito authorizer cryptographically validates it on every request — signature, expiry (60 min), and audience (must be the ID token for this app client; an *access* token is correctly rejected with 401).
- **Authorization (Lambda + Aurora):** *What may you touch?* On every call the backend resolves the token's `sub` → user → shop memberships in Aurora, then checks ownership/role/permission and shop scope server-side. Cognito groups (`retailers`/`suppliers`/`staff`) and the `custom:account_type` claim are only hints — a forged or stale claim can't widen access, because the database memberships decide. Staff tokens, for example, resolve their shop scope from active `shop_memberships` at request time.

Tokens are stored on-device, refreshed proactively (~30 s before expiry), and sign-out returns to the login screen and clears the cached shop. If a refresh is definitively rejected (400/401), the session is cleared; transient network/5xx failures keep the stored tokens instead of logging the user out (fix P1-D1, device-verified after the ₹11,000 payment test).

---

## 3. The three roles

| | Retailer | Supplier | Staff |
|---|---|---|---|
| **Who** | Kirana/grocery shop owner | Wholesaler / distributor | Employee invited by a retailer |
| **Signs in as** | `+919000000001` (demo) | `+919000000002` (demo) | `+919000000003` (demo seeded user) |
| **Can do** | Manage own shop stock & prices, record sales & purchases, publish Buy requests, select bids, verify receipts, record payments, invite staff | Discover nearby requests, submit/edit bids, accept orders, dispatch, acknowledge payments | Only what the owner granted: `locationSearch`, `stockView`, `inventoryHelp` — **never payments** |
| **Can never do** | See another shop's data; bid as a supplier from the retailer shop | See retailer stock/payments beyond own orders; see delivery address before being selected | Record payments, invite staff, change permissions, act on other shops |
| **Verified how** | Shop verification (GSTIN or photo) in §4 | Same shop-verification flow for its business premises | Invited by mobile by the shop owner; binds on accept (§10) |

Staff are not a fourth business: staff act *inside* the retailer's shop membership. A supplier staff invite is also possible in the backend, but the grocery MVP demo focuses on retailer staff.

---

## 4. Retailer onboarding & verification

**Step 1 — Sign in & pick a language.** Tamil or English; the choice follows the user through every screen and also selects the voice-recognition language (§6). OTP success proves only that this person controls the mobile number (rule BR-11). It proves nothing about the business.

**Step 2 — Shop details.** Account type (Retailer/Supplier), business category (**Grocery** for this MVP), shop name, address, and device/manual location. The backend creates the user, profile, shop, and owner membership (`shop_memberships` role `Owner`) in Aurora.

**Step 3 — Automatic verification.** The backend evaluates the shop immediately — there is no administrator queue and no human decision in this flow:

| Input | Backend check (today) | Result |
|---|---|---|
| GSTIN entered | Format validation, then lookup in `gstin_registry` | Found + `Active` → **Verified** (`GSTIN_DB`); not found / inactive → **Requires Review** with reason codes |
| No GSTIN | Shop photo + name + location all present | Complete → **Verified** (`PHOTO_NAME_LOCATION`); incomplete → **Requires Review** |
| Resubmission after flag | Corrected inputs re-evaluated; history appended (actor `System`) | Newest evaluation wins; originals preserved |

**Honesty box — what GSTIN verification is and isn't today.** The three GSTINs in the demo box (§ Try the demo) are **seeded test rows** (`source = TEST_SEED` in migration `0002_gstin_registry`, mirrored in the in-memory registry). Passing one proves the *flow* works; it is **not** a check against the government GSTN. Production verification needs a licensed GSTN-via-GSP provider (endpoint + keys, task T-024) feeding the same `gstin_registry` cache — the port contract exists, the provider does not. Never tell a judge "GSTIN verified with the government" for this build.

**Regulatory gate (scoped out of this MVP).** The schema/UI still carry a `Pharmacy` category inherited from the wider design; such shops are forced to `Requires Review` (`REGULATORY_GATE`, licence check OD-06) and cannot transact. The current MVP is **grocery-only** — pharmacy is not a supported vertical and no pharmacy features are claimed. Grocery shops are unaffected by the gate.

**Shop status & gating.** Only `Verified` shops can bid, order, or transact (rule BR-12); a flagged shop sees why, corrects the input, and resubmits. Suspended users are denied at the backend regardless of what the app shows. The ops console (`apps/admin`) is an unauthenticated **local demo shell** — it reads no backend data and decides nothing.

*Demonstrated:* retailer `Meenakshi Stores` and supplier `Sri Lakshmi Traders` both reached Verified live against the dev backend (Batch 3), and the production backend answered sign-in → verification → variants → movements with HTTP 200/201 on 2026-12-18.

---

## 5. Home screen & inventory

### Home — the shop's to-do list

The retailer's Home is a prioritised task list, not a dashboard of vanity numbers:

1. **Out-of-stock / low-stock alerts** (live from the backend) — tap *Buy urgently / Buy now* and you land directly on the Buy form with that item preselected (post-Batch-5 improvement, device-verified).
2. **Payments waiting** — e.g. the supplier's Home shows *"₹11,000 payment to confirm"*; the retailer's shows accepted orders awaiting receipt.
3. **Recent sales & movements** — the latest five inventory events (seed-era rows on a fresh install are local demo rows; live rows come from `GET /inventory/latest`).

Supplier Home mirrors this from the other side: open requests nearby, orders awaiting acceptance/dispatch, payments awaiting acknowledgement.

### Inventory — products, variants, and the ledger

A *product* (e.g. Toor Dal) has *variants* (500 g ≠ 1 kg — different SKUs, prices, and stock). Aliases map spoken/typed names (`Thuvaram Paruppu`, `Thuvaram`, `Thu. Parupu`) to one canonical variant, but an alias never merges incompatible pack sizes (rule C-06). Each shop binds its own selling price and low-stock threshold per variant (`shop_variants`).

**Every stock change is a ledger row** (`inventory_movements`: Opening / Sale / Purchase / VerifiedReceipt / Adjustment / Reversal) plus a recomputed projection (`qty_on_hand` per shop+variant). The projection is a cache — it can always be rebuilt from the ledger. Quantities are integers in the variant's unit; money is integer paise (₹440 = `44000` paise), so no rounding drift.

The **actual request flow** for every stock action (add, count, sell) is:

```mermaid
sequenceDiagram
    participant UI as Android UI
    participant GW as API Gateway
    participant Lam as Lambda (module + guards)
    participant DB as Aurora PostgreSQL
    UI->>GW: POST /inventory/movements<br/>Bearer ID token + body + Idempotency-Key
    GW->>Lam: Verified claims
    Lam->>Lam: Membership, permission,<br/>qty & variant validation
    Lam->>DB: ONE transaction: movement + projection + audit + outbox
    DB-->>Lam: Committed
    Lam-->>UI: 201 + updated quantity
    UI->>UI: Render new stock (no local-only truth)
```

Stock counting works the same way: enter the physical count → the app shows the adjustment delta (e.g. *"Adjustment of −22"*) → confirm → an `Adjustment` movement is written in one transaction → low-stock state flips immediately (Batch 5 proved 30 → 8 *Low*, +22 back to 30 *Ok*, with a notification). Reversals and reconciliation sessions follow the same append-only pattern.

**The slug→UUID bug (fixed, § evidence).** The on-device seed catalogue uses slug IDs like `v-oil`, but Aurora `variant_id` columns are UUIDs. A mutation sent before live hydration finished posted a slug and failed with Postgres error 42804 (*column variant_id is of type uuid*). Fix in three layers: (1) `GET /shops/{id}/variants` now unions shop bindings with the active catalogue so pickers always hold server UUIDs; (2) Aurora writes reject non-UUID variant IDs with a clean `400 VALIDATION` instead of a cryptic 503; (3) the app hydrates on Home/Sell/Staff too and bridges any remaining seed slug to its UUID by exact name (never guessing). Verified on the physical Xiaomi: *Price & place* save → “Saved.”, Add stock +1 → “Added.”, server quantity 40 → 41 → 40.

*Also demonstrated live:* add stock +5 (25 → 30), count-to-8 low-stock transition, restart persistence (force-stop + relaunch keeps session and quantities), and the Batch 3 opening-stock journey (provisional variant, price ₹45, threshold 5, qty 100).

---

## 6. Sell — voice, text & photo sales

The Sell section has three channels. They share one safety rule: **nothing deducts stock until the user reviews and confirms a draft** (rule BR-04). A misheard word can never silently corrupt the ledger.

| Channel | How it works today | Live status |
|---|---|---|
| **Voice** | Push-to-talk → on-device transcription → backend text parsing → review → confirm | ✅ Text path live (below); AWS Transcribe audio path **not complete** |
| **Text / manual** | Pick/search product, type quantity → confirm | ✅ Live (`POST /inventory/movements`, `Sale`) |
| **Photo (register/receipt)** | Photograph a handwritten register → OCR lines → per-line review → confirm | ⚠️ **Mock** — `POST /ocr/batches` returns 404; the client substitutes canned lines (`mock:true`). No live OCR accuracy is claimed |

### The Tamil/English voice workflow (precisely)

1. **Press-and-hold push-to-talk** (capture only while pressed, FR-VOI-001). Microphone permission is explicit; denial shows a "mic off" message with the manual picker as fallback — billing is never blocked.
2. **Android device-side `SpeechRecognition`** (`window.SpeechRecognition || webkitSpeechRecognition`) transcribes on the device. Language follows the UI: `ta-IN` when the UI is Tamil, `en-IN` otherwise.
3. **Interim results stream live** — partial transcript renders as you speak (`interimResults = true`); final text accumulates separately. Errors are distinguished: mic-denied vs no-speech vs unavailable/network.
4. **Normalisation** — Tamil number words and units are folded to numbers (`onnu` 1, `rendu/irandu` 2, `moonu` 3, `naalu` 4, `anju` 5, `aaru` 6, `ezhu` 7, `ettu` 8, `onbadhu` 9, `pathu` 10; `kilo`→kg, `dozen`→×12 piece, etc.).
5. **Backend parsing** — the confirmed text is sent to `POST /voice/draft`, which parses quantities and resolves each line against the shop's catalogue/aliases (variant identity checked *before* alias scoring). Unresolved/ambiguous lines stay explicit for the user to fix. **This step needs connectivity.** Offline, the app falls back to an equivalent local parser (`parseVoiceLocal`) so a draft can still be prepared — but a confirmed sale commit is a server write and needs the network. The workflow is therefore **hybrid, not offline**: local draft preparation, server-authoritative commit.
6. **Review & confirm** — tapped lines fill the sale form; the retailer confirms. Only then does Lambda write the `Sale` movement(s) in one transaction, update the projection, and re-evaluate low-stock (edge-triggered alert + inbox notification).
7. **Audio upload is parked.** The app records audio chunks and calls the upload hook, but the server Transcribe pipeline (S3 audio → SQS → Transcribe batch → draft) is **not end-to-end integrated**: the consumer code exists in `infra/lib/ai/`, the completion→draft wiring does not. Device `SpeechRecognition` does the transcription today. Speech accuracy on any given device/language is **not independently verified** — it depends on the device's recogniser, background noise, and code-mixed Tamil/English speech. Always demo voice with typed-text fallback ready.

Idempotency matters here: every commit carries an idempotency key, so a retry after a network drop applies **once** (rule C-05). Voice drafts/tasks that expire unconfirmed simply never touch stock.

---

## 7. Buy — procurement & bidding

When stock runs low (or the retailer plans ahead for a festival), the **Buy** flow turns a shortage into a timed mini-auction among nearby suppliers:

1. **Create request** — pick products from the shop catalogue (or a to-do preselects the low item), enter quantities, delivery address/text, urgency, delivery date/time expectation, and **bid duration** (closes-at). Published in one Aurora transaction: request + items + bidding round.
2. **Publish** — nearby eligible suppliers (service-area/radius + verified status, computed in Aurora) can now see it. Server time is authoritative for the deadline (BR-17); the client clock can never extend it.
3. **Supplier bids** — each supplier submits available quantity, unit price (paise), delivery estimate, and notes as a *versioned* bid (`v1`, `v2`… before the deadline; prior versions immutable). Bids after the deadline are rejected server-side.
4. **Deadline** — an EventBridge Scheduler one-shot fires at `closesAt`, with a lazy server-side check on every read/write as backstop. The round closes even if the scheduler is delayed.
5. **Bid cards** — the retailer compares cards: supplier, price, available qty, line total, and estimated margin vs selling price. Shortfalls are shown honestly — e.g. *requested 100 / available 94 → shortfall 6* — with "estimated margin (not guaranteed profit)" labelling. Multi-supplier fulfilment (splitting across suppliers) is a deliberate, explicit choice, never automatic.
6. **Select → freeze** — choosing a bid creates the order with the bid's price/qty **copied and frozen** (rule C-07). Later bid edits cannot change a placed order; the retailer sees the supplier's delivery address only *after* selection (privacy by design).

*Demonstrated:* Batch 3 UI journey (Basmati Rice 5 kg ×25 requested → bid ₹440/unit → order total ₹11,000) and Batch 5 (×10 at ₹420, supplier-visible request with IST→UTC `closesAt` honoured). Known fix history: the retailer UI originally never fetched `GET /bid-cards`, so bids from another device were invisible (P1-D2). The client now hydrates bid cards with supplier names when a request is opened, and `GET /requests` lists the retailer's own requests — both deployed and covered by tests, with the orders hydration device-proven.

**Discovery honesty:** nearby-supplier eligibility is computed from shop/supplier coordinates + service radius in Aurora. Shops onboarded without GPS fall back to Madurai demo coordinates in dev — production uses onboarding geolocation. Ratings shown in-app for nearby suppliers are local seed data (the reputation endpoint exists server-side; the client doesn't consume it yet).

---

## 8. Orders & fulfilment

```mermaid
stateDiagram-v2
        [*] --> RequestPublished
        RequestPublished --> BiddingClosed: deadline
        BiddingClosed --> OrderPendingAcceptance: retailer selects bid
        OrderPendingAcceptance --> Accepted: supplier accepts
        OrderPendingAcceptance --> Rejected: supplier rejects
        Accepted --> Dispatched: supplier dispatches, stock unchanged
        Dispatched --> PartiallyReceived: partial receipt verified
        Dispatched --> Fulfilled: full receipt verified
        PartiallyReceived --> Fulfilled: remaining loads verified
        Dispatched --> DiscrepancyOpen: short damaged or wrong item
        DiscrepancyOpen --> PartiallyReceived: remedy agreed
        Fulfilled --> [*]
```

| Step | Retailer sees / does | Supplier sees / does | Stock effect |
|---|---|---|---|
| **Order pending acceptance** | Order with frozen lines, total payable basis | New order; delivery address now visible | None |
| **Accept / reject** | Status + history timeline | **Accept order** or reject with reason | None |
| **Dispatch** | Dispatch notice with load quantities | Enter dispatched qty per item, delivery-person name; vehicle/contact fields exist in the model (display resolves to “—” until person details are wired server-side) | **Δ = 0** — goods in transit are not stock |
| **Receipt** | *Received full* or per-load quantities; photo evidence optional | Sees verified quantities | **+verified qty only**, one atomic transaction per load |
| **Partial receipts** | e.g. 60 + 30 + 10 against a 100-unit order → stock +60/+30/+10 | Outstanding qty decreases per load | Only verified increments |
| **Discrepancy** | Report missing/damaged/incorrect with photos & comment | Respond; remedy (replacement / quantity or payable adjustment) as a new row | Originals preserved; remedy is compensating |

Each axis (order, delivery, discrepancy, payment, review) keeps its **own status + history** — a payment never flips order status behind the scenes (rule C-10). Orders carry: party names, frozen unit prices, committed/dispatched/received/cancelled quantities, delivery-person and vehicle/contact details (as captured above), timestamps, and a full status history shown in the order popup to both parties.

*Fully demonstrated against the deployed dev backend, twice:* order `95ce196f…` (25 × ₹440 = ₹11,000) went Pending → Accepted → Dispatched (25→25→0) → Received in Full (25→25→25) in the Android UI on the emulator, corroborated by `GET /orders/outstanding` (`Fulfilled`, outstanding 0) and stock 0 → 25; Batch 5 repeated accept→dispatch→receipt via API (10/10/10, stock 30 → 40). Retailer/supplier order lists now hydrate from the server (`GET /orders`, party-scoped; deployed with the P1-D3 fix) instead of seed-only after a fresh install.

---

## 9. Payments & outstanding balances

**K-Assist records payments; it does not move money.** There is no UPI/bank integration, no gateway verification, and no automatic settlement in the MVP — the in-app copy says so ("transfer happens outside", "not gateway-verified"). Cash or UPI changes hands outside the app as today; the app records who says they paid, and the other party confirms.

```mermaid
sequenceDiagram
    participant R as Retailer app
    participant Lam as Lambda
    participant DB as Aurora
    participant S as Supplier app
    R->>Lam: POST /payments ₹11,000 UPI (fromShop → toShop)
    Lam->>DB: Tx: payment Recorded + outbox + audit
    DB-->>R: Recorded — "Waiting for approval ₹11,000"<br/>outstanding still ₹11,000
    S->>Lam: Acknowledge payment
    Lam->>DB: Tx: status Acknowledged (history row)
    DB-->>S: Acknowledged — "To pay ₹0 · settled"
    R->>Lam: GET /orders (re-read)
    Lam-->>R: acknowledgedPaise ₹11,000 · outstanding ₹0
```

**The demonstrated ₹11,000 example (physical Xiaomi, post-fix):**

1. Order `95ce196f…`: 25 × Basmati Rice 5 kg @ ₹440 = **₹11,000 payable basis**, previously zero payments (the Batch 5 P0 bug — the client omitted `fromShopId`/`toShopId` — had made UI recording fail with HTTP 400 for everyone).
2. **Retailer recorded ₹11,000 UPI** (note preserved) → status `Recorded`, *"Waiting for approval ₹11,000"*. Outstanding (acknowledged basis) correctly stays ₹11,000.
3. **Supplier acknowledged** → status `Acknowledged`, witnessed on the supplier Home to-do (*"₹11,000 payment to confirm"* → *"To pay ₹0 — settled"*).
4. **Backend persisted both steps** — independent re-read: payment `amountPaise 1100000`, `method UPI`, `status Acknowledged`, both shop IDs attached. **Outstanding balance = ₹0.** Full payment history appears in both parties' order views and counterparty statements (`GET /orders/payable`, `GET /counterparties/statement`).

Rules that protect the ledger: `Recorded` ≠ `Acknowledged` (rule C-03 — outstanding sums acknowledged only, recorded-unacknowledged shown separately); acknowledge/dispute/reverse are status transitions with history rows, never edits; idempotency keys make retries apply once; amounts are positive integer paise validated server-side. Batch 5 also proved the same lifecycle at ₹4,200 (10 × ₹420 → outstanding ₹0 after ack).

After acknowledged settlement, either party can rate the delivery (review versions are append-only; fulfilment *facts* — on-time, shortfall — are computed from orders/receipts, never overwritten by star ratings).

---

## 10. Staff management

**Why it exists:** a kirana counter needs hands. Staff must be able to find the shelf location and ring up sales without becoming owners of the money.

1. **Invite (owner only).** The retailer invites by **mobile number** (+ optional name) and ticks permissions. Only three flags are grantable — `locationSearch`, `stockView`, `inventoryHelp` — validated server-side; anything else (e.g. `payments`) is rejected with `400 VALIDATION`. There is deliberately **no payments permission to grant**.
2. **Accept (bind-on-accept).** The invitee signs in with that mobile (the OTP-proven number) and accepts; the backend requires the actor's mobile to match the invited mobile, then activates the membership (`shop_memberships`, role `Staff`, perms JSON). Double-accept → `409`.
3. **Work concurrently.** Staff can search shelf locations (`locationSearch`; quantities visible only with `stockView`) and help record inventory/sales (`inventoryHelp`) while the owner works the same shop from the same backend — every write is still shop-scoped, idempotent, and audited. Staff `/me` returns no shopIds by itself; scope resolves from active memberships per request, which is exactly why a staff token for Shop A sees **zero** orders from Shop B (verified live).
4. **Backend enforcement is the point.** The app hides buttons staff shouldn't see, but hiding is not security: Lambda re-checks `requireStaffPermission(...)` on every endpoint and rejects with `403`. A modified APK or a direct API call gains nothing.

To try it: Retailer (`+919000000001`) → invite staff mobile `9000000003` with `locationSearch` + `stockView` → sign in as Staff (`+919000000003` / `123456`) → accept → search a product's shelf location and view stock. Staff payment/order-financial actions remain denied by design. (Supplier-side staff invites follow the same backend path.)

---

## 11. AWS architecture — what runs where

Serverless-first, event-driven, one region (`ap-south-1`). Aurora PostgreSQL is the **single system of record** — no DynamoDB duplication, no always-on servers.

```mermaid
flowchart LR
    subgraph Phone["Android phone"]
        APP["K-Assist app<br/>Capacitor WebView · en/ta<br/>offline drafts · push-to-talk"]
    end
    subgraph AWS["AWS Cloud — ap-south-1"]
        COG["Cognito<br/>identity / JWT"]
        GW["API Gateway + WAF<br/>HTTPS entry · throttling"]
        LAM["Lambda per module<br/>onboarding · inventory · bidding<br/>orders · payments · notify"]
        AUR[("Aurora Serverless v2<br/>PostgreSQL — ledgers<br/>TX · audit · inbox")]
        S3[("S3 + KMS (private)<br/>photos · registers · audio")]
        EB["EventBridge + Scheduler<br/>deadlines · sweeps"]
        SQS["SQS + DLQ<br/>stt · notify · deadlines"]
        SNS["SNS notify-hints<br/>topic"]
        OBS["CloudWatch Logs/Metrics<br/>X-Ray tracing ACTIVE"]
        SEC["KMS · Secrets Manager · IAM<br/>CDK IaC"]
    end
    APP -->|"1 OTP sign-in"| COG
    APP -->|"2 Bearer ID token · HTTPS"| GW
    GW --> LAM
    APP -.->|"4 Presigned PUT (bypass GW)"| S3
    LAM -->|"3 Data API · ONE transaction"| AUR
    LAM --> EB
    EB --> SQS
    EB --> SNS
    LAM -.-x OBS
    SEC -.-> LAM
    SNS -.->|"push delivery: NOT live<br/>(no FCM yet)"| APP
```

### Every service, its job, and its honest status

**Status key:** ✅ Exercised end-to-end · 🟡 Deployed, partial/no E2E evidence · ⬜ Synthesised/planned only.

| Service | What it actually does in K-Assist | Status |
|---|---|---|
| **API Gateway (+ authorizer, CORS, throttling)** | Single HTTPS entry; validates the Cognito ID token on every route; injects verified claims into Lambda | ✅ Dev + prod deployed; 200 auth / 401 anon proven |
| **AWS WAF** | Managed rules + rate limiting in front of each API stage | 🟡 Deployed with Compute stacks; block behaviour not separately exercised in batch reports |
| **Lambda** | All business logic: per-module handlers + shared layers (authz gate, idempotency store, Aurora tx helper, audit/outbox writers). One function fronts the API; async consumers handle queues/events | ✅ Exercised across onboarding→payment journeys (dev + prod API smoke) |
| **Aurora Serverless v2 (PostgreSQL)** | System of record: 50 tables (migrations 0001–0004), append-only ledgers, FK/unique constraints, PITR. Lambda connects via **Data API** (HTTPS, no VPC endpoint/NAT cost); credentials live in Secrets Manager | ✅ Exercised: every journey above persists here; rejected-write + scale-to-pause behaviours observed |
| **Amazon Cognito** | Identity only: mobile sign-in → JWT (ID/access/refresh, 60 min / 30 d). Groups/claims are hints; Aurora memberships authorise | ✅ Demo-auth pools exercised (dev + prod). ⬜ Real SMS (EUM direct + DLT) coded, **not deployed** |
| **Amazon S3 (+ KMS SSE)** | Private storage for shop/register/receipt photos & audio; presigned PUT/GET only, never public | 🟡 Deployed; presign own-shop 200 / cross-shop 403 smoked. Photo persistence E2E **not** verified (preview-only in Batch 5) |
| **VPC** | Aurora cluster sits in private subnets; no public DB endpoint. Data API keeps this cheap (no NAT needed) | ✅ Deployed with Data stacks (dev + prod) |
| **AWS KMS** | Customer-managed key encrypting S3 + Aurora; key rotation | 🟡 Deployed (dev + prod); exercised implicitly by every encrypted write |
| **Secrets Manager** | Aurora master credential (generated secret); Lambda holds only the ARN | 🟡 Deployed; never in app/repo (`.env` git-ignored) |
| **EventBridge (+ Scheduler)** | Domain-event bus (`kassist-{env}`) + one-shot bid deadlines + 15-min sweeps. Outbox rows in Aurora publish here | 🟡 `KassistEvents-dev` deployed (Batch 2). Deadline lazy-check backstop proven; full event fan-out E2E evidence is limited. `KassistEvents-prod` **deferred** (hardcoded names collide with dev) |
| **Amazon SQS (+ DLQ)** | Durable queues (`stt-jobs`, `notify`, `deadlines`, `order-events` FIFO) between stages; retry → DLQ → alarm | 🟡 Deployed with Events-dev; poison/DLQ game-day not demonstrated |
| **Amazon SNS** | Notification fan-out topic (`kassist-notify-hints`) fed by the dispatcher | 🟡 Topic + dispatcher scaffold deployed. **Push delivery is not live**: no `google-services.json` (FCM), `POST /devices/push-tokens` → 404, token stays on device. The Aurora inbox is the record today |
| **CloudWatch** | Per-function logs/metrics; operators read health here (never the business ledger — that's Aurora) | ✅ Logs exercised in deploys/journeys. ⬜ Advanced alarms/dashboards synthesised, not signed off |
| **AWS X-Ray** | Distributed tracing (Lambda `Tracing.ACTIVE`, API sampling) GW → Lambda → Aurora/AI hops | 🟡 Enabled in deployed stacks; no trace evidence cited in batch reports |
| **IAM / CDK** | Least-privilege per-function roles (prefix/queue/topic-scoped); all infra as code, `dev → staging → prod` promotion by Lambda alias | ✅ CDK deployed Data/Identity/Compute (dev+prod) & Events (dev); bootstrap + synth gates proven |
| **Amazon Transcribe** | *Planned:* batch `ta-IN`/`en-IN` speech→text from S3 audio via SQS/Lambda | ⬜ Consumer code in `infra/lib/ai/`; audio upload/completion **not integrated** — device SpeechRecognition is used today (§6) |
| **Amazon Textract** | *Planned:* English printed receipt/register OCR only (Tamil handwriting is outside Textract support → alt/human route) | ⬜ Port code + routing logic exist; `POST /ocr/batches` 404, client uses mock lines |
| **Amazon Bedrock** | *Planned/optional:* semantic ranking of ambiguous product names, flag **OFF** by default | ⬜ Flag-gated Lambda scaffold only; deterministic resolver is authoritative |
| **Step Functions** | *Planned:* `RegisterOcrWorkflow` + `OrderOrchestration` durable multi-stage workflows with retry/catch | ⬜ Stack synthesises (tracing on); **not deployed**, order lifecycle runs in Lambda+Aurora today |
| **Location Service** | *Planned:* write-time geocoding only (eligibility stays in Aurora) | ⬜ Place-index code in AI stack; not deployed — onboarding/manual coords + Madurai dev fallback used |
| **Budgets / advanced alarms** | *Planned:* monthly budget 50/80/100% alerts + DLQ/drift alarms (needs OD-26 amount + email) | ⬜ Observability stack synthesises with required parameters; **not deployed** |

**Deployment snapshot:** ✅ `KassistData-dev/prod`, `KassistIdentity-dev` (demoAuth + prod demo pool), `KassistCompute-dev/prod`, `KassistEvents-dev`. ⬜ `KassistEvents-prod`, `KassistAi-*`, `KassistWorkflows-*`, `KassistObservability-*` synthesised only. Amplify (ops-console hosting) is secondary/demo-only and not relied on.

**Why these choices?** Aurora over DynamoDB: ledgers need joins, foreign keys, and multi-row ACID (receipt→stock, selection→order, payment→outstanding) — one transaction in one Lambda gives both serverless ops and relational guarantees. Serverless over containers: festival peaks with near-zero idle cost (Aurora min-ACU discipline), no servers to patch. Data API over RDS Proxy (for now): HTTPS access without NAT fixed cost; revisit at load-spike. Every deviation above (no FCM, no Transcribe…) is labelled instead of papered over.

---

## 12. Data flow & security

**Read path:** App → `GET` with Bearer ID token → API GW authorizer → Lambda resolves memberships → shop-scoped Aurora SELECT → JSON → UI hydrates (variants, orders, bid cards, notifications). Lists are party-scoped server-side: retailer sees own, supplier sees own-as-supplier, staff/other shop sees none.

**Write path:** App → `POST` (Bearer token + validated body + `Idempotency-Key`) → Lambda guards (verified shop, role/permission, integer paise/qty bounds, UUID variant IDs, server-time deadlines) → **one Aurora transaction** (domain rows + ledger + projection + audit event + outbox row) → response. Failure anywhere rolls back everything — no partial stock/payment writes.

| Concern | How it's handled |
|---|---|
| **Token validation** | API GW Cognito authorizer (signature/expiry/audience) on every route except `/health` + CORS preflight; ID token required (access token → 401, proven live) |
| **Authorization** | Lambda re-resolves `sub` → Aurora memberships; owner/staff-permission/supplier-party checks per endpoint; deny by default |
| **Shop isolation** | Every query scoped by membership-derived shopIds; cross-shop presign → 403, cross-shop reads → empty/403 (all proven) |
| **Input validation** | Money as positive integer paise, quantities as bounded integers, GSTIN format, staff-perm allowlist, UUID guards (clean 400s, never raw SQL errors to users) |
| **Persistence & idempotency** | Append-only ledgers + projections; `IdempotencyKey` unique per (actor, scope) — retries/replays return the stored result, never double-apply |
| **File security** | S3 private + KMS, Block Public Access; short-lived presigned URLs only; prefix-scoped IAM. Photo *persistence* E2E unverified (preview-only today) |
| **Errors** | Structured envelope (`code`, message, request-id); live-commit failures surface as banners — no silent local fallback pretending success |
| **Secrets** | DB credentials in Secrets Manager, provider keys env-only; APK carries only public pool/client IDs + API URL; keystores git-ignored |
| **Observability** | CloudWatch logs per function (request-id correlated), X-Ray tracing enabled; Aurora `audit_events` is the *business* audit (CloudWatch is not the ledger) |
| **Why no direct DB?** | The DB port is never exposed to phones. Direct access would need credentials in every APK (public by extraction), bypass shop-isolation/validation, and couple the app to the schema. Lambda is the only DB client — one place to enforce every rule |

Offline behaviour, honestly: drafts (voice text, forms) persist on-device with a backup state key and sync queue, and valid-token restarts restore cleanly (device-proven). Confirmed commits are server writes — the app needs connectivity (or queues the draft) and the server stays authoritative on conflict. Cold start with a *definitively rejected* token clears the session by design; transient failures no longer do (P1-D1 fix).

---

## 13. Steps to reproduce

### A. Run the test suite locally (no AWS needed)

Prereqs: Node ≥ 20 (Node 24 for Android sync/Gradle toolchain).

```powershell
npm test                  # services/api + apps/mobile + apps/admin (162+ tests)
npm run check:migrations  # 50 tables, seeds, grants, up/down syntax
```

Local mode uses in-memory repositories behind the same interfaces; migrations target Aurora PostgreSQL (CI applies them to a real Postgres 16). Note: one mobile UI test reads root `UI_TRACEABILITY.md` — if you reorganise the docs, keep that path (or update `apps/mobile/test/ui.test.mjs`) or that single test fails with ENOENT while the rest pass.

### B. Run the web shell in mock/demo mode

```powershell
cd apps/mobile
npm install --no-workspaces
npm run serve             # fully usable offline against on-device seed data
```

Mock mode (no `KASSIST_API_BASE_URL`) exercises the same UI/API shapes with local state — good for UI review, proves nothing about AWS.

### C. Build & install the dev APK against the deployed dev backend

```powershell
cd apps/mobile
# PowerShell can't hold an empty env var — set KASSIST_API_PREFIX via a Node driver
# (see scripts/android-sync.mjs header; Batch 5 addendum), or set in your shell:
$env:KASSIST_API_BASE_URL = "https://o1nr0ckzbd.execute-api.ap-south-1.amazonaws.com/dev"
$env:KASSIST_API_PREFIX = ""   # stage-root routing (dev shape)
$env:KASSIST_DEMO_AUTH = "1"
$env:KASSIST_DEMO_PASSWORD = "Demo1234"
$env:KASSIST_COGNITO_BUSINESS_POOL_ID = "ap-south-1_t4u7zlpJt"
$env:KASSIST_COGNITO_CLIENT_ID = "2ai9lfscnosnenklfrh37b2o89"
npm run android:sync
npm run android:build:debug
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

Then sign in with a demo number + `123456` (top of this README) and walk the suggested demo path. Full build guide: [apps/mobile/docs/ANDROID_BUILD.md](apps/mobile/docs/ANDROID_BUILD.md).

### D. Signed production build (APK + AAB)

One-time: create the upload keystore **outside the repo**, back it up offline (losing it blocks all future updates), and put four secrets + five variables in GitHub Environment `production` (see [.github/workflows/release.yml](.github/workflows/release.yml) header and [production-keys-guide](infra/docs/production-keys-guide.md)). Then:

```powershell
# Local equivalent: env-only signing (build.gradle reads KASSIST_KEYSTORE_*)
$env:KASSIST_KEYSTORE_PATH = "D:\Keys\kassist-release.jks"
$env:KASSIST_KEYSTORE_PASSWORD = "<store password>"
$env:KASSIST_KEY_ALIAS = "kassist"
$env:KASSIST_KEY_PASSWORD = "<key password>"
cd apps/mobile
node scripts/release-check.mjs   # hard gate: no demoAuth, no backup, no debuggable
npm run android:sync             # with PROD_* env (prod API URL + prod pool/client)
cd android
.\gradlew.bat bundleRelease assembleRelease   # AAB for Play, APK for sideload
```

**First install of a differently-signed build:** `adb uninstall io.kassist.app` first, then install. Verify with `apksigner verify` — then still install-test on a real phone; a valid signature is not a validated app.

### E. Deploy the AWS backend (CDK, `ap-south-1`)

```powershell
cd infra
$env:AWS_PROFILE = "kassist"; $env:CDK_DEFAULT_ACCOUNT = "<account-id>"; $env:CDK_DEFAULT_REGION = "ap-south-1"
npx cdk deploy KassistData-dev KassistEvents-dev
npx cdk deploy KassistIdentity-dev --context demoAuth=true   # demo pool; real SMS needs DLT/EUMS params (no defaults — never invent)
npx cdk deploy KassistCompute-dev --context demoAuth=true
npx cdk deploy KassistData-prod --context stage=prod
npx cdk deploy KassistCompute-prod --context stage=prod --context demoAuth=true `
  --context existingBusinessPoolArn="arn:aws:cognito-idp:ap-south-1:<account>:userpool/ap-south-1_FjsyRkUDm"
# Apply db/migrations 0001–0004 (CI job / one-shot Lambda) — never hand-edit prod tables
```

Seed the three demo users in Cognito (`admin-create-user` + groups + `custom:account_type`/`primary_shop_id`, status handled by the app's first-sign-in challenge) — see [production-keys-guide](infra/docs/production-keys-guide.md). Do **not** deploy `KassistAi-*` / `KassistWorkflows-*` / `KassistObservability-*` expecting working features: they synthesise scaffolds (Observability also needs OD-26 budget/email parameters).

### F. Reproduce the ₹11,000 journey

Retailer `+919000000001` → publish Basmati Rice 5 kg ×25 → Supplier `+919000000002` bids ₹440 → Retailer closes & selects → Supplier accepts & dispatches 25 → Retailer receives full → Retailer records ₹11,000 UPI → Supplier acknowledges → verify `GET /orders` shows `outstandingPaise 0` and stock +25. (Exact IDs/evidence: [payment-integration-report](infra/docs/payment-integration-report.md).)

---

## 14. Production readiness & limitations

| Tier | Items |
|---|---|
| ✅ **Implemented & demonstrated** (dev backend, emulator and/or physical Xiaomi) | Demo-auth sign-in (all roles) · automatic onboarding/verification · inventory add/count/reverse + low-stock transitions · voice **text** draft + manual sales · Buy publish → supplier bid → select/freeze · accept → dispatch → full/partial receipt · ₹11,000 record→acknowledge→₹0 outstanding (Xiaomi) · slug→UUID fix (Xiaomi) · orders/requests/bid-cards hydration (P1-D2/D3) · session-survival fix (P1-D1) · in-app inbox + mark-read |
| 🟡 **Deployed / coded, not fully verified** | Production backend (Data+Compute+prod pool) — API-verified 2026-12-18, **signed APK not yet install-validated on Xiaomi** · S3 presign (smoked; photo persistence unverified) · WAF, X-Ray, KMS/Secrets (deployed, lightly exercised) · Events-dev/SQS/SNS scaffolds (no DLQ game-day; push delivery absent) · staff concurrent ops (backend-proven; UI persona flow partial) |
| ⬜ **Incomplete / planned — do not claim** | Real SMS OTP (DLT/EUMS pending) · AWS Transcribe audio pipeline · live OCR (Textract/alt) — photo sales are mock · Bedrock assist (flag OFF) · Step Functions workflows · Location Service geocoding · FCM push delivery · advanced CloudWatch alarms + Budgets · GSTN-via-GSP government verification · multi-device retailer lists beyond current hydration |

**Signed production build status (read carefully):** the signed production APK **and** AAB have been generated and their signatures verified, with the production API URL (`…/prod/`) and production Cognito pool/client baked in, and demo login intentionally enabled in that build (operator-accepted risk, flagged by `release-check`). **However:** (1) the signed APK has **not** passed installation + end-to-end validation on the Xiaomi physical device; (2) that device still carries an older K-Assist build whose package/signature lineage conflicts with the release build. Safe resolution: confirm nothing unsynced matters on the old install (server data is safe; local drafts are not), `adb uninstall io.kassist.app`, install the signed APK, then run the demo path + ₹11,000 check before calling production verified. **Do not claim production workflows are verified merely because the signed build succeeded.**

Other known limits: authorizer 401 bodies carry no CORS headers (mitigated by proactive refresh); dev geo fallback (Madurai) when GPS absent; dispatch vehicle/contact shows “—” until wired; New-item shelf value not persisted live; Tamil UI coverage has cosmetic English remnants; targetSdk 37 Play acceptance to confirm at upload.

---

## 15. Project structure

```text
K-Assist/
├── apps/
│   ├── mobile/            # Android app (Capacitor WebView, framework-free JS)
│   │   ├── public/        # UI + api.js (Cognito/Bearer) + app.js (flows) + config.js (generated)
│   │   ├── android/       # Gradle project (io.kassist.app) · scripts/ sync + release-check
│   │   └── docs/          # ANDROID_BUILD.md · test report · android-shots/
│   └── admin/             # Ops console — local demo shell only (no backend, no login)
├── services/api/          # Lambda business logic (modules, guards, voice parser, staff, verification)
├── infra/                 # AWS CDK: 7 stacks (data · identity · compute · events · ai · workflows · observability)
│   └── docs/              # Batch 2–5 reports · payment/inventory fixes · production keys/entities
├── db/migrations/         # 0001 init (50 tables) · 0002 GSTIN registry · 0003 Aurora · 0004 push tokens
├── Spec documents/        # SRS · System Design · Implementation Tasks
```

Frontend owns presentation, drafts, and device capabilities (camera/mic/recognition). Backend (Lambda) owns every business rule and permission. Aurora owns truth: ledgers, projections, memberships, inbox, audit. If the three ever disagree, Aurora wins and the UI re-hydrates.

---

## 16. Evidence index & glossary

**Read in this order to audit every claim above:** [Batch 3 report](infra/docs/batch-3-report.md) (first full journey) · [Batch 5 report](infra/docs/batch-5-report.md) (feature matrix + P0/P1 defects) · [Payment integration report](infra/docs/payment-integration-report.md) (P1 fixes + Xiaomi ₹11,000) · [Inventory 42804 fix](infra/docs/inventory-42804-fix.md) (slug→UUID) · [Batch 4 report](infra/docs/batch-4-report.md) (release prep) · [Production keys guide](infra/docs/production-keys-guide.md) (prod pool/backend) · [Batch 2 readiness](infra/docs/batch-2-readiness.md) & [region matrix](infra/docs/region-service-matrix.md) (deploy gates).

| Term | Plain-English meaning |
|---|---|
| **ID token / JWT** | Cognito-signed proof of sign-in; sent as `Authorization: Bearer …`; carries `sub`, phone, account hints |
| **Ledger / movement** | Append-only stock/money history row; corrections are new rows, never edits |
| **Projection** | Fast current-balance cache rebuilt from the ledger (e.g. `qty_on_hand`) |
| **Idempotency key** | Client-generated dedupe key; a retried request applies exactly once |
| **Presigned URL** | Short-lived S3 link minted by Lambda for one file operation on one shop prefix |
| **ACU** | Aurora Capacity Units — Serverless v2 scaling/billing unit (pauses toward 0 when idle in dev) |
| **Outbox** | Aurora rows written in the same transaction as the change, published to EventBridge after commit |
| **DLQ** | Dead-letter queue: poison messages land here for inspection/replay instead of looping forever |

**One journey to remember (the whole system in one story):** a Madurai grocer onboards with a test GSTIN, adds Basmati stock, sells by speaking Tamil on push-to-talk (device transcription → backend parsing → confirm), gets a low-stock alert, publishes a Buy request, compares a ₹440 bid, freezes an ₹11,000 order, verifies 25 bags on delivery, records an ₹11,000 UPI payment outside the app, watches the supplier acknowledge it to ₹0 outstanding — while invited staff find shelf locations and help sell, every step validated by Cognito identity, authorized by Aurora memberships, and persisted as one-transaction ledger writes in `ap-south-1`. That is K-Assist today — grocery-only, honestly scoped, and demo-ready with the numbers at the top of this page.

