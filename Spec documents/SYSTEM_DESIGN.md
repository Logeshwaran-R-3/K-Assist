# System Design Document (SDD)
## Festive Retail Operations & Nearby Supplier Procurement Platform (K-Assist)

| Field | Value |
|---|---|
| Document ID | KASSIST-SDD-001 |
| Version | 1.2 |
| Implements | `SRS.md` KASSIST-SRS-001 v1.2 (FR-ONB…FR-XCU + FR-AWS-001…012, BR/NFR/OD IDs normative; FR-ONB-009 added) |
| Revision | v1.2 (T-AWS-03 revision): Admin login/Cognito Admin pool removed — single Business pool (mobile OTP, EUM SMS direct); shop verification automatic (GSTIN registry / photo+name+location, flagged otherwise — §7 S1, §8.1, §10). v1.1 AWS-centric: AWS is the execution backbone (serverless-first, event-driven). v1.0 module logic, schema (§8), state machines (§16) and consistency rules (§5) are preserved; deployment units changed from containers to API Gateway + Lambda, PostgreSQL → Aurora Serverless v2, DB queue → SQS/EventBridge/Step Functions. See `AWS_UTILIZATION_MATRIX.md` |
| Next | `IMPLEMENTATION_TASKS.md` builds this design in dependency order (§19 AWS tasks T-AWS-*) |

> **Reading rule.** SRS = *what*. This SDD = *how*, within the same module names, entities, statuses (SRS §14) and consistency rules (§5 below). Anything marked *Recommendation* needs a recorded decision before it becomes binding; everything else traces to an SRS FR/BR.

---

## 1. Architectural overview

K-Assist is a **mobile-first, AWS-native serverless system**: API Gateway + Lambda (per-module functions over shared layers) execute all business logic; **Aurora Serverless v2 (PostgreSQL)** is the single transactional system of record; **S3** holds all photos/audio; **EventBridge + SQS + Step Functions** carry every asynchronous workflow (OCR, transcription, deadlines, order orchestration, notifications); **Cognito** owns identity; **SNS** fans out notifications; **CloudWatch + X-Ray** observe everything. Long-running AI (Textract/Transcribe/Bedrock-optional) runs as async jobs behind Lambda/SFN orchestration. Every multi-row commit (receipt→stock, selection→order, payment→outstanding) is one Aurora transaction inside one Lambda invocation — serverless deployment, relational guarantees.

```text
Retailer/Staff app ─┐  Cognito JWT     ┌────────────────────────────────────────────┐
Supplier app ───────┼─────────────────►│ API Gateway (+WAF, throttling)             │
Ops console (demo) ─┘                  │   └─► Lambda per module (inventory, bids,  │
                                       │       orders, payments, resolver, notify…) │
 S3 presigned PUT ──► S3 buckets ─┐    └──────┬──────────────┬──────────────┬───────┘
 (photos/register/audio)          │           │              │              │
                                  ▼           ▼              ▼              ▼
                            EventBridge   Aurora       Step Functions   SNS topics
                            bus + rules   Serverless v2  (OCR workflow,  (bid/order/
                                  │       (ledgers,      order orch.)    payment fan-out)
                                 ├────►    audit, inbox)       │
                                  │           ▲                ▼
                                  └─► SQS (+DLQ) ──► Lambda consumers (Transcribe/Textract
                                                     jobs, push dispatch, deadline sweeps)
 CloudWatch (logs/metrics/alarms) · X-Ray (traces) · KMS/Secrets/IAM/CDK (guardrails+IaC)
```

## 2. Architecture style and rationale

**Chosen (v1.1, supersedes R-ARCH-01): serverless-first modular functions on AWS.** API Gateway fronts per-module Lambda functions (shared auth/idempotency/DB layers; module ownership still enforced — no cross-module table writes except via owning services, §6). Aurora Serverless v2 gives pilot-scale ACID ledgers (FR-DEL-005) with scale-to-near-zero cost between festive peaks; EventBridge/SQS/SFN replace any self-built scheduler/queue. Rationale: mandatory AWS evaluation + hackathon-feasible ops (no always-on servers to patch/scale) + managed retries/DLQs replace custom job plumbing. Cold-start risk is bounded: Aurora min-ACU > 0 during business hours (NFR-AWS-01), provisioned concurrency only for commit-path functions if load tests demand.

Alternatives rejected for MVP: containers/ECS-Fargate monolith (always-on cost, no evaluation advantage — revisit only if Lambda limits bite); DynamoDB as system of record (§28 — relational joins/transactions dominate); API-Gateway-only mock backends (no logic); full event sourcing (complexity); Kafka/MSK (ops overkill vs SQS+EventBridge). Ledger tables + append-only histories in Aurora remain the audit mechanism (CloudWatch is *not* the business ledger, FR-AWS-012).

## 3. System context diagram

```text
 Retailer ─► Mobile app ─┐
 Supplier ─► Mobile app ─┤  Cognito JWT          ┌──────────────────────────────┐
 Ops console (local demo, no login) ────► (demo state only; no AWS admin API) │ AWS (ap-south-1, OD-22)      │
                                                 │ API GW+WAF → Lambda modules  │
                                                 │ Aurora Serverless v2 · S3+KMS│
                                                 │ EventBridge · SQS+DLQ · SFN  │
                                                 │ SNS · CloudWatch · X-Ray     │
                                                 └──────┬───────┬───────┬───────┘
                                  Cognito/SMS ◄───────┘       │       └───────► SNS → devices
                                  Location Svc ◄──────────────┤  Textract/Transcribe (jobs)
                                  Bedrock (opt-in flag) ◄─────┘  Alt-OCR port (Tamil handwriting)
 GST verification: automatic registry lookup (TEST_SEED in dev; GSTN-via-GSP port in production, FR-ONB-009/OD-07) — Cognito never verifies GSTIN (FR-AWS-001)
 Payment gateway: NONE in MVP (SRS §16) — AWS records settlements, never verifies cash (BR-16)
```

External systems are AWS-managed ports with adapters; no port's failure may corrupt the Aurora ledger core (fallbacks: manual entry, inbox-as-record, flagged-for-correction resubmission for verification, hybrid on-device voice drafts).

## 4. Container/component diagram

| Container | Responsibility | Talks to |
|---|---|---|
| Mobile apps (Retailer/Staff, Supplier) | Onboarding UI, push-to-talk capture, camera capture, offline draft store + sync queue, inbox display. Talks only to Cognito + API Gateway + presigned S3 PUTs (never AWS keys) | Cognito, API GW, S3 |
| Ops console (local demo; optional Amplify static hosting) | Flagged-verification visibility + catalogue/moderation/config queue demos (OD-27). **No login, no Admin API authorizer**; demo/local state only — never a production principal (OD-28) | Local demo state only |
| API Gateway (+WAF, usage plans/throttle) | REST endpoints (§9), Cognito authorizers, request validation, CORS | Lambda |
| Lambda functions (per SRS module §6) | All transactional logic; shared layers: authz gate, idempotency, Aurora tx helper, outbox publisher | Aurora, S3, EventBridge, SQS, SFN, SNS, Textract/Transcribe/Bedrock/Location SDKs |
| Async consumers (Lambda on SQS/SFN) | STT/OCR jobs, push dispatch, deadline sweeps, low-stock sweep, replay checks, reputation aggregates | Aurora, S3, SNS/push |
| Aurora Serverless v2 PostgreSQL | System of record (§8/§28), KMS-encrypted, backups/PITR | — |
| S3 (photos/audio/docs buckets) | Shop/register/product/discrepancy images, voice audio; lifecycle + signed access (§29) | Lambda/SFN via events+presign |
| EventBridge bus + Scheduler | Domain events (§29), bid/acceptance deadlines, sweep schedules | SQS, SFN, Lambda, SNS |
| Step Functions | OCR workflow + Order orchestration (§29) with retries/timeouts/error branches | Lambda states |

## 5. Mandatory consistency rules (how enforced)

IDs C-01…C-10 map 1:1 to the prompt's rules and SRS BRs. Enforcement point named for each — testable in Tasks §17.

| ID | Rule | Enforcement |
|---|---|---|
| C-01 (=BR-01) | Orders never auto-increase stock | Only `ReceiptService.commitReceipt` writes `VerifiedReceipt` movements; no order/dispatch code path references inventory writer (code-review + TC-INV negatives) |
| C-02 (=BR-02) | Partial receipts stock verified qty only | Receipt items validated ≤ dispatched+flagged-extra; movement delta = verified qty (FR-DEL-003) |
| C-03 (=BR-16) | Recorded ≠ acknowledged settlement | `PaymentTransaction.status` machine (§17); outstanding view sums `Acknowledged` only, shows `RecordedUnacknowledged` separately |
| C-04 (=BR-06) | Corrections preserve originals | Append-only ledgers/histories; compensating rows (`ReversalOf`, `PayableAdjustment`, review version); UPDATE/DELETE revoked on ledger tables at DB-grant level |
| C-05 (=BR-07) | No double-apply on retry | `IdempotencyKey` unique (actor, endpoint-scope, key) + per-ledger `idempotency_key` unique per shop; replay returns stored response ref |
| C-06 (=BR-08) | Aliases never override variant identity | Resolver filters candidates by brand/variant/pack/unit/category *before* alias scoring; incompatible alias hit → disambiguation, not merge |
| C-07 (=BR-09) | Frozen bid terms | `OrderItem` copies bid-version values at creation; bid rows immutable post-selection except status; change requires new version + retailer re-confirm (FR-BID-005) |
| C-08 (=BR-01/02) | Receipt/stock/outstanding atomic | Single DB transaction in `commitReceipt` (FR-DEL-005); failure → rollback all |
| C-09 | Derived values never sole copy | Stock projection + outstanding + outstanding-qty are recomputed/checksummed from ledgers by scheduled job (§18/§22); drift → rebuild + alert |
| C-10 | Independent state axes | Order / Delivery / Discrepancy / Payment / Review each own status column + history; no cross-axis status overwrite (e.g. payment never flips order status except terminal-derivation rule §16) |

