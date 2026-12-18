# Implementation Tasks & Development Roadmap
## Festive Retail Operations & Nearby Supplier Procurement Platform (K-Assist)

| Field | Value |
|---|---|
| Document ID | KASSIST-TASKS-001 |
| Version | 1.0 |
| Implements | `SRS.md` (KASSIST-SRS-001) via `SYSTEM_DESIGN.md` (KASSIST-SDD-001) — IDs below are normative across all three |
| Estimating basis | Complexity: S (≤3 d) / M (1–2 wk) / L (3–6 wk) for a small team; re-estimate after spikes T-060/T-070/OD decisions. Owners: FE mobile, BE backend, DB, AI/ML, INFRA, QA, DOC |

> **Dependency law.** No task starts before its *Depends on* tasks' deliverables exist. AI tasks (T-06x/T-07x) build the full manual/review flow first, then plug the provider port behind feature flags — intelligence never blocks the ledger core.

---

## 1. Project foundation

> **Status (Task 1 executed):** T-010 monorepo + GitHub Actions CI (`.github/workflows/ci.yml`: tests + live-Postgres migration apply + secret scan) ✅ · T-011 `db/migrations/0001_init.{up,down}.sql` (50 tables, seeds, append-only grants; content-checked locally, live-applied in CI) ✅ · T-012 `services/api` skeleton (envelope, `authorize()`, idempotency C-05, audit, outbox) + 6 contract tests ✅ · T-013 `apps/mobile` shell logic (en/ta i18n, offline drafts survive kill, sync queue) + 4 tests ✅ · T-014 `apps/admin` shell (Admin gate, queue list/detail) + 3 tests ✅. `npm test` = 13/13 green. Remaining halves needing external decisions/accounts: CDK provisioning (T-AWS-01…06, see `infra/README.md`), mobile framework binding (OD-01), live Aurora swap behind store interfaces (T-AWS-04).

### T-010 Repository, CI and environments
- **Desc:** monorepo (mobile app, API service, workers, admin console), CI (build/test/lint/migrate-check), dev/stage/prod configs, secrets handling (SDD §24). **Req:** NFR-MAINT/OBS. **Dep:** —. **Deliverable:** pipelines green on empty skeleton; env promotion runbook. **AC:** PR gates block broken builds/migrations; no secrets in repo. **Pri:** Must · **Cx:** M · **Owner:** INFRA+BE.
### T-011 DB schema & migrations baseline
- **Desc:** implement SDD §8 tables/indexes/constraints, append-only grants for ledgers, seed `admin_config` defaults (windows OD-12, cancel reasons OD-13). **Req:** §15 data reqs. **Dep:** T-010. **Deliverable:** versioned migrations up/down; ERD rendered from schema. **AC:** migration on empty DB; UQ/FK checks pass; ledger UPDATE grants denied. **Pri:** Must · **Cx:** M · **Owner:** DB.
### T-012 API skeleton: auth gate, errors, idempotency, audit, outbox
- **Desc:** SDD §9 envelope, `authorize()` gate (§10), `Idempotency-Key` store (C-05), `AuditEvent` writer, notification outbox writer (§20), request-id logging. **Req:** XCU-001/002, NOT-004, NFR-SEC/OBS. **Dep:** T-011. **Deliverable:** skeleton endpoints + contract tests. **AC:** replayed mutation returns original ref once; every write audits. **Pri:** Must · **Cx:** M · **Owner:** BE.
### T-013 Mobile shell + i18n + offline draft store
- **Desc:** app shell (OD-01 framework), Tamil/English string packs, secure token store, local draft persistence + sync queue primitives (FR-XCU-003). **Req:** ONB-001 (lang), NFR-LOC/A11Y/REL-02. **Dep:** T-012 (contract). **Deliverable:** shell app with language switch, offline-capable draft store. **AC:** drafts survive app kill; language switch loses no data. **Pri:** Must · **Cx:** M · **Owner:** FE.
### T-014 Admin console shell + queues framework
- **Desc:** minimal web console: login (Admin principal), queue list/detail pattern reused by T-023/T-14x. **Req:** ADM-001…005. **Dep:** T-012. **Deliverable:** console shell. **AC:** non-admin tokens rejected. **Pri:** Must · **Cx:** M · **Owner:** FE+BE.

## 2. Authentication and onboarding (Module 1)