**Normative examples (must hold in any implementation; SRS §18):** Toor Dal aliases `Thuvaram Paruppu|Thuvaram|Thu. Parupu` resolve to one canonical product while `500 g` ≠ `1 kg` SKUs; bid card for requested 100 / available 94 shows shortfall 6 with "Estimated margin (not guaranteed profit)"; receipts 60+30+10 against a 100-unit order move stock +60/+30/+10 only; payable ₹10,000 with ₹4,000 acknowledged cash + ₹2,000 recorded-unacknowledged UPI shows outstanding ₹6,000 (acknowledged basis) + ₹2,000 pending. Full-ID traceability is by family ranges (e.g. `FR-BID-001…010`) in SDD §6/§9 tables and Tasks Req fields, resolving to the SRS §19 matrix — ranges are inclusive, so every individual FR-ID is covered.

## 6. Module responsibilities (maps to SRS modules)

| Module (SRS) | Owns (tables/services) | Key FRs | Must not do |
|---|---|---|---|
| Identity & Onboarding (M1) | User, profiles, Shop, Verification, Membership; OTP session service | ONB-001…008 | Treat OTP as business proof |
| Catalogue (M2) | Product, Variant, Alias, Image, ShopVariant (price/threshold binding service) | CAT-001…007 | Merge variants on name alone |
| Inventory (M3/M9 core) | InventoryMovement ledger, Inventory projection, adjustments/reconciliation, recent-five query | INV-001…010 | Accept writes except via typed movement services |
| Voice (M3A) | VoiceSaleDraft/Item, STT port client, resolver invocation, confirm→Sale movements | VOI-001…008 | Capture without activation; auto-commit |
| OCR (M2/M3B) | OcrReviewBatch/Line, OCR port client, review→Purchase/Opening movements | INV-002, INV-006 | Auto-insert uncertain lines |
| Low-stock (M4) | Threshold evaluation, edge-trigger alerts, dashboard ranking query | LOW-001…005 | Present forecasts (MVP) |
| Discovery (M5a) | Eligibility computation, service-area matching | DIS-001…004 | Reveal precise location pre-selection |
| Procurement & Bidding (M5) | Request(+Item), Round, Bid(+Item+Version), cards computation, deadline jobs | BID-001…010 | Accept post-deadline bids (server time) |
| Orders & Deliveries (M6/M7) | Order(+Item+History), Delivery(+Item), Receipt(+Item), Discrepancy | ORD-001…008, DEL-001…010 | Stock on dispatch; auto-split suppliers |
| Payments (M8) | PayableAdjustment, PaymentTransaction+Acknowledgement fields/history, outstanding derivation | PAY-001…008 | Claim gateway verification; hand-edit balances |
| Trust (M8) | Review(+Version), ReviewReport, fulfilment facts aggregation | REV-001…006 | Overwrite facts with ratings |
| Staff/Location (M10) | ShelfLocation history, staff search, location-share grants | LOC-001…005, SHR-001/002 | Leak cross-shop data |
| Notify (X) | Notification rows (outbox pattern), inbox, push dispatch jobs | NOT-001…004 | Duplicate on retry (dedupe key) |
| Admin (X) | Queues (verification/catalogue/reports), config, suspension | ADM-001…005 | Edit ledgers directly (compensations only, audited) |
| Audit/XCU | AuditEvent writer, idempotency store, history-centre composition | XCU-001…005 | — |

Cross-module calls go through owning-module Lambda services (shared layers only for authz/idempotency/DB/outbox); AI/notification services are reached only via EventBridge/SQS/SFN (§29). No Lambda writes another module's tables directly.

## 7. Sequence & data-flow diagrams (AWS service-to-service, textual; render as Mermaid at kickoff)

**S1 Authentication/onboarding (FR-AWS-001, FR-ONB-005):** App → Cognito Business pool (mobile OTP via EUM SMS direct; **no Admin pool**) → JWT → API GW (single Business Cognito authorizer + WAF) → Lambda `Onboarding` (Aurora: User/Shop from membership; S3 presign for shop photo) → Lambda `Verification` evaluates automatically in the same submission tx: GSTIN → `gstin_registry` lookup (TEST_SEED dev / GSTN-GSP port production, FR-ONB-009); no GSTIN → photo+name+location completeness (production adds board-OCR/geocode/duplicate checks on the same inputs) → writes `business_verifications(status Verified|Requires Review, verification_method, flag_reasons[])` + history (actor `System`) → EventBridge `verification.evaluated` → applicant inbox (+SNS hint). Flagged shops correct + resubmit (re-evaluation appends history). Cognito success never sets `Verified` (BR-11); only the verification evaluation does. There is no admin queue step and no human decision in this flow.

**Production verification ports (FR-ONB-009; tasks T-024/T-025):** `GstinVerificationPort.lookup(gstin) → {status[Active|Cancelled|NotFound], legalName, tradeName, registrationDate, principalPlaceOfBusiness, source, fetchedAt}` — adapter is a licensed GSP over GSTN (direct GSTN API access is not available; provider KYC/procurement is lead-time work), caching into `gstin_registry` with TTL; the TEST_SEED registry is the fake adapter for dev/CI. `ShopPhotoChecksPort.check({photoRef, enteredName, enteredLocation}) → {boardName?, nameMatch, gpsDistanceM?, duplicateOfShopId?, imageUsable}` — adapters: presigned-S3 scan (FR-AWS-002), Textract/alt-OCR board-name read (FR-AWS-003/004), geocode distance (FR-AWS-007), perceptual-hash duplicate index. Failure semantics for both ports: unavailable/timeout/mismatch → flagged `Requires Review` with reason codes (`gstin_provider_unavailable`, `shop_board_name_mismatch`, `location_mismatch`, `duplicate_shop_suspected`, `photo_unusable`) — never auto-`Verified`, never a bypass; resubmission retries. Credentials in Secrets Manager; lookup/photo-check volume capped under NFR-COST-01 budgets.

**S2 Voice sale (UC-02, FR-AWS-004):** App push-to-talk → audio chunk → S3 `audio/` (presigned PUT) → S3 EventBridge → SQS `stt-jobs` → Lambda starts Transcribe job (`ta-IN`/`en-IN` per validated mode, OD-23) → completion event → Lambda parser+resolver (Aurora aliases, C-06; Bedrock assist only if flag on, FR-AWS-005) → `VoiceSaleDraft` → Retailer confirms → Lambda `SaleCommit` Aurora tx (movements+projection+low-stock edge) → EventBridge `inventory.sale_recorded`/`lowstock.entered` → SNS+inbox. Hybrid: app keeps local draft if offline; sync replays with idempotency key.

**S3 Handwritten register OCR (UC-01/03, FR-AWS-003):** App → presigned PUT S3 `registers/` → EventBridge `s3:ObjectCreated` → Lambda `StartOcrWorkflow` → **Step Functions `RegisterOcrWorkflow`**: `ClassifyLanguage` → Choice: supported-printed → Textract (`DetectDocumentText`/`AnalyzeDocument`); Tamil-handwritten → alt-OCR port *or* human-transcription task state → `NormaliseLines` (Lambda) → `ResolveAliases` (Lambda, optional Bedrock ranking) → `PersistReviewBatch` (Aurora, `NeedsReview`) with per-state Retry (exponential, jitter) + Timeout + Catch→`Failed`. Retailer per-line confirm → Lambda tx Opening/Purchase movements. SFN execution id = batch id (dedupe).

**S4 Low-stock event (FR-AWS-006):** Sale/receipt Lambda tx commits → outbox row + EventBridge `inventory.movement_recorded` → Lambda `LowStockEvaluator` (edge check vs `shop_variants.threshold`, episode key) → Aurora `notifications` row → SNS topic `low-stock-{shop}` → push/inbox. EventBridge Scheduler sweep (15 min) re-evaluates all Low/Out variants (self-heal, dedupe by episode).

**S5 Bidding (FR-AWS-008):** Retailer → API GW → Lambda `Procurement` creates Request+Round (Aurora tx) → EventBridge Scheduler one-shot at `bid_deadline` + `request.published` → SQS `notify` → SNS to eligible suppliers (eligibility in Aurora §15; Location Service only for geocode upstream). Supplier bids → Lambda (server-time check) → versions in Aurora. Deadline: Scheduler→Lambda `CloseRound` *and* lazy check on read/write → cards Lambda → retailer select tx → Order frozen → SFN `OrderOrchestration` starts (§16/§29) → `order.pending_acceptance` → SNS supplier.

**S6 Order/delivery orchestration + partial receipt (FR-AWS-009/010):** SFN state per order (§29) awaits supplier accept/reject (Lambda callbacks via API GW), dispatch (Supplier Lambda creates Delivery, SFN `DispatchRecorded`, stock Δ0), then per-load: retailer `ReceiptConfirmed` → Lambda `commitReceipt` Aurora tx (C-08) → EventBridge `delivery.receipt_confirmed` → SFN advances (PartiallyReceived if outstanding>0, accepts next load) → discrepancy branch optional → `Reconciled` when outstanding=0 via receipts/adjustments → `Closed`. Exceptions are SFN Catch/choice branches + Aurora statuses (source of truth).

**S7 Payment reconciliation (FR-AWS-011):** Retailer records cash/UPI → Lambda tx (`Recorded` + payable/outstanding derive + outbox) → EventBridge `payment.recorded` → SNS supplier → supplier acknowledges/disputes → Lambda tx → `payment.acknowledged|disputed` → SNS retailer; outstanding (acknowledged basis) recomputed in-tx. AWS stores records only — no cash verification claim.

**S8 Review (FR-REV):** Receipt exists → Lambda eligibility check → review version in Aurora → EventBridge `review.published` → SNS (optional analytics target) → moderation queue (§20).

**Data flows:** (a) Capture(S3)→Extract(Textract/Transcribe/alt)→Resolve(Lambda)→Review(Aurora)→Ledger(Aurora tx); (b) Request→Bid→Freeze→Order→Delivery→Receipt (S5/S6); (c) Payable→Payment→Ack→Outstanding (S7, independent axis C-10); (d) Domain events→outbox→EventBridge→SQS/SFN/SNS→Inbox (Aurora); (e) All writes→Aurora `audit_events` + CloudWatch logs (separate planes, §23). No flow writes Inventory projection except the ledger writer Lambda.

## 8. Database design (Amazon Aurora Serverless v2 PostgreSQL — Decision D-DB-01, §28)

Relational store chosen because ledgers, state machines, FK integrity, joins (cards, statements, fulfilment facts) and multi-row ACID commits are the core risks; money as integer paise; quantities as integers in variant's base unit (pack-size conversions only via variant identity, never arithmetic across SKUs). All tables below live in Aurora (single system of record — no DynamoDB duplication in MVP, §28). All tables: `id uuid PK`, `created_at`, `updated_at`, `version int` (optimistic lock on mutable docs). Ledger/history tables are append-only (no updated_at mutation; corrections = new rows; DB grants revoke UPDATE/DELETE). Lambda connects via Aurora Data API (**decided in T-AWS-04** for dev: HTTPS, no VPC-endpoint/NAT fixed cost; revisit RDS Proxy at the T-AWS-06 load spike — transactions above unchanged either way). Master credentials in Secrets Manager (generated secret); migrations via CI step for dev (Lambda one-shot deferred). Backup: automated snapshots + PITR (7-day retention implemented in CDK; OD-18/26 to confirm for prod), restore-drill tested (T-170).

### 8.1 Identity & shops
- `users(id, mobile_e164 UQ, preferred_language, status[Active|Suspended], last_login_at)`
- `retailer_profiles(id, user_id FK UQ, display_name)`, `supplier_profiles(id, user_id FK UQ, business_name, service_lat, service_lng, service_radius_m, availability_updated_at)` — one user may hold either/both profile kinds per OD-01 decision; account-type selection records primary type.
- `shops(id, owner_user_id FK, retailer_profile_id FK?, supplier_profile_id FK?, name, category[Grocery|Pharmacy|Others], address_text, lat, lng, location_source[Device|Manual], status)` — a supplier's "shop" is its business premises; retailer shop carries delivery location.
- `business_verifications(id, shop_id FK, gstin?, evidence_photo_refs[], shop_photo_ref, status[Pending|Verified|Rejected|Requires Review], verification_method[GSTIN_DB|PHOTO_NAME_LOCATION|REGULATORY_GATE], flag_reasons jsonb[], reviewed_by*, review_reason*, submitted_at, reviewed_at*)` (*legacy nullable columns retained for schema compatibility; automatic evaluation leaves them null and records actor=`System` in history) — history via `verification_history` rows (from/to/actor/reason/time); current row mirrors tail. Automatic evaluation writes only `Verified` or `Requires Review` (flagged). Pharmacy shops get `regulatory_gate=true` until OD-06 (BR-15).
- `gstin_registry(gstin PK (format CHECK), legal_name, trade_name, status[Active|Cancelled], source[TEST_SEED|GSTN|GSP], fetched_at, created_at, updated_at, version)` (migration 0002) — GSTIN lookup cache: TEST_SEED rows in dev/test; production rows populated by the `GstinVerificationPort` (FR-ONB-009). PAN is never stored in plain text.
- `shop_memberships(id, shop_id FK, user_id FK, role[Owner|Staff], permissions jsonb{stock_view, stock_edit, location_edit, payment_record}, status, UQ(shop_id,user_id) where active)`
- `supplier_availability(id, supplier_profile_id FK, variant_id FK, typical_qty?, updated_at)` (FR-DIS-004; discovery hint only).

### 8.2 Catalogue
- `products(id, canonical_code UQ, category, base_unit, status)` — language-independent identity.
- `product_variants(id, product_id FK, brand, variant_type, pack_size_value, pack_size_unit, uom, sku_code UQ, status)` — SKU identity (FR-CAT-003). Unique natural key: (product_id, brand_norm, variant_type_norm, pack_size_value, pack_size_unit, uom).
- `product_aliases(id, variant_id FK?, product_id FK, alias_text, alias_norm, language, script, source, status, UQ(alias_norm, variant_id))` — alias may target product-level (variant resolved by other hints) or variant-level; conflict (same norm → incompatible variant) → status `Requires Review`.
- `product_images(id, variant_id/product_id FK, storage_ref, licence_note, moderation_status, uploaded_by)`
- `shop_variants(id, shop_id FK, variant_id FK, selling_price_paise?, low_stock_threshold_qty, threshold_is_default bool, UQ(shop_id,variant_id))` — retailer's price/threshold binding (FR-CAT-005, FR-LOW-001).
- `shelf_locations(id, shop_id FK, variant_id FK, location_text, rack?, shelf?, recorded_by, recorded_at)` + history kept (append; current = latest per shop+variant; `UQ` enforced in service).

### 8.3 Inventory ledger
- `inventory_projection(shop_id, variant_id, qty_on_hand, updated_at, PK(shop_id,variant_id))` — rebuildable cache of ledger sums (C-09).
- `inventory_movements(id, shop_id FK, variant_id FK, qty_delta int, movement_type[Opening|Sale|Purchase|VerifiedReceipt|Adjustment|Reversal], source_type[ManualInit|VoiceSale|ManualPurchase|OcrPurchase|DeliveryReceipt|Reconciliation|Correction], source_id, reverses_movement_id?, reason?, actor_user_id, idempotency_key, resulting_balance_after?, created_at, UQ(shop_id,idempotency_key))` — immutable; index (shop_id, variant_id, created_at DESC) serves latest-five (FR-INV-008).
- `reconciliation_sessions(id, shop_id, started_by, started_at, completed_at)` + lines feed `Adjustment` movements (FR-INV-009); `inventory_adjustments` is *movement_type=Adjustment* (no separate table needed — satisfies entity list via typed movements + session).
- `voice_sale_drafts(id, shop_id, actor_user_id, raw_transcript, stt_confidence, status[Draft|Confirmed|Discarded|Expired], expires_at, created_at)` + `voice_sale_draft_items(id, draft_id FK, spoken_text, parsed_qty, parsed_unit_hint, resolved_variant_id?, confidence, resolution_status[Resolved|Ambiguous|Unresolved], retailer_confirmed_qty?, confirmed_movement_id?)`.
- `ocr_review_batches(id, shop_id, actor_user_id, purpose[OpeningInit|Purchase], source_photo_ref, status[Processing|NeedsReview|Confirmed|Discarded], created_at)` + `ocr_review_lines(id, batch_id FK, raw_text, extracted_qty, crop_ref, resolved_variant_id?, confidence, line_status, confirmed_qty?)`.