### T-020 OTP login (provider port + sessions)
- **Desc:** OTP request/verify via OD-02 adapter (mock adapter for dev), expiry/attempt limits, JWT+refresh rotation. **Req:** FR-ONB-001, BR-11/17. **Dep:** T-012, T-013. **Deliverable:** working OTP login in app. **AC:** TC-ONB-01/02 (expiry, throttle, no bypass on provider failure). **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-021 Onboarding flow: type/category, GSTIN-or-alternative, shop photo/details/location
- **Desc:** steps FR-ONB-002…004/008; GSTIN format validation (no assumed API OD-07); photo upload intent flow; device-or-manual location (FR-SHR-002); pharmacy `regulatory_gate` flag (BR-15). **Req:** ONB-002…004,008. **Dep:** T-020. **Deliverable:** end-to-end onboarding to `Pending`. **AC:** non-GST path completes; malformed GSTIN blocked field-locally. **Pri:** Must · **Cx:** L · **Owner:** FE+BE.
### T-022 Verification lifecycle + admin queue
- **Desc:** submit → Pending; Admin Verified/Rejected/Requires Review with reason (FR-ONB-005), history rows, applicant notifications. **Req:** ONB-005, BR-12. **Dep:** T-021, T-014. **Deliverable:** verifiable businesses. **AC:** unverified cannot bid/order (negative API tests); transitions audited. **Pri:** Must · **Cx:** M · **Owner:** BE+FE(admin).
### T-023 Staff membership management
- **Desc:** invite/accept/remove `ShopMembership` + permission flags (FR-ONB-006). **Req:** ONB-006. **Dep:** T-022. **Deliverable:** staff accounts scoped per shop. **AC:** duplicate invite idempotent; removal revokes immediately. **Pri:** Should · **Cx:** S · **Owner:** BE+FE.

## 3. Product catalogue (Module 2)

### T-040 Canonical catalogue + variants + seed data
- **Desc:** Product/Variant CRUD (Admin), natural-key UQ, seed festive grocery catalogue (OD-05: ~200–500 SKUs) with brands/pack sizes. **Req:** CAT-001/003. **Dep:** T-011. **Deliverable:** seeded catalogue. **AC:** 500 g≠1 kg SKUs distinct; deactivated excluded from resolution. **Pri:** Must · **Cx:** L (content-heavy) · **Owner:** BE+DOC (content ops).
### T-041 Alias service + resolver (core)
- **Desc:** alias CRUD/moderation, normalisation, resolver per SDD §12 (identity filter C-06, scoring, Resolved/Ambiguous/Unresolved). **Req:** CAT-002, BR-08. **Dep:** T-040. **Deliverable:** `resolve(text,hints)` API + tests. **AC:** Toor Dal alias set resolves; brand-conflicting alias never auto-picks. **Pri:** Must · **Cx:** L · **Owner:** BE.
### T-042 Product images + catalogue search
- **Desc:** image upload/moderation/display; alias-aware search (FR-CAT-004/006). **Req:** CAT-004/006. **Dep:** T-041. **Deliverable:** searchable illustrated catalogue in app. **AC:** unmoderated images hidden publicly; Tamil alias search hits. **Pri:** Must · **Cx:** M · **Owner:** FE+BE.
### T-043 ShopVariant: selling price, thresholds, provisional proposals
- **Desc:** per-shop price/threshold binding (FR-CAT-005, FR-LOW-001 storage), user proposals + shop-local provisional items (FR-CAT-007). **Req:** CAT-005/007. **Dep:** T-040. **Deliverable:** price/threshold editing in app. **AC:** provisional blocked from bid publish. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.

## 4. Inventory setup & ledger core (Modules 2–3 core, 9)

### T-050 Inventory ledger writer + projection + latest-five
- **Desc:** `appendMovement` (SDD §11), projection upsert, negative-sale flag policy (OD-09), latest-five endpoint (FR-INV-008 read side). **Req:** INV-001/008/010. **Dep:** T-011, T-012. **Deliverable:** ledger service. **AC:** replay=projection; no stock change without movement. **Pri:** Must · **Cx:** M · **Owner:** BE+DB.
### T-051 Manual init/add + manual purchase
- **Desc:** variant picker (distinct variants), opening/purchase confirm flows (FR-INV-003/005). **Req:** INV-003/005. **Dep:** T-050, T-042. **Deliverable:** manual inventory usable without AI. **AC:** works with OCR/STT disabled. **Pri:** Must · **Cx:** M · **Owner:** FE+BE.
### T-052 Corrections, reversals, reconciliation sessions
- **Desc:** reverse/edit-via-compensation (FR-INV-008 write side), physical-count sessions → Adjustment movements (FR-INV-009). **Req:** INV-008/009, BR-06. **Dep:** T-050. **Deliverable:** correction flows. **AC:** reverse restores balance, originals retained. **Pri:** Must (reverse), Should (reconciliation) · **Cx:** M · **Owner:** BE+FE.
### T-053 Shelf-location assignment (feeds §14 staff)
- **Desc:** location set/edit + history (FR-INV-004/LOC-001/004 storage+API). **Req:** INV-004, LOC-001/004. **Dep:** T-050. **Deliverable:** location per shop-variant. **AC:** edits create no movements. **Pri:** Should · **Cx:** S · **Owner:** BE+FE.

## 5. Voice-based sales deduction (Module 3A)