### 8.4 Procurement, bidding, orders
- `procurement_requests(id, retailer_shop_id FK, delivery_lat/lng? (precise; area derived for pre-selection views), delivery_address_text, preferred_delivery_text, urgency[Normal|Emergency], notes, status, created_by)` + `procurement_request_items(id, request_id FK, variant_id FK, requested_qty, brand_required_text?)`.
- `bidding_rounds(id, request_id FK, round_no, opens_at, bid_deadline_at, acceptance_deadline_at, status[Open|Closed|Superseded], closed_by?, closed_at, UQ(request_id,round_no))`.
- `supplier_bids(id, round_id FK, supplier_profile_id FK, status, version_no, delivery_estimate_text/minutes, terms_notes, submitted_at, UQ(round_id,supplier_profile_id,version_no))` + `supplier_bid_items(id, bid_id FK, variant_id FK, qty_available, unit_price_paise, line_total_paise computed)` + `bid_versions` retained via version_no rows (edit = new version, prior immutable). One *current* version per supplier per round (service-enforced pointer `current_version_no`).
- `orders(id, request_id FK?, round_id FK?, bid_id FK (frozen version), retailer_shop_id FK, supplier_profile_id FK, status, bid_deadline/acceptance snapshots, total_payable_basis_paise, current_payable_paise (derived cache), created_at)` + `order_items(id, order_id FK, variant_id FK, committed_qty, unit_price_paise (frozen), dispatched_cum, received_verified_cum, cancelled_adjusted_cum)` — cum fields are caches; sources are deliveries/receipts/adjustments (C-09). `order_status_history(id, order_id, from_status, to_status, actor, reason, at)`.
- `order_location_grants(id, order_id FK UQ-active, grantee_user_id, scope[Supplier|DeliveryPersonnel], granted_at, revoked_at?)` (FR-SHR-001).

### 8.5 Deliveries, receipts, discrepancies
- `deliveries(id, order_id FK, supplier_dispatch_ref?, status, dispatched_at, expected_at?, delay_note?, dispatched_by)` + `delivery_items(id, delivery_id FK, variant_id FK, dispatched_qty)`.
- `delivery_receipts(id, delivery_id FK, order_id FK, received_by (retailer), received_at, receipt_kind[Full|Partial], extra_qty_flag bool, notes, idempotency_key UQ)` + `delivery_receipt_items(id, receipt_id FK, variant_id FK, dispatched_qty_snapshot, verified_received_qty, movement_id FK)`.
- `delivery_discrepancies(id, order_id FK, delivery_id FK?, receipt_id FK?, reported_by, dtype[Missing|Damaged|Incorrect], status, comment, photo_refs[], created_at)` + `discrepancy_items(...)` + `discrepancy_events(id, discrepancy_id, event[Reported|Responded|Resolved|Escalated|Closed], actor, remedy_type?, remedy_qty?, remedy_amount_paise?, note, at)`.
- `order_quantity_adjustments(id, order_item_id FK, adj_qty, reason, actor, at)` — remainder cancellations (FR-DEL-008); feeds cancelled_adjusted_cum + payable adjustments.

### 8.6 Payments & reviews
- `payable_adjustments(id, order_id FK, delta_paise, reason, actor, source_ref (discrepancy/quantity-adjustment id), at)` — current_payable = basis + Σ adjustments (FR-PAY-001).
- `payment_transactions(id, order_id FK, amount_paise >0, mode[Cash|UPI|Other], paid_at (party-declared), recorded_by FK, recorder_role, reference_text?, status[Recorded|Acknowledged|Disputed|Reversed-by-Agreement], acknowledged_by?, acknowledged_at?, dispute_reason?, idempotency_key, created_at)` — acknowledgement = status transition + actor fields + history row in `payment_events` (FR-PAY-003). Outstanding derived per C-03; counterparty credit = negative outstanding rollup (FR-PAY-007).
- `reviews(id, order_id FK, author_user_id FK, author_role[Retailer|Supplier], target_profile_ref, ratings jsonb per FR-REV-001/002, comment, moderation_status, current_version, UQ(order_id,author_user_id))` + `review_versions(...)` + `review_reports(id, review_id FK, reporter, reason, status)`.
- Fulfilment facts are *queries* over orders/receipts/discrepancies/payments (FR-REV-004) materialised into `supplier_reputation_snapshots` cache (rebuilt nightly/on-read with staleness label) — facts tables remain orders etc. (FR-PAY-006).

### 8.7 Platform
- `notifications(id, recipient_user_id, event_key UQ per recipient (dedupe), type, title/body_i18n keys, payload_refs, event_at, read_at?, created_at)` (FR-NOT-004).
- `audit_events(id, actor_user_id?, actor_role, entity_type, entity_id, action, before_json?, after_json?, reason?, request_id, at)` (FR-XCU-002).
- `idempotency_keys(scope, actor_id, key, response_ref, created_at, PK(scope,actor_id,key))`.
- `admin_config(key, value_json)` — categories, cancel-reason lists, window defaults/min/max, templates (FR-ADM-005).
- Indexes: movements (shop,variant,at), bids (round,supplier), orders (retailer,status), (supplier,status), payments (order,status), notifications (recipient,event_at), aliases (alias_norm), variants natural key, memberships (user). Geospatial: `service_lat/lng + radius` with bounding-box prefilter (+ PostGIS `geography` in later iteration if radius queries outgrow it — Recommendation).

**Relationships (cardinalities).** Product 1—N Variant 1—N Alias(variant-targeted)/Product 1—N Alias(product-level); Shop 1—N ShopVariant N—1 Variant; Shop 1—N InventoryMovement; Request 1—N Item, 1—N Round 1—N Bid 1—N BidItem; Bid(selected) 1—1 Order 1—N OrderItem/Delivery/Payment/Discrepancy; Delivery 1—0..1 Receipt (a dispatch confirmed once; corrections via discrepancy/new receipt for replacement loads), Receipt 1—N ReceiptItem→Movement; Order 1—N Payment, 1—N PayableAdjustment; Order 1—N Review (≤1 per author per order). Multi-supplier fulfilment = multiple Orders per Request (BR-10b), each with own deliveries/payments/reviews.

## 9. API design (REST/JSON — Recommendation R-API-01)

**AWS binding (D-API-01):** Amazon API Gateway REST/HTTP API in `ap-south-1`, single Cognito JWT authorizer (Business pool only — no Admin authorizer), WAF attached, stage throttling + per-client usage plans, request/response models for validation. `/auth/otp/*` endpoints are replaced by direct Cognito SDK calls from the app (FR-AWS-001); API GW still fronts all business endpoints. Lambda proxy integration → per-module functions (§4). Base `/api/v1`, TLS, Bearer Cognito access token (≤60 min per Cognito config; refresh rotation device-bound); every mutation requires `Idempotency-Key` header; list endpoints cursor-paginated; errors `{error:{code,message_i18n_key,currentState?,candidates?}}`. Server time authoritative (BR-17): deadlines returned as ISO timestamps + `serverNow` hint on bidding/order views. Long ops (OCR/STT) return `202 + job/batch id` immediately; clients poll/SNS-inbox for completion.

| Area | Endpoints (selected, normative resource set) | FRs |
|---|---|---|
| Auth/onboarding | `POST /auth/otp/request`, `POST /auth/otp/verify` (Cognito-direct in app), `POST /onboarding/shops`, `POST /shops/verification` (automatic evaluation; shop-scoped when `shopId` supplied), `GET /me`, `PATCH /me/profile`, `POST /shops/{id}/memberships` | ONB-001…009 |
| Catalogue | `GET /products/search?q&lang`, `GET /variants/{id}`, `POST /catalogue/proposals` (aliases/images/moderation via ops-console demo only in current model — production ops auth OD-28) | CAT-* |
| Inventory | `GET /shops/{id}/inventory?flag=`, `GET /shops/{id}/inventory/{variantId}/movements?limit=5+cursor`, `POST /inventory/manual-init`, `POST /inventory/manual-purchase`, `POST /inventory/{movementId}/reverse`, `POST /reconciliations` | INV-* |
| Voice/OCR | `POST /voice/drafts` (audio upload or streamed segments → job), `GET /voice/drafts/{id}`, `POST /voice/drafts/{id}/confirm`, `POST /ocr/batches`, `GET /ocr/batches/{id}`, `POST /ocr/batches/{id}/lines/{lineId}/confirm`, `POST /ocr/batches/{id}/confirm` | VOI-*, INV-002/006 |
| Staff | `GET /shops/{id}/staff-search?q` (permission-filtered fields), `PUT /shops/{id}/variants/{vid}/location` | LOC-* |
| Requests/bids | `POST /procurement-requests`, `POST /procurement-requests/{id}/publish`, `GET /supplier/requests?eligible=1`, `POST /requests/{id}/bids`, `GET /requests/{id}/bid-cards`, `POST /requests/{id}/rounds/{n}/select`, `POST /requests/{id}/rebid|cancel` | BID-*, DIS-* |
| Orders/deliveries | `GET /orders`, `GET /orders/{id}`, `POST /orders/{id}/accept|reject|supplier-cancel|retailer-cancel`, `POST /orders/{id}/deliveries`, `POST /deliveries/{id}/receipts` (Full|Partial), `POST /orders/{id}/discrepancies`, `POST /discrepancies/{id}/respond|resolve|escalate`, `POST /orders/{id}/quantity-adjustments` | ORD-*, DEL-* |
| Payments | `GET /orders/{id}/payable`, `POST /orders/{id}/payments`, `POST /payments/{id}/acknowledge|dispute`, `GET /counterparties/{id}/statement` | PAY-* |
| Reviews/notify | `POST /orders/{id}/reviews`, `GET /suppliers/{id}/reviews|fulfilment`, `POST /reviews/{id}/report`, `GET /notifications`, `POST /notifications/{id}/read` (no live `/admin/*` API in current model — ops console is local demo only, OD-28) | REV-*, ADM-* (demo), NOT-* |