### T-060 STT spike + provider port (blocks VOI quality claims)
- **Desc:** evaluate Tamil/English/code-mixed STT candidates on real noisy shop audio samples (OD-03); measure WER + quantity-extraction accuracy; pick engine + cost model; define port interface. **Gate:** no voice accuracy promised until report accepted. **Req:** VOI-002, NFR-COST-01. **Dep:** T-010. **Deliverable:** spike report + chosen adapter (or "not viable — manual-first MVP" decision). **AC:** report covers EN/TA/mixed, noise, quantity words. **Pri:** Must (spike) · **Cx:** M · **Owner:** AI/ML.
### T-061 Push-to-talk capture + draft creation
- **Desc:** explicit activation UI with recording indicator (FR-VOI-001), segment upload, async STT job, draft+items (FR-VOI-003), audio-discard job (OD-21). **Req:** VOI-001/003, BR-05. **Dep:** T-060 (or mock STT until spike lands), T-013. **Deliverable:** drafts from speech. **AC:** zero capture pre-activation; noise-only → no draft items. **Pri:** Must · **Cx:** L · **Owner:** FE+BE+AI/ML.
### T-062 Quantity parser + resolver integration + confirm→Sale
- **Desc:** number/unit parser, resolver calls (T-041), confirm screen (individual + bulk-high-confidence flag), SaleCommit via T-050 with idempotency, negative-stock override UI (OD-09), draft expiry. **Req:** VOI-002/004/005/008. **Dep:** T-061, T-041, T-050. **Deliverable:** voice sale end-to-end. **AC:** TC-VOI suite; double-confirm single-deducts. **Pri:** Must · **Cx:** L · **Owner:** BE+FE+AI/ML.
### T-063 Voice correction/reversal UX
- **Desc:** from latest-five, reverse mistaken voice deductions (FR-VOI-006 via T-052). **Req:** VOI-006. **Dep:** T-062, T-052. **Deliverable:** reversible voice sales. **AC:** reversal restores stock, audit-linked. **Pri:** Must · **Cx:** S · **Owner:** FE+BE.

## 6. Manual & OCR purchase entry (Module 3B, register init)

### T-070 OCR spike
- **Desc:** handwritten Tamil/English register-line benchmarks (OD-04) across candidate engines; line/qty accuracy + crop quality; decide MVP review strictness. **Req:** INV-002/006. **Dep:** T-010. **Deliverable:** spike report + engine choice. **Pri:** Must (spike) · **Cx:** M · **Owner:** AI/ML.
### T-071 OCR pipeline + review batches (init & purchase)
- **Desc:** upload→job→lines/crops→resolver→review UI (per-line confirm/edit/discard; bulk-confirm flag default OFF)→Opening/Purchase movements (T-050). Shared pipeline, purpose flag (SDD §14). **Req:** INV-002/006, BR-04. **Dep:** T-070 (or mock-OCR stub with manual line entry first), T-041, T-050. **Deliverable:** photo-to-stock with review. **AC:** uncertain line cannot bulk-confirm; zero movements pre-confirm. **Pri:** Must · **Cx:** L · **Owner:** BE+FE+AI/ML.

## 7. Low-stock detection (Module 4)

### T-080 Threshold flags, dashboard ranking, edge alerts
- **Desc:** flag derivation on every movement + threshold-edit reclassification, prioritized dashboard, preventive/emergency Replenish entry (FR-LOW-002…004), edge-trigger dedupe (FR-NOT-004 keys). **Req:** LOW-001…004. **Dep:** T-050, T-043. **Deliverable:** low-stock home surface. **AC:** crossing alerts once; Out≠Low. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-081 Factual movement-rate insights
- **Desc:** 7/30-day sold-rate display with labelled windows (FR-LOW-005 factual form only). **Req:** LOW-005, BR-13. **Dep:** T-080. **Deliverable:** insights card. **AC:** reproducible from movements; no forecast copy. **Pri:** Could · **Cx:** S · **Owner:** BE+FE.

## 8. Supplier discovery (Module 5a)

### T-090 Service-area + eligibility + supplier availability
- **Desc:** supplier area CRUD (FR-DIS-002), eligibility computation over request delivery point (SDD §15, haversine+radius), availability declarations (FR-DIS-004), retailer supplier search (FR-DIS-003). **Req:** DIS-001…004. **Dep:** T-022 (Verified gate). **Deliverable:** eligible-supplier sets. **AC:** unverified/out-of-area never biddable-visible. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.

## 9. Bidding (Module 5)

### T-100 Procurement requests + rounds + publication
- **Desc:** request builder (multi-item, windows OD-12 bounds, urgency), publish → Round Open, eligible notifications, precise-location withholding. **Req:** BID-001/002, DIS-001. **Dep:** T-090, T-043 (canonical items only). **Deliverable:** open requests visible to eligible suppliers. **AC:** provisional items cannot publish. **Pri:** Must · **Cx:** L · **Owner:** BE+FE.
### T-101 Bid submission/versioning/withdrawal + deadline enforcement
- **Desc:** bid+items CRUD with server-time checks (BR-17), version-on-edit, withdraw, deadline job + lazy close, concurrency/idempotency (FR-BID-010). **Req:** BID-003/004/009/010. **Dep:** T-100. **Deliverable:** time-boxed bidding. **AC:** post-deadline bid rejected; parallel submits single current version. **Pri:** Must · **Cx:** L · **Owner:** BE.
### T-102 Bid cards, margins, shortfall, rebid/no-bids
- **Desc:** card computation (rating snapshot hook T-140 may stub until reviews exist — show "No ratings yet" honestly), margin formulas (BR-10), shortfall actions accept-available/follow-up/rebid/cancel (FR-BID-007) creating follow-up request draft for remainder, "No bids — Cancel / Re-run" (FR-BID-008). **Req:** BID-006/007/008. **Dep:** T-101, T-043. **Deliverable:** decision-ready cards. **AC:** 94/100 card arithmetic; missing SP honest empty state. **Pri:** Must · **Cx:** L · **Owner:** BE+FE.

## 10. Order management (Module 6)

### T-110 Order creation (freeze) + acceptance/expiry
- **Desc:** selection tx (row-lock, one Selected per round), frozen OrderItems, Pending→Accepted/Rejected/Expired with reasons, acceptance-deadline job, location grant mint on accept (T-15x hook). **Req:** ORD-001…003, BID-005, SHR-001. **Dep:** T-102. **Deliverable:** orders awaiting fulfilment. **AC:** order terms = bid version; late accept rejected. **Pri:** Must · **Cx:** L · **Owner:** BE.
### T-111 Cancellations (retailer + supplier-with-reason) + outstanding-qty derivation
- **Desc:** FR-ORD-004/005 rules incl. remainder-only post-receipt semantics, mandatory dropdown reasons (OD-13 config), outstanding-qty view (FR-ORD-007). **Req:** ORD-004/005/007/008. **Dep:** T-110. **Deliverable:** safe exits preserving receipts. **AC:** reason-less supplier cancel rejected; cancel-after-receipt keeps receipt. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.

## 11. Delivery & partial fulfilment (Module 7)

### T-120 Dispatch marking + delivery notifications
- **Desc:** dispatch (full/partial loads), delay notes, retailer notify (FR-ORD-006, FR-DEL-001/010). **Req:** ORD-006, DEL-001/010. **Dep:** T-110. **Deliverable:** dispatched loads, zero stock effect. **AC:** dispatch Δstock=0 asserted in tests. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-121 Receipt confirmation (Full/Partial) atomic commit
- **Desc:** `commitReceipt` (SDD §17/C-08): Full-Qty/Partial UI, extra-qty flag (OD-14), VerifiedReceipt movements, outstanding/order-status derivation, idempotency. **Req:** DEL-003/004/005/009, INV-007, BR-01/02. **Dep:** T-120, T-050. **Deliverable:** receipt→stock truth. **AC:** 60+30+10 scenario; failure-injection rollback test. **Pri:** Must · **Cx:** L · **Owner:** BE+FE.
### T-122 Discrepancies + resolution + remainder adjustment
- **Desc:** report (type/qty/comment/photos), supplier respond, retailer/admin resolve with remedy records, replacement-via-new-receipt rule, quantity adjustments + payable-adjustment hooks (FR-DEL-006…008). **Req:** DEL-006/007/008. **Dep:** T-121. **Deliverable:** dispute record lifecycle. **AC:** unresolved stays "disputed", never auto-fault. **Pri:** Must · **Cx:** L · **Owner:** BE+FE.
### T-123 Delivery-personnel scoped updates (optional actor)
- **Desc:** order-grant personnel updates (FR-DEL-002) *only if OD-08 in*; otherwise supplier-proxy UI over same APIs. **Req:** DEL-002. **Dep:** T-120. **Deliverable:** personnel role or documented proxy. **AC:** ungranted personnel 403. **Pri:** Could · **Cx:** M · **Owner:** BE+FE.

## 12. Payment ledger (Module 8)

### T-130 Payable basis + adjustments
- **Desc:** basis at order creation, `PayableAdjustment` writes from T-111/T-122 remedies, current-payable derivation (SDD §18). **Req:** PAY-001. **Dep:** T-110, T-122. **Deliverable:** trustworthy payable. **AC:** remainder-cancel ₹500 example reconciles. **Pri:** Must · **Cx:** S · **Owner:** BE.
### T-131 Payment recording + acknowledgement/dispute
- **Desc:** record (either party, `Recorded`), acknowledge/dispute (counterparty, reason), reversed-by-agreement compensation (FR-PAY-002/003). **Req:** PAY-002/003. **Dep:** T-130. **Deliverable:** split-payment ledger. **AC:** recorded≠settled in all views. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-132 Outstanding derivation + statements + credit display
- **Desc:** acknowledged-basis outstanding, recorded-unacknowledged split, per-order/per-counterparty statements, overpay credit (FR-PAY-004/005/007). **Req:** PAY-004/005/007. **Dep:** T-131. **Deliverable:** statements both parties trust. **AC:** ₹10k−4k−2k normative case. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.

## 13. Trust & reviews (Module 8b)

### T-140 Two-way reviews + moderation queues
- **Desc:** retailer→supplier & supplier→retailer forms gated on transactions, versioned edits, Published/Flagged/Hidden/Removed, report flow (FR-REV-001/002/003/005). **Req:** REV-001…003,005. **Dep:** T-121 (receipt exists), T-131 (context). **Deliverable:** reviewable transactions. **AC:** no-transaction review rejected. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-141 Fulfilment facts + reputation snapshot (bid-card feed)
- **Desc:** fact queries + snapshot cache (SDD §19), bid-card/discovery integration replacing T-102 stub, discrepancy-labelled counts (FR-REV-004/006, FR-PAY-006). **Req:** REV-004/006. **Dep:** T-140, T-102. **Deliverable:** fact-grounded ratings. **AC:** every number drills to orders. **Pri:** Must · **Cx:** M · **Owner:** BE.