Photo upload flow: `POST /uploads/intents` → signed PUT to object storage → `POST .../complete` referencing storage_ref (virus/type-checked; moderation gate for catalogue images).

## 10. Authentication and authorization

**AuthN (D-AUTH-01, FR-AWS-001):** a single Amazon Cognito **Business** User Pool (Retailer/Supplier/Staff) — **there is no Admin pool/authorizer and no Admin principal**: phone-number sign-in with OTP via Cognito (SMS via EUM SMS direct with a dedicated scoped caller role; expiry/attempt/cooldown in pool + `admin_config`), access token ≤60 min + refresh rotation (device-bound). Cognito `sub` ↔ Aurora `users.cognito_sub` UQ; custom attributes (`account_type`) are advisory only. OTP success creates/authenticates `User` only (BR-11) — shop verification is the separate automatic Lambda evaluation (§7 S1/FR-ONB-005), never a Cognito claim. **AuthZ:** API GW authorizer validates the Business JWT; Lambda `authorize()` then resolves the principal (`Owner|Staff(permissions)|Supplier|DeliveryPersonnel(order-grant)` — no Admin) from Aurora `users` + `shop_memberships`, then enforces in order: (1) authenticated principal exists, (2) retailer/supplier ownership + shop/order scope (cross-scope ID probing → 403 + audit, FR-ORD-008 AC), (3) account not `Suspended`, (4) shop verification `Verified` for transact endpoints (BR-12; preparation endpoints allowed while flagged), (5) BR-15 pharmacy gate, (6) staff permission flags. Deny by default at every step. Cognito groups (`retailers|suppliers|staff`) are coarse hints and never substitute for membership checks. The ops console has no credentials and no API principal; its demo actions never bypass these server-side gates. Authorization matrix (normative):

| Capability | Owner | Staff (by perm) | Supplier | Deliv. Pers. | System (automatic) |
|---|---|---|---|---|---|
| Own shop inventory view/edit | ✓ | stock_view/stock_edit flags | — | — | — |
| Voice sale / manual purchase | ✓ | stock_edit | — | — | — |
| Shelf location edit/search | ✓ | location_edit / search | — | — | — |
| Create request/select bid | ✓ (Verified only) | — | — | — | — |
| Bid / accept order / dispatch | — | — | ✓ Verified, eligible | dispatch-update only if granted | — |
| Receipt confirm / discrepancy | ✓ | — (default) | respond | — | — |
| Payment record | ✓ | payment_record flag | ✓ (own orders) | — | — |
| Payment acknowledge/dispute | ✓ (as payer) | — | ✓ (as receiver) | — | — |
| Reviews | ✓ own orders | — | ✓ own orders | — | — |
| Shop verification | submit/resubmit inputs | — | submit/resubmit inputs | — | evaluate + write result (FR-ONB-005) |

## 11. Inventory ledger design

Single writer service `InventoryLedger.appendMovement(tx, …)` used by voice-confirm, manual/OCR purchase, receipt-commit, reversal, reconciliation. Each call: validate variant+shop scope → insert movement (idempotency UQ) → upsert projection `qty += delta` → compute flag (Low if qty ≤ threshold, Out at ≤0 — negative allowed only via Sale with `negative_stock_flag` per OD-09 default warn+allow; Purchase/Receipt/Opening deltas must be >0; Adjustment/Reversal any sign with reason) → append audit → emit low-stock edge event (only on crossing into Low/Out, §15) → all in caller's transaction where multi-entity (receipts) else own tx. **Negative-stock policy (default OD-09):** voice/manual *sales* that would go negative are allowed with explicit retailer override + reason, recorded flagged for reconciliation; receipts/purchases never negative. Configurable per platform flag. Latest-five query: `ORDER BY created_at DESC, id DESC LIMIT 5` per (shop,variant) from movements index. Rebuild job: `SELECT variant, SUM(delta) GROUP BY` vs projection (C-09).

**Corrections:** `POST /inventory/{id}/reverse {reason}` inserts `Reversal` movement delta=−original.delta, `reverses_movement_id=original`, type Reversal; edit-quantity = reverse + new corrected confirmed movement linked by reason/source refs. `resulting_balance_after` stored per movement for statement rendering, recomputed on replay.

## 12. Product catalogue & alias resolution

Normalisation: Unicode NFC, case-fold, trim/collapse whitespace, strip punctuation variants for `alias_norm` (original preserved). Transliteration variants are *aliases*, not auto-generated merges — curated/suggested, admin-confirmed. Resolver input: (raw text, lang?, brand hint?, pack/unit hints?, category?, shop context). Steps: (1) exact alias_norm hits → candidate variants; (2) filter by every supplied identity hint (C-06) — alias hit disagreeing on brand/pack is demoted to *ambiguous candidate*, never selected; (3) score remaining (exactness, hint coverage, shop already-stocks boost, popularity within shop); (4) outcome: single candidate ≥ shop-configured auto-suggest threshold → `Resolved` (still shown for confirm in voice/OCR drafts); multiple/close → `Ambiguous` with ordered candidates; none → `Unresolved` + proposal path (FR-CAT-007). Thresholds are *review-assist* only: BR-04 means drafts always pass a confirm screen; MVP bulk-confirm allowed only for `Resolved` OCR/voice lines (config flag, default off for OCR handwriting per OD-04). Shop-local provisional variants never enter resolver's global candidates for other shops.

## 13. Voice processing pipeline

App: explicit push-to-talk (FR-VOI-001) → record → presigned PUT to S3 `audio/` → S3 EventBridge → SQS `stt-jobs` → Lambda starts **Amazon Transcribe** job (batch from S3; streaming only if OD-23 validation in `ap-south-1` proves `ta-IN`/`en-IN` mode fit — feature availability differs by language/mode/Region, never assumed) → completion event → Lambda **quantity parser** (number words EN/TA code-mixed; units/pack hints) → Resolver (§12, Bedrock assist flag-gated FR-AWS-005) → Draft items → confirm screen → §11 SaleCommit (Lambda+Aurora tx). Audio in S3 discarded after draft terminal state via lifecycle rule (OD-21 default); transcript retained in Aurora draft. Errors: Transcribe failure/low-confidence → `NeedsReview` + type-to-fix; no diarization (FR-VOI-007). Hybrid: offline app drafts sync later (FR-XCU-003). Cost guardrail: per-shop daily STT-minute budget (Aurora config) → graceful manual fallback (NFR-COST-01/AWS-02).

## 14. Register/receipt OCR pipeline