## 14. Staff assistance & location sharing (Modules 10, 7-share)

### T-150 Staff search + location answer (permission-filtered)
- **Desc:** shop-scoped alias search, location (+stock iff permitted), voice-lookup stub behind flag (FR-LOC-005 staged). **Req:** LOC-002/003. **Dep:** T-053, T-023, T-042. **Deliverable:** "Where is shampoo?" answered. **AC:** cross-shop never leaks; permissionless sees no qty. **Pri:** Must · **Cx:** M · **Owner:** FE+BE.
### T-151 Order-scoped location sharing + consent management
- **Desc:** grants on acceptance (T-110 hook), precise-location endpoint + revocation/retention sweep, consent toggles (FR-SHR-001/002). **Req:** SHR-001/002. **Dep:** T-110. **Deliverable:** fulfilment location without pre-selection leakage. **AC:** unselected bidder cannot fetch precise location. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.

## 15. Notifications, admin operations, security hardening

### T-160 Notification inbox + push dispatch + event coverage
- **Desc:** outbox producers for all FR-NOT-001 events, inbox UI, push dispatcher with retry/dedupe, deadline reminders. **Req:** NOT-001…004. **Dep:** T-012; producers added per domain task and audited here. **Deliverable:** no silent state changes. **AC:** replay×3 → 1 inbox item. **Pri:** Must · **Cx:** M · **Owner:** BE+FE.
### T-161 Admin operations completion
- **Desc:** catalogue/alias/image moderation full flows (FR-ADM-002), report/discrepancy-escalation handling (ADM-003), suspicious-flag lists (ADM-004 honest flags only), config editing (ADM-005: categories, reasons, windows). **Req:** ADM-001…005. **Dep:** T-022, T-041, T-140. **Deliverable:** operable platform. **AC:** historical reason strings survive config edits. **Pri:** Must · **Cx:** L · **Owner:** BE+FE(admin).
### T-162 Security hardening + privacy implementation
- **Desc:** authz-matrix test pass, signed-URL/access logging, upload scanning, rate limits, retention jobs per OD-18/21 decisions, secrets rotation runbook. **Req:** NFR-SEC/PRIV, PAY-008, SHR-*. **Dep:** all domain tasks (final pass). **Deliverable:** hardened build. **AC:** TC-SEC negatives all pass. **Pri:** Must · **Cx:** M · **Owner:** BE+INFRA.

## 16. Testing strategy & test catalogue (§17 of roadmap)

**Layers:** unit (resolver, parsers, margin/payable/outstanding arithmetic, state machines) → API/integration (state+ledger assertions) → DB consistency (replay, rollback, concurrency) → AI quality (golden datasets) → E2E journeys (UC-01…08) → failure/offline/chaos → pilot usability (Tamil-speaking retailers/staff, busy-hour tasks). Every Must FR maps to ≥1 automated test except pure copy guards (checked by lint/review). Ledger-effect tests *must* query movements/payments, never UI alone (SRS §18).

| Test ID | Covers (edge cases first) | Tasks |
|---|---|---|
| TC-ONB-01/02 | OTP expiry/throttle/provider-down; non-GST alternative path; pharmacy gate visible | T-020…022 |
| TC-CAT-01…03 | Toor Dal aliases; 500 g≠1 kg; brand-conflict → Ambiguous; provisional bid-block | T-040…043 |
| TC-INV-01…04 | Equation+replay; latest-five exact; reverse restores; negative-sale flagged flow; reconciliation variance | T-050…052 |
| TC-VOI-01…04 | Golden utterances ("Two packets…", "One litre…", "Three soaps", Tamil/mixed per spike); noise/overlap → review; double-confirm once; mic-denied manual path; no pre-activation capture | T-061/062 |
| TC-OCR-01/02 | Handwritten-line golden set; illegible→NeedsReview; split qty edits; bulk-confirm guard | T-071 |
| TC-LOW-01 | Threshold edge (==threshold flags Low); edge-alert once; threshold edit reclassifies | T-080 |
| TC-BID-01…04 | Deadline race (server time); 94/100 shortfall all 4 options; no-bids Cancel/Re-run; parallel select → 1 order; frozen-terms edit blocked; margin formulas + missing-SP | T-100…102, T-110 |
| TC-ORD-01/02 | Accept-reject-expire triad; supplier-cancel reason required; retailer cancel post-receipt remainder-only | T-110/111 |
| TC-DEL-01…03 | Dispatch Δ0; 60+30+10 receipts; Full vs Partial; extra-qty flag; rollback injection; replacement needs new receipt | T-120…122 |
| TC-PAY-01…03 | Split ₹4k cash+₹2k UPI ack states; recorded≠settled; dispute freeze; overpay credit; statement reconciliation at timestamps | T-130…132 |
| TC-REV-01 | Gate on transaction; hidden-review disappearance; facts drill-down | T-140/141 |
| TC-LOC-01 | "Where is shampoo?" alias hit; permissionless qty hidden; cross-shop 403 | T-150 |
| TC-XCU-01…03 | Idempotent retry per commit type; offline draft→sync once; concurrent sale+profile conflict; notification dedupe ×3 replay | T-012/013/160 |
| TC-SEC-01 | Authz matrix negatives (cross-shop order/payment, staff payment, unselected-bidder location, suspended supplier) | T-162 |
| TC-E2E-01…03 | UC-04 preventive full journey; UC-05 emergency; UC-02 voice during simulated rush + UC-07 correction | T-17x |

## 17. Deployment & demonstration

### T-170 Staging/prod deployment, backups, observability wiring
- **Desc:** SDD §25 pilot topology, PITR backups tested by restore drill, dashboards/alerts (drift, DLQ, outbox lag, AI cost). **Req:** NFR-AVAIL/OBS/REL. **Dep:** T-010, T-162. **Deliverable:** deployable pilot. **AC:** restore drill passes; alerts fire in game-day. **Pri:** Must · **Cx:** M · **Owner:** INFRA.
### T-171 Festive demo script + pilot data pack
- **Desc:** scripted UC-01→UC-04 demo on seed town data (Tamil aliases, 94/100 bid, partial deliveries 60/30/10, split payments), demo accounts, fallback manual paths if AI providers fail live. **Dep:** T-150, T-160, T-170. **Deliverable:** repeatable demonstration. **AC:** demo completes offline-AI-fallback path too. **Pri:** Must · **Cx:** M · **Owner:** QA+FE+DOC.
### T-172 Documentation pack & runbooks
- **Desc:** operator/admin runbook, retailer quick-start (Tamil/English), API contract publish, support/dispute playbook. **Dep:** T-161. **Deliverable:** docs shipped with build. **Pri:** Must · **Cx:** S · **Owner:** DOC.

## 18. Critical path, MVP sequencing & staged scope

**Critical path (dependency chain):** T-010→T-011→T-012→(T-020→T-021→T-022) ∥ T-040→T-041→T-050→T-051→T-080→T-090→T-100→T-101→T-102→T-110→T-120→T-121→T-130→T-131→T-132, with T-061/062 (voice, needs T-050+T-041) and T-071 (OCR, needs T-050+T-041) as parallel branches rejoining at demo. Spikes T-060/T-070 run *early in parallel* (they gate quality claims, not plumbing).

**MVP gate = SRS §19 Must set:** foundations, onboarding+verification, seeded catalogue+resolver, ledger+manual+voice(draft-review)+OCR(review-flow), low-stock, discovery, bidding+cards, orders, dispatch→partial-receipt→stock, discrepancies (record/respond), payment ledger+outstanding, reviews+facts, staff location, location sharing, inbox, minimal admin, security pass, deploy+demo. **Staged after MVP (value/complexity):** OCR/STT quality uplifts (spike-dependent), demand forecasting (needs history+method), composite reputation, structured mediation amounts, delivery-personnel accounts, GST automation (needs vendor), PDF/analytics, gateway payments (new SRS), pharmacy enablement (needs OD-06 legal addendum). Each staged item already has its data model/state machine in SDD — activation is config/feature-flag, not redesign. **AWS revision:** §19 T-AWS-* tasks provision the backbone first (T-AWS-01…06 skeleton → feature Lambdas port onto it per-module); the critical path above is unchanged in *business* dependency order, with AWS tasks as prerequisites at each step.

## 19. AWS provisioning & integration tasks (v1.1 — infrastructure separated from feature tasks above)

Format: **Req** (SRS) · **AWS** · **Dep** · **Deliverable/AC** · **Cx** · **Testing**. Feature tasks T-010…T-172 gain AWS duties via these tasks (e.g. T-020 implements against T-AWS-03 Cognito; T-050 ledger writer runs on T-AWS-04 Aurora) — no feature task is duplicated here.