Photo → presigned PUT S3 `registers/`/`receipts/` → EventBridge → Lambda starts **Step Functions `RegisterOcrWorkflow`** (§7 S3, §29): language/script classify → **Amazon Textract** (`AnalyzeDocument` tables/lines) *only for verified-supported documents (English printed; Tamil handwriting explicitly out of Textract's documented support, OD-24)* → Tamil-handwritten route: alternative-OCR adapter (external port via Lambda, same line/confidence/crop contract) *or* human-transcription task (retailer/staff/cloud-assisted entry in-app) → Lambda normalise (name/qty/rate) → Resolver per line (§12; Bedrock semantic ranking optional FR-AWS-005) → ReviewBatch `NeedsReview` in Aurora → retailer edits/confirms per line (bulk-confirm only `Resolved` high-confidence if flag on) → confirm tx writes Opening/Purchase movements → batch `Confirmed`. Same workflow for init (`Opening`) and purchases (`Purchase`). SFN retries/timeouts/Catch per state; S3 original is the durable source (FR-AWS-003).

## 15. Supplier bidding mechanism (+ discovery & low-stock triggers)

**Eligibility (FR-DIS-001):** supplier Verified+Active, category compatible, bounding-box+radius distance(service point ↔ delivery point) ≤ service_radius_m (OD-11 default; haversine check in service), request item variants ⊆/compatible with availability or category (availability-empty suppliers still discoverable by category — bids carry binding qty). **Windows (OD-12 defaults, admin_config):** bid window default 4 h (min 15 min, max 48 h), acceptance deadline default 2 h after selection (min 15 min, max 24 h); retailer-adjustable within bounds; emergency requests surface "ASAP" but deadlines still enforced (shorter default 1 h bid window suggested). **Round mechanics:** publish → Round Open (server `opens_at=now`) → bids versioned until `bid_deadline_at` (BR-17) → deadline job (and lazy check on every bid/select call) closes round → cards computed (§9/SRS FR-BID-006 formulas; SP from `shop_variants`, missing → null margin) → select creates Order (§16) *or* rebid (new Round, old `Superseded`) *or* cancel. No-bid round close state renders SRS-mandated "No bids — Cancel / Re-run". **Selection concurrency:** `SELECT … FOR UPDATE` on round row; unique partial index one `Selected` bid per round; loser selections get `InvalidTransition`. **Low-stock trigger:** edge events from §11 (Lambda evaluator → EventBridge `lowstock.entered`, episode-deduped) + EventBridge Scheduler 15-min sweep recompute flags (catches threshold edits) → dashboard ranking (Out first, then lowest cover qty) and FR-LOW-003 notifications via SNS+inbox (FR-AWS-006). **AWS deadline mechanics (FR-AWS-008):** one-shot EventBridge Scheduler schedules at `bid_deadline_at`/`acceptance_deadline_at` → Lambda closers; lazy Aurora time checks on every bid/select remain authoritative. **Geospatial (FR-AWS-007):** Location Service geocodes shop/service addresses at onboarding/updates (cached to Aurora lat/lng); eligibility haversine runs in Lambda/Aurora — Location Service is never on the bid-evaluation hot path.

## 16. Order state machine (+ request/round/bid machines)

Invalid transition anywhere → `409 InvalidTransition{currentState}` (BR-18), no partial writes. All transitions via services appending history (§8.4).

| Machine | States & allowed transitions (actor) |
|---|---|
| Verification | Pending→Verified/Rejected/Requires Review (Admin); Requires Review→Pending (resubmit)/Verified/Rejected; Rejected→Pending (resubmit) |
| Request | Draft→Open for Bids (Retailer, Verified); Open→Closed(Bidding Ended) (system/deadline or Retailer early-close); Closed→Awarded (selection tx), →Open (new round via Re-run/Rebid), →Cancelled (Retailer); Awarded→Completed (all linked orders terminal + remainder resolved) |
| Round | Open→Closed (deadline/system or Retailer); Closed→Superseded (new round created) |
| Bid | Submitted→Withdrawn (Supplier, pre-deadline); Submitted→Selected (Retailer select tx); Submitted→Expired (acceptance deadline passes unselected); Selected→Rejected (post-selection) if order rejected/expired/cancelled pre-acceptance per §FR-ORD-002 outcome |
| Order | Pending Supplier Acceptance→Accepted (Supplier)/Rejected by Supplier (Supplier+reason)/Expired (No Response) (system)/Cancelled-by-Retailer (Retailer); Accepted→Partially Received (first verified receipt < committed-outstanding>0)→Fully Received (received=committed) / Completed-by-Adjustment (outstanding zeroed via adjustments, received<committed); Accepted→Cancelled-by-Supplier (Supplier+dropdown reason)/Cancelled-by-Retailer (rules FR-ORD-004); Partially→Fully/Completed-by-Adjustment/Cancelled(remainder-only semantics: order → Completed by Adjustment with cancelled remainder recorded); Fully Received→Completed (terminal when payable axis closed *or* explicitly left outstanding-tracked — **payment does not gate fulfilment completion**; Completed means quantity axis terminal, money axis continues independently C-10) |
| Delivery | Prepared→Dispatched (Supplier)→Out for Delivery (Supplier/DeliveryPers.)→Delivered to Shop-supplier-claimed (Supplier/Pers.)→Receipt Confirmed-Full/Partial (Retailer); any pre-receipt→Issue Reported (either party); Issue Reported→ (prior state or Receipt Confirmed after resolution) |
| Discrepancy | Open→Responded (Supplier)→Resolved (Retailer confirms remedy / Admin) or →Escalated (either party/Admin)→Resolved (Admin mediation)/Closed (withdrawn/no-remedy recorded). Remedy stock only via new Delivery+Receipt. |
| Payment | Recorded→Acknowledged (counterparty)/Disputed (counterparty+reason); Disputed→Acknowledged (recorder+counterparty agreement re-confirm — new acknowledgement event)/Reversed-by-Agreement (compensating record, both parties/Admin). Acknowledged terminal except Reversed-by-Agreement via new record referencing it. |
| Review moderation | Published→Flagged (report)→Hidden/Removed (Admin) or →Published (dismiss); Hidden→Published (Admin restore) |

Supplier-cancel reasons default list (OD-13, admin-configurable): `Out of stock`, `Vehicle/delivery issue`, `Price changed`, `Duplicate order`, `Shop closed/unreachable`, `Other` (+note required for Other).

## 17. Partial delivery & receipt ledger

`commitReceipt(deliveryId, items[{variant, verifiedQty, extraFlag}], idempotencyKey)` single tx: lock delivery+order items → validate state (Dispatched/Out/Delivered-claimed/Issue) → per item verifiedQty ≤ dispatchedQty unless extraFlag (then note required) → insert receipt+items → `VerifiedReceipt` movements (§11) → order_items.received_verified_cum += verified → derive order status (§16) → history+audit+notify. Replacement loads for discrepancy remedies are new Deliveries (FR-DEL-007). Outstanding qty = committed − received_cum − cancelled_adjusted (derived view + cache).

## 18. Payment & outstanding-balance ledger

`current_payable(order) = basis + Σ payable_adjustments.delta` (remainder cancellations add negative adjustments = −adjQty×unitPrice unless discrepancy remedy specifies otherwise; replacement-credit likewise). `acknowledged_total = Σ payments where status=Acknowledged (minus Reversed-by-Agreement compensations)`. `outstanding_ack_basis = current_payable − acknowledged_total` (negative → `credit` display). `recorded_unacknowledged = Σ Recorded+Disputed`. All three exposed in payable view/statement (FR-PAY-004/005); caches recomputed in payment/adjustment txs + nightly checker (C-09). Disputed amounts excluded from acknowledged until re-acknowledged (BR-16).

## 19. Review & reputation model

Eligibility gates per FR-REV-001/002 (transaction existence). Aggregates: `avg_rating = mean(overall) over Published reviews`, count; per-dimension avgs. Fulfilment facts (FR-REV-004b) computed by SQL over orders (accepted-by-supplier/cancelled-by-supplier counts+reasons, orders fully-received rate, median(dispatched→receipt-confirmed gaps), discrepancy counts split Open/Resolved/Disputed-at-close). Snapshot cache keyed (profile, computed_at) with TTL/on-write invalidation after receipt/cancel/review events; bid cards show snapshot + "as of" — facts always drill-down-able to order IDs.

## 20. Notification architecture

Transactional outbox **in Aurora** (source of truth): domain Lambda tx inserts `notifications` rows (dedupe `event_key = hash(type,entity,recipient,eventVersion)`) + outbox event in same commit → EventBridge `notify.*` → **SQS `notify-queue` (+DLQ)** → Lambda dispatcher publishes to **SNS** topics (`retailer-{shopId}`, `supplier-{supplierId}`; platform push via SNS→FCM/APNs-class endpoints or SNS→Lambda→push provider, provider choice T-AWS-12) → mark `push_sent_at`. Inbox read path is Aurora-only and works if SNS/push is down (FR-NOT-002, FR-AWS-006/011). Deadline/low-stock sweeps are idempotent producers (episode keys). Verification results notify the applicant shop owner (FR-NOT-003); flagged submissions are additionally visible as domain-table views in the unauthenticated ops-console demo. SNS carries *hints*; Aurora inbox carries *truth* — clients reconcile on sync (FR-XCU-003).

## 21. Location-sharing architecture

Precise shop lat/lng stored on `shops`; request views pre-selection receive area point (rounded/bounding-centre, ~1–2 km grid jitter — Recommendation, OD-18 privacy review) not precise point. On order Accepted, `order_location_grants` row mints supplier (and pers. if granted) read access via `GET /orders/{id}/delivery-location` scoped check; revoked when order Completed/Cancelled terminal + retention sweep (OD-18). Device location only with OS permission at onboarding/delivery-setup moments (FR-SHR-002); manual address always accepted (geocode best-effort).

## 22. Error handling & recovery

Structured errors (§9); retryable (5xx/network/429) vs terminal (4xx domain) distinction for client sync queue. **AWS mechanics:** API GW/Lambda errors structured; SQS visibility-timeout + max-receives → DLQ per queue (§29) with CloudWatch alarm + operator replay tooling (demo console / runbook); SFN Retry (exponential) + Catch per state; EventBridge retries to SQS/Lambda targets. Recovery guarantees: idempotent retries (C-05), Aurora outbox (§20), SFN/SQS DLQ visibility, ledger replay/rebuild (§11), optimistic-lock conflicts surfaced with server value (FR-XCU-004). Deadline closers run scheduled (EventBridge Scheduler) *and* lazily-on-read/write (clock-skew safe, BR-17). Aurora unavailability → 503+`Retry-After`, zero partial writes (FR-AWS-010).

## 23. Audit & observability (three separated planes)

1. **Business audit (Aurora, authoritative):** `audit_events` + histories written in same tx as business write (actor, entity, before/after, reason, X-Ray trace id as correlation aid only). CloudWatch is **never** consulted for business truth.
2. **Security logs (CloudWatch Logs + alarms):** Cognito auth events, API GW access logs, WAF sampled/blocked requests, IAM denied actions — retained per OD-18, alerting on anomalies.
3. **Infrastructure/operational telemetry:** Lambda/API GW/Aurora/SQS/SFN/Textract/Transcribe metrics via CloudWatch (latency by endpoint, outbox lag, DLQ depth, ledger-drift checker, bid-close lag, STT/OCR error rates, per-service cost usage); **X-Ray** traces API GW→Lambda→Aurora/SQS/SFN hops (sampling head-based; sampled-out traces never affect correctness). Dashboards per environment (T-AWS-15); alarms: drift≠0, DLQ>0, outbox lag, 5xx rate, budget (NFR-AWS-02).

## 24. Security & privacy architecture (AWS binding)

§10 matrix enforced in Lambda `authorize()` + Aurora shop/order scoping (no naked ID fetches) behind the single Business Cognito authorizer (D-AUTH-01). **IAM:** one least-privilege role per Lambda function (only its Aurora schema via proxy/Data API grant, its S3 prefixes, its queues/topics/SFN, its AI service actions; no `*` resources; deny-test in T-AWS-13). **S3:** private buckets, Block Public Access, SSE-KMS (customer-managed key), presigned PUT/GET ≤15 min scoped to shop prefix, access logging; catalogue images moderated before any public ref. **KMS:** keys for Aurora encryption, S3 SSE, Secrets Manager; rotation on. **Secrets Manager:** Textract-alt-OCR/push/OTP-sender credentials only (Lambda env = secret ARN refs; rotation runbook). **WAF:** managed rule groups (common exploit/SQLi/rate-limit) on API GW stage. Money/qty validation server-side (paise ints, bounds). Privacy: audio discard (OD-21), location grants (§21; Location Service receives addresses only at geocode-time writes, never per-bid queries with precise retailer coords), retention jobs per OD-18. Bedrock (if enabled): invocation logging retained, prompts minimise PII (extracted text only, FR-AWS-005).

## 25. Deployment architecture (AWS, CDK-managed)

```text
CI (GitHub/CodeBuild-class) ──► CDK deploy per env ──► AWS account (ap-south-1)
 Envs: dev │ staging │ prod (separate stacks/pools/buckets; Aurora min-ACU 0 dev, >0 business-hours staging/prod)
 Stacks: Network/Secrets/KMS │ Data (Aurora+S3) │ Identity (Cognito Business pool) │ Compute (API GW+WAF, Lambda+layers)
         Events (EventBridge/SQS/SFN/SNS) │ AI ports (Textract/Transcribe/Bedrock flags, Location) │ Observability (CW/X-Ray/alarms/budgets)
 Ops console: local demo shell only (optional Amplify static hosting, no auth, no API authorizer) — OD-28 blocks public deployment
 Lambda deploys: immutable versions + aliases (dev→staging→prod promotion, rollback = alias shift)
 Aurora migrations: expand-contract SQL jobs (Lambda one-shot / CI step), never manual console edits
```

Single primary Region `ap-south-1` (Mumbai) default (OD-22/NFR-AWS-03): lowest TN latency among Indian Regions with the broadest service/language coverage; verify Bedrock model access, Location Service, Transcribe `ta-IN` mode + WAF association in T-AWS-02 before enabling gated features. Multi-Region only if a service is unavailable there but critical — then that one service's Region is documented as an exception with data-residency note (no silent cross-Region ledger writes; Aurora remains single-writer primary). Environments are cheap to recreate (CDK) and tear down (dev), satisfying hackathon cleanup (NFR-AWS-02). No always-on compute: Lambda/SQS/EventBridge/SFN idle ≈ $0; Aurora v2 scales ACU with load (min-ACU floor is the only always-on-ish cost, sized in §30).

## 26. AWS service responsibility matrix (summary; evidence per service in `AWS_UTILIZATION_MATRIX.md`)

| AWS service | Owns in K-Assist | Income→outgoing | Priority |
|---|---|---|---|
| Amazon Cognito | OTP identity, Business pool only (Admin pool removed v1.2) | Mobile OTP→JWT→API GW/Lambda | Core MVP |
| Amazon API Gateway + WAF | REST edge, authorizers, throttling, validation | App JWT→Lambda; errors→client | Core MVP |
| AWS Lambda | Every module's logic (§6), tx writers, consumers | API/SQS/SFN/S3 events→Aurora/AI/SNS | Core MVP |
| Aurora Serverless v2 (PostgreSQL) | All ledgers/entities (§8), inbox, audit, outbox | Lambda txs⇄ reads; PITR backups | Core MVP |
| Amazon S3 (+KMS SSE) | Photos/register/receipt/audio objects (§29 layout) | Presigned PUT→events→SFN/jobs | Core MVP |
| Amazon EventBridge (+Scheduler) | Domain bus, deadlines, sweeps (§29 catalogue) | Aurora outbox→SQS/SFN/Lambda/SNS | Core MVP |
| Amazon SQS (+DLQ) | Durable async queues (§29) | Events→Lambda consumers, retries | Core MVP |
| AWS Step Functions | `RegisterOcrWorkflow`, `OrderOrchestration` (§29) | S3/order events→Lambda states→Aurora | Core MVP |
| Amazon SNS | Notification fan-out hints (inbox stays truth) | Dispatcher Lambda→push endpoints | Core MVP |
| Amazon Textract | English/printed OCR extraction only (OD-24) | SFN state→lines/crops→review batch | Core (gated) |
| Amazon Transcribe | Batch STT `en-IN`/`ta-IN` if validated (OD-23) | S3 audio→transcript→draft | Core (gated) |
| Amazon Location Service | Geocoding shop/service addresses (cached in Aurora) | Address→lat/lng at write-time only | Secondary |
| Amazon CloudWatch + AWS X-Ray | Logs/metrics/alarms/traces (§23 planes 2–3) | All services→dashboards/alerts | Core MVP |
| AWS IAM + KMS + Secrets Manager | Least-privilege roles, encryption, provider secrets | CDK-provisioned, per-function | Core MVP |
| AWS CDK | All infra as code (§30 structure) | Repo→env stacks | Core MVP |
| AWS Amplify | Admin console hosting + client auth/storage config (OD-27) | Git branch→hosted console→API GW | Secondary |
| Amazon Bedrock | Optional ambiguous-match ranking (flag OFF default, OD-25) | Extracted text→rank hints→review UI | Optional |

**Rejected/excluded (with reason, §30 detail):** DynamoDB as system of record (relational ledgers — §28); MSK/Kafka, ECS/EKS (ops/cost at pilot scale); Cognito-as-business-verification (category error, BR-11); Bedrock-as-OCR/STT (wrong tool; Textract/Transcribe own extraction); Location Service as eligibility engine (Aurora haversine is authoritative + privacy); S3 public hosting for business photos (privacy). No service is listed without a Task + test + demo (audit §B).

## 27. Technical risks & mitigations

| Risk | Impact | Mitigation (owner task) |
|---|---|---|
| Tamil STT/OCR accuracy on noisy shop audio / handwriting (OD-03/04) | Voice/OCR value collapses | Spikes before commit; draft+review everywhere (BR-04); manual paths always; per-language quality gates |
| Alias collisions across brands/regions | Wrong-variant stock/bids | C-06 resolver; admin alias governance; shop-local confirmation data feeds alias suggestions |
| Ledger drift / double-apply bugs | Trust loss (core promise) | C-05/C-08/C-09, replay checker, failure-injection tests |
| Bid sniping/deadline races | Unfair bidding, disputes | Server time BR-17, row locks, lazy+scheduled close |
| Supplier qty/price dishonesty | Shortfalls/disputes | Shortfall-explicit cards; fulfilment facts (not auto-punishment) |
| Pharmacy regulation (OD-06) | Legal exposure | BR-15 gate; grocery-first pilot; legal review task |
| Low-end phones / patchy network (TN towns) | Adoption failure | Offline drafts (FR-XCU-003), small app surface, manual fallbacks |
| Photo/PII leakage (shop, register, location) | Privacy harm | §21/§24 signed access, grants, retention (OD-18) |
| AI provider cost spikes | Budget blowout | Caps + manual fallback (NFR-COST-01) |

## 28. Data architecture & database decision (D-DB-01)

**Decision: Option A — Aurora Serverless v2 (PostgreSQL) is the sole primary system of record for all §8 entities.** Option B (DynamoDB primary) is **rejected for MVP**: access patterns here are relational joins across ledgers (bid cards joining bids×shop prices×review aggregates; statements joining payments×payable adjustments; fulfilment facts over orders/receipts/discrepancies), multi-entity ACID commits (receipt+movements+outstanding+history in one tx, C-08) and declarative FK/UQ constraints (C-05 idempotency, variant natural key, one-Selected-bid). DynamoDB could serve those only via denormalised copies + Streams + hand-rolled transaction discipline — uncontrolled duplication risk for zero pilot benefit. **Hybrid (Aurora + DynamoDB) rejected for MVP** for the same reason; revisit trigger: a proven hot key-value pattern (e.g. notification inbox reads at 100× pilot scale) with Aurora remaining ledger-true and DynamoDB as rebuildable cache only.

- **Ownership:** Aurora owns business truth (ledgers, statuses, inbox, audit, outbox). S3 owns binary objects (Aurora holds refs+status). EventBridge/SQS/SFN own *delivery/orchestration state only* — their histories never override Aurora statuses. CloudWatch owns telemetry only (§23). Cache rule: projections/snapshots in Aurora are rebuildable from ledgers (C-09); no second datastore cache in MVP.
- **Consistency:** strong within Aurora txs; eventual only for SNS/push hints + SFN reflection (Aurora wins on conflict, §7 S6). Cross-service exactly-once is *not* claimed — at-least-once delivery + idempotency keys (C-05) give effectively-once effects.
- **Transaction boundaries:** one Lambda invocation = at most one business tx (commit) + outbox inserts; SFN states never hold open Aurora txs across waits (wait states are tx-free). Bidding selection locks round row (§15).
- **Concurrency:** optimistic `version` on mutable docs; ledger appends are additive (no lost updates, FR-XCU-004); Aurora max-connections via RDS Proxy/Data API decision (T-AWS-04) sized for Lambda concurrency caps per function.
- **Recovery/reconciliation:** PITR + automated backups (retention OD-26); nightly replay-check Lambda (projection vs SUM movements; payable recompute; SFN-vs-Aurora status diff → alarm+repair report, never silent auto-fix of money/qty without audit row).
- **Backup/retention:** Aurora backup retention + S3 versioning/lifecycle per OD-18/26; restore drill in T-170/TC-AWS-06.

## 29. Event, queue, workflow, storage and IaC catalogues (normative)

**EventBridge bus `kassist-{env}` — event catalogue** (source `kassist.{module}`; schema: `{id, type, occurred_at, actor_id, shop_id?, entity:{type,id}, payload, idempotency_key}`; Aurora outbox is publisher of record):

| Event type | Producer Lambda | Consumers (target) |
|---|---|---|
| `verification.evaluated` | Onboarding/Verification (automatic) | SQS notify (applicant inbox), SNS hint; flagged items visible in ops-console demo |
| `s3.object.created` (register/receipt/audio/shop) | S3 notification | SFN start (OCR) / SQS stt-jobs |
| `transcription.completed/failed` | STT consumer | Lambda draft builder |
| `inventory.movement_recorded`, `lowstock.entered/recovered` | Ledger writer / Evaluator | SNS notify, dashboard invalidator |
| `request.published`, `bid.submitted`, `bidding.closed` | Procurement | SQS notify→SNS; SFN order start on select |
| `order.pending_acceptance/accepted/rejected/expired/cancelled` | Orders | SFN `OrderOrchestration`, SNS |
| `delivery.dispatched/receipt_confirmed/discrepancy_*` | Orders/Delivery | SFN advance, SNS, payment enablement |
| `payment.recorded/acknowledged/disputed` | Payments | SNS counterparty, review eligibility |
| `review.published/moderated`, `notify.*` (generic) | Trust/Dispatcher | SNS, analytics (future) |

Schedules: EventBridge Scheduler one-shots per round (`bid_deadline`, `acceptance_deadline`), recurring sweeps (low-stock 15 min, replay-check nightly, reputation nightly, retention daily).

**SQS queues (each: visibility > Lambda timeout, max-receives 3–5 → DLQ + alarm):** `stt-jobs`, `ocr-followup` (poll/completion bridging where SFN needs it), `notify-queue`, `deadline-queue`, `order-events` (SFN callbacks buffer). FIFO only where ordering is entity-critical (`order-events` per-order GroupId = orderId); others standard with dedupe in Aurora (event_key).

**Step Functions:**
- `RegisterOcrWorkflow-{env}` (Standard): `ClassifyLanguage(Lambda) → {Choice} → TextractExtract(Lambda, Retry×3 exp) | AltOcrExtract(Lambda, Retry×3) | HumanTranscription (Callback/task-token or poll, Timeout 72h) → NormaliseLines → ResolveAliases [BedrockRank optional] → PersistReviewBatch → Success`; `Catch→MarkBatchFailed(+notify)`. Human task token stored in Aurora batch (survives SFN wait).
- `OrderOrchestration-{env}` (Standard, one execution/order): `AwaitAcceptance (Wait-for-callback state fed by Lambda via SendTaskSuccess/Failure + Scheduler expiry) → [Rejected/Expired branch → NotifyRetailer → End] | DispatchedAwaitingReceipts (loop per load: DispatchRecorded → AwaitReceipt → ReceiptConfirmed → Choice outstanding>0→loop-more-loads / =0→Reconcile) → HandleDiscrepancy branches → Reconciled → Closed`. Every transition also writes Aurora history in the same Lambda tx as the business write; SFN is orchestration/reflection, Aurora decides (FR-AWS-009). Timeouts: acceptance per deadline, receipt-wait none (order may rest weeks; Standard suitable).

**S3 layout (SSE-KMS, Block Public Access, versioning on docs buckets):** `kassist-{env}-docs/shops/{shopId}/shop-photo|verification/…`, `…/registers/{shopId}/{batchId}/original.{jpg,png,pdf}` (+`crops/`), `…/receipts/{shopId}/{batchId}/…`, `…/discrepancy/{shopId}/{orderId}/…`, `…/catalogue/{variantId}/…` (moderated-public copies only after approval), `…/audio/{shopId}/{draftId}/…` (lifecycle delete ≤7 days post-terminal, OD-21). Access: presigned ≤15 min via Lambda (shop-prefix check); SFN/Lambda roles prefix-scoped; notifications → EventBridge. (Synthesised in T-AWS-05: presign + ObjectCreated completion-validator Lambdas with prefix-scoped IAM, access-logged docs bucket, audio lifecycle; scan/moderation + Aurora status wiring with T-AWS-06/T-162.)

**IaC structure (AWS CDK, TypeScript constructs; SAM rejected — CDK expresses Aurora/SFN/EventBridge wiring + env matrices more safely for this topology):** `infra/lib/{network-secrets,data(aurora,s3,kms),identity(cognito-business),compute(apigw,waf,lambda+layers),events(bus,sqs,sfn,sns),ai(textract,transcribe flags,location,bedrock flag),observability(cw,xray,budgets),ops-console}.ts` + `bin/app.ts` env configs (dev/staging/prod). Lambda code in `services/{module}/` with shared `layers/{authz,aurora-tx,idempotency,outbox,otel-xray}`. Config via CDK context + SSM/Secrets refs — no account IDs/keys in repo.

## 30. Cost, scalability and Region feasibility

**Cost drivers (pay-per-use unless noted):** Aurora v2 (ACU-hours + I/O + backup storage — *only quasi-fixed cost*, min-ACU floor), Lambda requests+duration, API GW requests, S3 storage/requests, Textract per-page, Transcribe per-minute, SFN state transitions, SQS/EventBridge/SNS per-operation (near-free at pilot scale), Cognito MAU (OTP SMS paid per message via EUM SMS direct), Location per-request, Bedrock per-token (flag-off = $0), CloudWatch logs/alarms, X-Ray traces (sampled). **Controls:** AWS Budgets 50/80/100% alarms + dashboard (T-AWS-16), per-shop STT-minute & OCR-page caps (Aurora config), S3 lifecycle, dev-stack teardown schedule, no NAT-gateway fixed cost (Lambda in public/VPC-endpoint design per T-AWS-04 — endpoint costs counted explicitly if VPC used). Estimates use *actual staging usage × pilot multiplier* (OD-26) — no invented dollar figures in these documents. **Scalability:** Lambda/API GW/SQS scale elastically; Aurora v2 ACU auto-scales (max-ACU ceiling set per env); SFN Standard suits human-timescale orders; first bottlenecks to watch: Aurora connections (Proxy), hot shop-prefix S3 (partition by shopId already), Transcribe/Textract quotas (raise via support pre-festive). **Region:** `ap-south-1` default (OD-22); T-AWS-02 verifies Bedrock model availability, Location Service, Transcribe `ta-IN` in required mode, Textract features, WAF-on-API-GW — unsupported ⇒ FR-AWS fallback, documented exception, never silent feature-drop.

## 31. Technical risks — AWS revision deltas (in addition to §27)

| Risk | Impact | Mitigation |
|---|---|---|
| Transcribe `ta-IN` weak/absent in needed mode (OD-23) | Voice demo limited to English | Spike T-060/T-AWS-09 with real audio; hybrid on-device drafts; manual path |
| Textract Tamil-handwriting gap (OD-24) | Register OCR needs alt path | Route-by-language (FR-AWS-003); alt-OCR/human task in same SFN |
| Aurora Serverless v2 cold-pause latency at festive open | Slow first commits | Min-ACU in business hours (NFR-AWS-01), load test TC-AWS-05 |
| Bedrock Region/model/privacy objections | Optional assist dropped | Flag-off default (OD-25); deterministic resolver unaffected |
| SFN↔Aurora divergence | Confused order state | Aurora wins; nightly diff checker (§28); SFN histories are views |
| AWS bill surprise (AI per-unit) | Budget blowout | Caps + Budgets alarms + staging metering (NFR-AWS-02) |

*End of SDD v1.2. Next: `IMPLEMENTATION_TASKS.md` §19 (T-AWS-*) provisions and integrates everything above; `AWS_UTILIZATION_MATRIX.md` is the evaluator evidence pack.*