### T-AWS-01 AWS account, SSO/IAM baselines, CDK repo + env skeleton
- **Req:** FR-AWS-012, NFR-AWS-02/05. **AWS:** IAM, AWS Organizations-or-single-account guardrails, CDK, Secrets Manager bootstrap. **Dep:** T-010. **Desc:** billing alarm day-one, dev/staging/prod stack skeletons (§29 IaC layout), CI deploy roles (OIDC, no long-lived keys). **Deliverable:** `cdk deploy` dev stack from clean clone. **AC:** budget alarm fires on test charge; no root/long-lived user keys. **Cx:** M · **Owner:** INFRA · **Testing:** TC-AWS-01 (fresh-env deploy).
### T-AWS-02 Region & service-availability verification matrix
- **Req:** NFR-AWS-03, OD-22/23/24/25. **AWS:** Transcribe, Textract, Bedrock, Location, WAF/API GW, Aurora v2. **Dep:** T-AWS-01. **Desc:** verify in `ap-south-1`: Transcribe `ta-IN`/`en-IN` modes+features, Textract languages/handwriting scope, Bedrock models, Location availability, quotas. **Deliverable:** signed matrix gating FR-AWS-004/005 features. **AC:** every gated feature has verified/fallback ruling. **Cx:** S · **Owner:** INFRA+AI/ML · **Testing:** feeds TC-AWS-04.
### T-AWS-03 Cognito pools (Business OTP + Admin MFA) + client config
- **Req:** FR-AWS-001, FR-ONB-001. **AWS:** Cognito, API GW authorizers (config), Amplify auth config (OD-27). **Dep:** T-AWS-01. **Desc:** pools, phone OTP config, token lifetimes, custom attributes, groups; app + admin client wiring. **Deliverable:** OTP login in app/admin. **AC:** TC-ONB + unverified-cannot-transact negative. **Cx:** M · **Owner:** BE+INFRA · **Testing:** TC-AWS-02.
### T-AWS-04 Aurora Serverless v2 + KMS + connection strategy + migrations job
- **Req:** FR-AWS-010, FR-INV-001. **AWS:** Aurora v2, KMS, RDS Proxy-or-Data-API, Secrets Manager (DB creds), CloudWatch. **Dep:** T-AWS-01, T-011 (schema). **Desc:** cluster (min-ACU 0 dev / >0 prod-hours), encryption, backup/PITR, proxy/Data-API decision by load spike, migration Lambda/CI step. **Deliverable:** transactional DB reachable from Lambda. **AC:** receipt-tx rollback test (TC-DEL) on Aurora; restore drill smoke. **Cx:** L · **Owner:** DB+INFRA · **Testing:** TC-AWS-06.
### T-AWS-05 S3 buckets, KMS SSE, presign service, lifecycle + access logs
- **Req:** FR-AWS-002. **AWS:** S3, KMS, Lambda presign, EventBridge notifications. **Dep:** T-AWS-01. **Desc:** §29 layout buckets/prefix policies, block-public-access, audio lifecycle, completion validator Lambda. **Deliverable:** secure photo/audio upload path. **AC:** cross-shop presign denied; public URL impossible. **Cx:** M · **Owner:** INFRA+BE · **Testing:** TC-AWS-02.
### T-AWS-06 API Gateway + WAF + Lambda chassis (layers, IAM per function)
- **Req:** FR-AWS-012, SDD §9. **AWS:** API GW, WAF, Lambda+layers, IAM, X-Ray agent config. **Dep:** T-AWS-03/04. **Desc:** stage/throttle/validation models, shared layers (authz/idempotency/tx/outbox), per-function roles scaffold. **Deliverable:** one vertical endpoint live end-to-end (e.g. `GET /me`). **AC:** TC-AWS-01/02 (authz + throttle/WAF smoke). **Cx:** L · **Owner:** BE+INFRA · **Testing:** TC-AWS-01/02.
### T-AWS-07 Amplify admin hosting + console pipeline
- **Req:** FR-ADM-*, OD-27. **AWS:** Amplify Hosting. **Dep:** T-014, T-AWS-06. **Desc:** branch-connected admin SPA, env config injection (API URL/pool ids), custom domain optional. **Deliverable:** hosted admin console. **AC:** non-admin pool rejected at API. **Cx:** S · **Owner:** FE+INFRA · **Testing:** E2E UC-08.
### T-AWS-08 EventBridge bus + Scheduler + SQS queues/DLQs + outbox publisher
- **Req:** FR-AWS-006/008/009/011, FR-NOT-*. **AWS:** EventBridge, Scheduler, SQS+DLQ, Lambda. **Dep:** T-AWS-06. **Desc:** §29 catalogue wiring, sweep schedules, dispatcher consumer scaffold. **Deliverable:** events flow bus→SQS→Lambda→SNS/inbox. **AC:** replay×3 dedupe (TC-XCU); DLQ alarm on poison test msg. **Cx:** L · **Owner:** BE+INFRA · **Testing:** TC-AWS-03.
### T-AWS-09 Transcribe integration + Tamil/English language validation (with T-060)
- **Req:** FR-AWS-004, FR-VOI-002. **AWS:** Transcribe (batch; streaming only if validated), S3, SQS. **Dep:** T-AWS-02/05/08, T-060. **Desc:** job submit/poll/complete handling, `ta-IN`/`en-IN` golden-set scoring, hybrid offline-draft contract with app. **Deliverable:** transcript→draft pipeline or documented fallback ruling. **AC:** TC-VOI goldens in validated languages. **Cx:** L · **Owner:** AI/ML+BE · **Testing:** TC-AWS-04.
### T-AWS-10 Textract integration + language routing + alt-OCR/human fallback (with T-070)
- **Req:** FR-AWS-003, FR-INV-002/006. **AWS:** Textract, S3, SFN (T-AWS-11), Secrets (alt-OCR key). **Dep:** T-AWS-02/05, T-070. **Desc:** AnalyzeDocument adapter (English printed), classify-route, alt-OCR adapter contract, human-transcription task-token flow. **Deliverable:** SFN OCR branches producing review batches. **AC:** TC-OCR goldens per route. **Cx:** L · **Owner:** AI/ML+BE · **Testing:** TC-AWS-04.
### T-AWS-11 Step Functions: RegisterOcrWorkflow + OrderOrchestration
- **Req:** FR-AWS-003/009. **AWS:** Step Functions, Lambda states, EventBridge Scheduler expiry. **Dep:** T-AWS-08/10; order states need T-110 logic. **Desc:** §29 definitions (retries/timeouts/Catch, callback waits, per-load loop), SFN↔Aurora sync checker. **Deliverable:** durable OCR + order executions matching Aurora histories. **AC:** kill-Lambda-mid-stage retry test; divergence checker alarm test. **Cx:** L · **Owner:** BE · **Testing:** TC-AWS-03/05.
### T-AWS-12 SNS topics + push dispatch (endpoint strategy decision)
- **Req:** FR-AWS-006/011, FR-NOT-002. **AWS:** SNS (platform endpoints vs Lambda→FCM/APNs adapter — decide by device-token spike). **Dep:** T-AWS-08. **Desc:** topic-per-party model, subscription management Lambdas, dispatcher retry/backoff. **Deliverable:** push hints with inbox truth. **AC:** device receives low-stock/payment/bid pushes; SNS-down still inboxes. **Cx:** M · **Owner:** BE+FE · **Testing:** TC-AWS-03.
### T-AWS-13 IAM least-privilege audit + KMS/Secrets hardening
- **Req:** FR-AWS-012, NFR-AWS-05. **AWS:** IAM, KMS, Secrets Manager. **Dep:** T-AWS-04…12. **Desc:** per-function policy review (no wildcards), key policies/rotation, secret refs scan. **Deliverable:** hardened roles. **AC:** cross-resource deny tests pass. **Cx:** M · **Owner:** INFRA · **Testing:** TC-AWS-02.
### T-AWS-14 Location Service geocoding integration
- **Req:** FR-AWS-007, FR-DIS-001/002. **AWS:** Location Service (VerifyPlace/SearchPlace-class APIs per T-AWS-02). **Dep:** T-AWS-02. **Desc:** write-time geocode Lambda (shop/service area), cache to Aurora, manual-pin fallback UI hook. **Deliverable:** geocoded shops. **AC:** geocode-outage manual path test. **Cx:** S · **Owner:** BE · **Testing:** TC-AWS-04.
### T-AWS-15 CloudWatch dashboards/alarms + X-Ray tracing
- **Req:** FR-AWS-012, NFR-OBS/AWS-01. **AWS:** CloudWatch, X-Ray. **Dep:** T-AWS-06/08. **Desc:** §23 planes 2–3 dashboards, drift/DLQ/lag/5xx/budget alarms, trace sampling config. **Deliverable:** ops visibility. **AC:** game-day alarm verification. **Cx:** M · **Owner:** INFRA · **Testing:** TC-AWS-05.
### T-AWS-16 Cost controls: Budgets, caps, teardown automation
- **Req:** NFR-AWS-02, NFR-COST-01. **AWS:** Budgets, Cost Anomaly Detection-class alarms, Lambda schedulers (dev teardown). **Dep:** T-AWS-01. **Desc:** budgets 50/80/100, per-shop AI caps in Aurora config, dev auto-teardown, month-1 staging meter review → OD-26 envelope. **Deliverable:** cost guardrails live. **AC:** caps block overage gracefully (manual fallback). **Cx:** S · **Owner:** INFRA · **Testing:** TC-AWS-05.
### T-AWS-17 Bedrock optional-assist wiring (flag-gated, default OFF)
- **Req:** FR-AWS-005, OD-25. **AWS:** Bedrock, Lambda resolver hook, CloudWatch invocation logging. **Dep:** T-AWS-02 + privacy review. **Desc:** rank/explain candidates API-behind-flag; PII-minimised prompts; kill-switch. **Deliverable:** assist that can be enabled in demo. **AC:** flag-off identical behaviour test. **Cx:** M · **Owner:** AI/ML · **Testing:** TC-AWS-04 (both flag states).
### T-AWS-18 AWS integration & failure test suite + demo rehearsal hooks
- **Req:** FR-AWS-001…012. **AWS:** all above (staging). **Dep:** T-AWS-03…17. **Desc:** TC-AWS-01…06 (below), demo scenarios 1–4 (`AWS_UTILIZATION_MATRIX.md`) automated where feasible + manual rehearsal script. **Deliverable:** evaluator-demonstrable staging. **AC:** all TC-AWS pass or waived-with-fallback evidence. **Cx:** M · **Owner:** QA+INFRA · **Testing:** this task.

**AWS test catalogue (add to §16):** TC-AWS-01 fresh CDK deploy + API smoke · TC-AWS-02 Cognito/IAM/S3/WAF negatives (cross-shop presign, suspended user, wildcard-role audit) · TC-AWS-03 EventBridge/SQS/SFN reliability (poison→DLQ alarm, SFN kill-retry, deadline Scheduler+lazy race, replay dedupe) · TC-AWS-04 AI/language gates (Transcribe ta/en goldens per mode, Textract-EN vs Tamil-fallback routing, Bedrock on/off parity, Location outage manual path) · TC-AWS-05 scale/cost (Aurora cold-start + load, budget/cap triggers, dashboard/alarm game-day) · TC-AWS-06 backup/restore drill + PITR point recovery of ledger.
**Minimum demonstrable AWS architecture (walk-away demo):** T-AWS-01…06 + 08 + 11(OCR workflow; order SFN may lag to T-110) + 15/16 alarms/budgets, running Scenarios 1+2 of the matrix (Cognito→API GW→Lambda→S3→SFN/Textract-or-fallback→Aurora) — everything else deepens Scenario 3/4 coverage.

