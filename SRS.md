# Software Requirements Specification (SRS)
## Festive Retail Operations & Nearby Supplier Procurement Platform (K-Assist)

| Field | Value |
|---|---|
| Document ID | KASSIST-SRS-001 |
| Version | 1.0 |
| Status | Baseline for design and implementation |
| Alignment | ISO/IEC/IEEE 29148 concepts (stakeholder needs, requirements, validation) |
| Revision | v1.2 (T-AWS-03 revision) on v1.1 AWS-centric revision: AWS is the mandatory execution backbone (FR-AWS-001…012, NFR-AWS-* in §12). **v1.2 changes:** the Admin login/Cognito Admin pool is removed (single Business pool, mobile OTP only); business verification is **automatic** (FR-ONB-005: GSTIN registry lookup or photo+name+location, flagged `Requires Review` otherwise — no administrator queue). All other v1.1/v1.0 business requirements are preserved; AWS wording identifies the implementation service, never replacing the capability requirement. Companion: `AWS_UTILIZATION_MATRIX.md` |
| Companion documents | `SYSTEM_DESIGN.md` (KASSIST-SDD-001), `IMPLEMENTATION_TASKS.md` (KASSIST-TASKS-001), `DOCUMENTATION_COVERAGE_AUDIT.md` |
| Primary context | Local kirana/grocery retailers and nearby wholesalers/suppliers, Tamil Nadu towns/cities, festive/winter peaks (Christmas, New Year, Pongal/Thai, other regional festivals) |
| Product positioning | **Integrated retailer–supplier operational ecosystem** — internal retail operations **plus** external procurement marketplace. Not a standalone inventory tracker, generic e-commerce store, supplier directory, billing app, or payment app. |

> **How to read this document.** `Decided` = product requirement from the finalized concept. `Recommendation` = proposed approach, not yet decided. `Open decision (OD)`/`Assumption (A)` = unknown that must be resolved; see §21. Requirement IDs, module names, entity names and status values in this SRS are normative for the SDD and Tasks document.

---

## 1. Introduction

### 1.1 Purpose
This SRS defines *what* the system shall do, for whom, under which business rules and constraints, and how fulfilment will be verified. It is the contract between product stakeholders and the development team. The SDD defines *how*; the Tasks document defines *how to build and validate in sequence*.

### 1.2 Scope
**In scope (full vision):** mobile-first onboarding and business verification; centralized product catalogue with many-to-one aliases, brands/variants/pack sizes and photographs; three-channel inventory (voice sales deduction, manual/OCR purchase addition, verified-delivery receipt addition) over a timestamped ledger; low-stock detection and replenishment; nearby supplier discovery; time-boxed competitive bidding with comparison cards and partial-availability handling; order management and cancellation; multi-load/partial delivery with retailer-verified receipts and discrepancy reporting; cash/UPI settlement ledger with outstanding balances (no payment gateway in MVP); two-way reviews/reputation; inventory corrections/audit and physical reconciliation; shelf/rack location and staff assistance; notifications; role-based authorization and privacy.

**Out of scope for MVP:** integrated payment gateway; continuous ambient audio capture; speaker diarization (unless separately implemented and tested); guaranteed demand forecasting; silent auto-insertion of uncertain OCR/voice results; automated GST/legal-identity proofing (no external API is assumed available).

### 1.3 Product vision and objectives
Help retailers anticipate stock depletion and procure from reliable nearby suppliers at competitive prices during festive demand, without slowing handwritten billing. Objectives: (O1) keep inventory accurate with minimal busy-hour effort; (O2) surface low stock early enough for preventive replenishment; (O3) make price/quantity/delivery/reliability comparable in one place; (O4) record *actually received* quantities and *actually settled* amounts so both parties share one trustable history. The platform remains useful outside festive periods; festive surge is the demonstrating scenario, not a seasonal-only mode.

---

## 2. Definitions, abbreviations and terminology

| Term | Definition (normative) |
|---|---|
| Retailer / Shopkeeper | Owner/operator of a retail shop; primary user. Owns a `Shop` and its `Inventory`. |
| Supplier / Wholesaler | Verified (or pending-verification) business supplying goods to retailers within a serviceable area. |
| Store Staff | Person authorized by a retailer for a defined permission subset (search, location, limited inventory help). |
| Platform Administrator (**removed actor**, v1.2) | Former operator class for verification/catalogue/reports. No Admin Cognito pool or login exists any more; operations tooling is an unauthenticated local demo console (§3.2, FR-ADM-* revision notes). Verification is automatic (FR-ONB-005). |
| Delivery Personnel | Optional external actor acting on an authorized order/delivery only (Module 7). Not a mandatory platform account class in MVP unless OD-08 resolves otherwise. |
| Canonical Product | Central catalogue product identity independent of language/spelling (e.g. Toor Dal). One canonical product has many `ProductAlias` rows. |
| Product Variant / SKU | Distinguishable sellable unit: canonical product + brand + variant/type + pack size + unit of measurement + category. Variants are never merged on name similarity alone. |
| Alias | Alternative name/spelling/abbreviation/regional form resolving to one canonical product (and, where resolvable, one variant). Example: `Thuvaram Paruppu`, `Thuvaram`, `Thu. Parupu` → Toor Dal. |
| Inventory | Retailer's current available quantity per variant at a shop, derived from the ledger (see equation, §10.3). |
| Inventory Movement | Immutable timestamped ledger entry (opening, sale, purchase, verified receipt, adjustment, reversal). |
| Procurement Request | Retailer's request for product(s)/variant(s), quantity, delivery preference and location/service area. |
| Bidding Round | Time-boxed window on a request during which eligible suppliers may submit `SupplierBid`s. |
| Bid Comparison Card | Per-bid summary shown to the retailer after/within the rules of §10.5 (supplier, rating, availability vs requested, unit/total price, estimated margin, delivery estimate, fulfilment record; unavailable brands/variants stated explicitly). |
| Order | Commercial commitment created when a retailer selects a bid; freezes selected terms (BR-09). |
| Delivery / Delivery Receipt | A `Delivery` is a dispatched load; a `DeliveryReceipt` is the retailer's verified received quantity for that load. Only receipts move stock. |
| Discrepancy | Linked record of missing/damaged/incorrect quantity (allegation until resolved; never auto-treated as proven violation, BR-14). |
| Payment Transaction | Recorded cash/UPI/other settlement against an order; requires separate acknowledgement state (BR-06). |
| Outstanding Balance | Derived `Payable − AcknowledgedPayments` under the settlement rule in §10.8 (never hand-edited). |
| Verification Status | `Verified` or `Requires Review` (flagged) written by automatic evaluation (FR-ONB-005); `Pending`/`Rejected` remain in the DB enum for legacy/schema compatibility only — no actor sets them in the current model. Distinct from OTP mobile proof. |

Status vocabularies for Order, Delivery, Payment, Bid, Request, Discrepancy, Review are defined once in §14 and reused verbatim in the SDD.

## 3. Stakeholders, user classes and characteristics

### 3.1 Primary
- **Retailer/Shopkeeper (mandatory).** Digital literacy varies; busy-hour, low-step workflows; handwritten registers and cash are normal. Needs: shop setup, catalogue/inventory, no-billing-disruption sales capture, low-stock signals, requests/bids/orders, receipt confirmation, payments/outstanding, supplier review.
- **Supplier/Wholesaler (mandatory).** Needs: business registration/verification, product/quantity availability, in-area requests, bids (price, quantity, delivery estimate), accept/reject, dispatch and partial-delivery updates, payment/outstanding tracking, reputation building from fulfilment record.

### 3.2 Secondary
- **Store Staff / Temporary Workers (mandatory actor, retailer-authorized).** Location search by name/alias/brand/category; stock visibility and limited updates only where authorized.
- **Operations console (no login; local demo only).** Unauthenticated demo shell surfacing flagged verifications, catalogue proposals, review reports and discrepancy escalations. It is **not** a production principal and must not be deployed publicly until a production authorization model is decided (OD-28). Shop verification itself is automatic (FR-ONB-005).
- **Delivery Personnel (optional/external).** Order-scoped delivery info and status updates only when explicitly authorized for that order. See OD-08.

### 3.3 User-class characteristics
Limited digital literacy and Tamil/English code-mixing are expected; interfaces must minimize steps during rush, work on commonly available smartphones, and tolerate inconsistent networks (§12, §17). No class is assumed GST-registered, digitally billed, or continuously connected.

## 4. Existing operational context and pain-point → requirement mapping

Current practice: handwritten bills/registers; verbal announcement of items+quantities while billing; phone-based supplier negotiation; cash/UPI settlement outside any shared record; staff asking the owner for shelf locations.

| Pain point (§2 of concept) | IDs | Requirement(s) |
|---|---|---|
| A1–A3 No digital billing; handwritten registers; manual entry burden | P-A1 | FR-INV-001/002 (register-photo init), FR-VOI-001…008, FR-INV-005/006 (manual/OCR purchase) |
| A4 Photographing every bill impractical at rush | P-A2 | FR-VOI-001 (explicit push-to-talk, not per-bill photos) |
| A5 Staff don't know names/variants/quantities | P-A3 | FR-CAT-002/003 (aliases+variant identity), FR-LOC-001…004 |
| A6 Depletion discovered only on customer request | P-A4 | FR-LOW-001…005 |
| A7 Regional names/abbreviations hinder identification | P-A5 | FR-CAT-002, FR-VOI-004, FR-INV-003 |
| A8 Inconsistent records → inaccurate inventory | P-A6 | FR-INV-001 (ledger equation), FR-INV-008/009/010 (corrections/reconciliation), BR-01…03 |
| B1–B3 Festive surge, urgent replenishment, emergency overpaying | P-B1 | FR-LOW-004/005 (preventive + emergency), FR-BID-001…010 |
| B4–B5 Finding suppliers / stock visibility is slow | P-B2 | FR-DIS-001…004, FR-BID-003 (quantity available) |
| B6–B7 Fragmented negotiation; hard price/delivery/reliability comparison | P-B3 | FR-BID-004…008 (bid cards, margin definitions) |
| B8 Stockouts, delays, incomplete orders → lost sales | P-B4 | FR-ORD-001…008, FR-DEL-001…010 |
| C1–C4 Staff location knowledge; owner bottleneck at rush | P-C1 | FR-LOC-001…005 |
| D1–D3 Short/damaged/wrong/multi-load deliveries, disputes | P-D1 | FR-DEL-003…010 (receipts, discrepancies, photos) |
| D4–D5 Cash/UPI outside app; no shared balance/history | P-D2 | FR-PAY-001…008 |
| D6 Trust via transaction history/reputation | P-D3 | FR-REV-001…006, FR-PAY-006, FR-DEL-009 |

## 5. Assumptions, dependencies and constraints

**Assumptions** (impact stated; each maps to §21): A-01 MVP smartphone (Android-first *recommendation*, OD-01) with microphone/camera permissions; A-02 OTP provider and push/SMS notification channels exist or are procured (OD-02); A-03 speech-to-text and OCR are *candidates to validate* for Tamil/English handwriting/speech, not assumed accurate (OD-03/OD-04); A-04 suppliers honestly declare available quantity in bids, enforced only by deadline/freeze/reputation rules; A-05 festive catalogue seed covers common grocery items first (OD-05).

**Dependencies:** catalogue/alias service before voice/OCR resolution; inventory ledger before low-stock; request/bid before order; receipt ledger before stock-from-delivery and before discrepancy/reputation grounding; payment ledger before outstanding/reputation.

**Constraints:** do not assume digital billing, GST registration, continuous connectivity, or offline Tamil STT/OCR; minimize busy-hour steps; support cash settlement; data quality (aliases, photos, supplier quantities) is a first-class risk (§18, SDD §27).

## 6. How to read functional requirements
Each FR states: **Actor · Preconditions · Trigger · Behaviour · Alternate/exceptions · Priority · Acceptance criteria (AC)**. Priority: `Must` (MVP-blocking), `Should` (MVP-complete or fast-follow), `Could` (staged enhancement). ACs are testable; vague quality words are moved to NFRs with proposed targets (§12).

---

## 7. Functional requirements — Module 1: Onboarding & business verification (FR-ONB)

### FR-ONB-001 Language selection and mobile OTP login
- **Actor:** Retailer or Supplier (prospective user). **Pre:** none. **Trigger:** app first launch / login.
- **Behaviour:** user selects preferred language (Tamil/English at minimum), enters mobile number, receives and enters OTP; success creates/authenticates the `User` session. OTP proves *mobile access only* (BR-11).
- **Alternate:** OTP failure/expiry → resend with rate limiting and clear error; no business claim is inferred. **Priority:** Must.
- **AC:** valid OTP logs in  selected language; expired/wrong OTP is rejected without creating a business profile; repeated attempts are throttled (NFR-SEC).

### FR-ONB-002 Account type and business category
- **Actor:** authenticated prospective user. **Pre:** FR-ONB-001 done. **Trigger:** onboarding step.
- **Behaviour:** user selects account type (`Retailer`|`Supplier`) and shop/business category (`Grocery`|`Pharmacy`|`Others`). Category is stored on the shop/business profile and constrains catalogue visibility and verification handling. **Pharmacy is not assumed equivalent to grocery** (BR-15, OD-06).
- **Alternate:** changing type/category after verification re-runs automatic evaluation (FR-ONB-005) — outcome `Verified` or flagged `Requires Review`. **Priority:** Must.
- **AC:** profile records type+category; pharmacy accounts are flagged with the BR-15 regulatory-gate reason until OD-06 is resolved; downstream catalogue/requests respect category.

### FR-ONB-003 GSTIN-or-alternative verification submission
- **Actor:** Retailer/Supplier. **Pre:** FR-ONB-001/002 (mobile OTP + shop name/category/location entered). **Trigger:** verification step.
- **Behaviour:** user submits GSTIN *or* proceeds with no GSTIN using photo+name+location — GSTIN is **not mandatory** for non-GST businesses. A provided GSTIN is format-checked, then checked automatically by FR-ONB-005 against the GSTIN registry (`gstin_registry`: TEST_SEED rows in dev/test; production GSTN/GSP port per FR-ONB-009). No GSTIN → the photo route is evaluated. There is no `Pending` waiting state and no human queue: submission triggers automatic evaluation and its result is written immediately.
- **Alternate:** malformed GSTIN → inline validation, that field only (user may fix it or clear it and use the photo route); missing GSTIN → photo route remains available. **Priority:** Must.
- **AC:** a non-GST shop can complete submission via photo+name+location; GSTIN format errors are caught before submit; the resulting verification status is visibly distinct from OTP success.

### FR-ONB-004 Shop photograph, details and location capture
- **Actor:** Retailer/Supplier. **Pre:** FR-ONB-002/003 started. **Trigger:** shop-setup step.
- **Behaviour:** user uploads a physical-shop photograph, enters shop/business details (name, address, contact) and sets location/service area with explicit consent. Photographs stored with retention/access rules (§16). Shop name + location are collected at the shop-details step (FR-ONB-002); the photo at this step completes the non-GSTIN verification inputs (BR-11).
- **Alternate:** camera unavailable → gallery upload; location denied → manual address/pin entry with reduced discovery radius flagged. **Priority:** Must.
- **AC:** shop photo + details + location (or flagged manual fallback) persist; with no GSTIN, photo+name+location together are sufficient inputs for automatic `Verified` (FR-ONB-005) — the photo alone never substitutes for OTP proof.

### FR-ONB-005 Verification lifecycle (automatic; no administrator)
- **Actor:** System (verification service in Lambda; actor recorded as `System`). **Pre:** FR-ONB-001…004 inputs exist. **Trigger:** submission, resubmission, or identity-field profile edit (FR-ONB-007).
- **Behaviour:** evaluation is synchronous and rule-based, writing `business_verifications(status, verification_method, flag_reasons[])` + history row (actor `System`) + applicant notification (FR-NOT-003): **(a)** Pharmacy category → flagged `Requires Review`, method `REGULATORY_GATE`, reason `pharmacy_regulatory_gate` (BR-15); **(b)** GSTIN provided → method `GSTIN_DB`: format invalid → flagged (`gstin_format_invalid`); found + `Active` in `gstin_registry` → `Verified` (`gstin_found_in_test_registry` in test-seed mode); not found → flagged (`gstin_not_in_test_registry`); **(c)** no GSTIN → method `PHOTO_NAME_LOCATION`: photo + shop name + location all present → `Verified` (`photo_name_location_complete`); any missing → flagged with `missing_shop_photo`/`missing_shop_name`/`missing_location` reasons. Production matching refinements (GSTIN status/name match, photo board OCR, geocode/duplicate checks) are FR-ONB-009. Only `Verified` businesses transact fully (BR-12); flagged businesses may prepare catalogue/inventory, cannot publish/bid/order/acknowledge payments, and resubmit after correction (re-evaluation overwrites current status, history preserved).
- **Alternate:** provider/registry unavailable → flagged with an availability reason and retry affordance — never auto-`Verified` on outage, never a silent bypass; `Rejected` is not written by the current model (flagged is the failure state). **Priority:** Must.
- **AC:** GSTIN-in-registry and complete photo trio each yield `Verified` with no human action; not-found GSTIN and missing-photo submissions yield flagged `Requires Review` with reasons shown to the applicant; every evaluation is timestamped with actor `System` + method + reasons (audit); a flagged/unverified supplier cannot submit a winning bid/order (negative tests).

### FR-ONB-006 Store staff invitation and shop membership
- **Actor:** Retailer (shop owner). **Pre:** retailer shop exists. **Trigger:** owner invites staff by mobile number.
- **Behaviour:** creates a `ShopMembership` (staff role) scoped to that shop only, with owner-chosen permissions (location search, stock view, limited inventory help). Staff never gain owner/payment rights by default.
- **Alternate:** duplicate invite → idempotent (no duplicate membership). **Priority:** Should (Must for Module 10 demo).
- **AC:** invited staff can sign in only into that shop's authorized scope; removing membership immediately revokes access.

### FR-ONB-007 Profile and business-detail maintenance
- **Actor:** Retailer/Supplier owner. **Pre:** account exists. **Trigger:** user edits profile.
- **Behaviour:** business name, contact, service area, delivery preferences and preferred language can be updated; changes to identity fields (shop name, address/location, category, GSTIN) re-run automatic evaluation (FR-ONB-005) with the stored photo/GSTIN on file.
- **Priority:** Should. **AC:** identity-field edit is audited and immediately re-evaluated (`Verified` stays `Verified` only if the rules still pass, else flagged with reasons); non-identity edits apply immediately.

### FR-ONB-008 Registration submission completion
- **Actor:** Retailer/Supplier. **Pre:** FR-ONB-001…004 complete. **Trigger:** user taps submit ("Verify automatically").
- **Behaviour:** system creates/updates the `Shop`/supplier profile, runs automatic evaluation (FR-ONB-005), shows the result with method/reasons and next steps, and notifies the applicant (FR-NOT-003). `Verified` → the shop starts using K-Assist (inventory, purchasing, orders and other permitted features per account type); flagged → stays in onboarding to correct details and resubmit (catalogue/inventory preparation remains possible per BR-12).
- **Priority:** Must. **AC:** verified account proceeds into the app in the same session; flagged account is blocked from winning bids/orders until a resubmission evaluates `Verified`.

### FR-ONB-009 Production verification integrations (GSTIN + non-GSTIN)
- **Actor:** System (verification ports). **Pre:** FR-ONB-005 evaluation exists (test-registry mode). **Trigger:** production enablement (staged; test-seed mode remains the dev/test default).
- **Behaviour — GSTIN route:** a `GstinVerificationPort` performs a live GSTIN lookup via GSTN through a licensed GSP/API provider (GSTIN/API access is not available directly; provider onboarding/KYC is a procurement task): returns registration status (`Active`/`Cancelled`/not-found), legal name, trade name, registration date and principal place of business. Results are cached in `gstin_registry` (`source=GSTN|GSP`, `fetched_at`, TTL refresh; PAN never stored in plain text). Production matching: GSTIN found + `Active` + entered shop name matches registry trade/legal name (normalised comparison) → `Verified`; not found (`gstin_not_found`), cancelled (`gstin_cancelled`), name mismatch (`gstin_name_mismatch`), or provider unavailable (`gstin_provider_unavailable`, retryable) → flagged. GSTIN check-digit/format validation precedes lookup. Provider credentials live in Secrets Manager; lookup volume/cost is capped (NFR-COST-01).
- **Behaviour — non-GSTIN route:** the same three inputs (photo, name, location) gain machine checks, no new documents required: presigned S3 upload with type/size scan (FR-AWS-002); OCR of the shop-board name in the photo vs entered name (Textract where supported, else the FR-AWS-003 alt-OCR port) — mismatch → `shop_board_name_mismatch`; EXIF GPS (when present and consented) vs entered/geocoded location distance — gross mismatch → `location_mismatch` (missing EXIF is not fatal; geocoded address is the location of record); photo perceptual-hash + mobile/address duplicate detection — duplicate → `duplicate_shop_suspected`; unusable image → `photo_unusable`. All pass → `Verified` (`PHOTO_NAME_LOCATION`); any failure → flagged with reasons. Checks run async after upload where needed, but the shop is not `Verified` until they pass (flagged-pending-checks surfaces as flagged with the running reason, never silently verified).
- **Alternate:** any port outage → flagged with availability reason + retry; users may correct/resubmit or switch routes (add GSTIN / add photo). No bypass path exists.
- **Priority:** Should (production hardening; port contracts + test-seed mode are the MVP Must). **AC:** port contracts are adapter-swappable (test registry = fake adapter); GSTIN cancelled/name-mismatch fixtures flag correctly; board-name OCR mismatch fixture flags; provider-down fixture flags without verifying; every production evaluation records method, reasons, provider/source and timestamps.

---

## 8. Functional requirements — Module 2: Catalogue & inventory setup (FR-CAT, FR-INV init)

### FR-CAT-001 Canonical product catalogue
- **Actor:** Operator via seed/migration or ops-console demo (creates; no Admin login), all users (read). **Pre:** seed/migration applied. **Trigger:** catalogue curation.
- **Behaviour:** system maintains canonical products language-independently (canonical ID, category, unit, status) separate from display names. MVP seed = common festive grocery items (OD-05).
- **Priority:** Must. **AC:** two languages display the same canonical ID/product; deactivated products are excluded from new resolution but retained historically.

### FR-CAT-002 Many-to-one alias mapping
- **Actor:** Operator (curates in ops-console demo), system (suggests from user corrections). **Pre:** canonical product exists. **Trigger:** alias added/confirmed.
- **Behaviour:** many aliases (name variants, spellings, abbreviations, Tamil/English regional forms, transliterations) map to one canonical product; each alias records language/script, normalized form, source and status. Example normative: `Thuvaram Paruppu|Thuvaram|Toor Dal|Thu. Parupu → Toor Dal`.
- **Alternate:** conflicting alias claim (alias pointing to two incompatibles) → `Requires Review`, never silently rebound. **Priority:** Must.
- **AC:** resolving any listed Toor Dal alias returns Toor Dal; an alias cannot simultaneously resolve to two different variants (BR-08).

### FR-CAT-003 Variant/SKU identity separation
- **Actor:** Operator/Retailer (proposes), system (enforces). **Pre:** canonical product exists. **Trigger:** variant creation or resolution.
- **Behaviour:** a sellable `ProductVariant`/SKU = canonical product + brand + variant/type + pack size + unit of measurement + category. Matching considers **all** identity fields; 500 g vs 1 kg (and different brands) remain distinct even with similar names.
- **Alternate:** insufficient identity in input (e.g. voice says "atta" with no brand/size) → candidate list for confirmation, never a guessed merge. **Priority:** Must.
- **AC:** 500 g and 1 kg Aashirvaad Atta resolve to different SKUs; unbranded mention yields disambiguation, not silent selection.

### FR-CAT-004 Product photographs
- **Actor:** Operator/Retailer/Supplier contributor. **Pre:** product/variant exists. **Trigger:** image upload.
- **Behaviour:** each product/variant may carry photographs for visual identification; images are moderated (FR-ADM-002), stored with ownership/licence metadata, and shown in search/resolution confirmation.
- **Priority:** Must (at least seed imagery for MVP catalogue). **AC:** confirmed-but-unmoderated images are not publicly shown as canonical; takedown hides the image without deleting audit history.

### FR-CAT-005 Retailer selling-price configuration (margin basis)
- **Actor:** Retailer. **Pre:** variant in retailer's catalogue. **Trigger:** retailer sets price.
- **Behaviour:** retailer records configured selling price per variant at their shop; this is the *only* basis for bid-card estimated margin (FR-BID-006). Absent price → margin shown as "not configured", never invented.
- **Priority:** Must. **AC:** margin on a bid card recomputes only from this retailer's configured price; other retailers' prices never leak into the card.

### FR-CAT-006 Catalogue search (text/alias/photo-assisted)
- **Actor:** Retailer, Supplier, Staff. **Pre:** authenticated + authorized scope. **Trigger:** search query.
- **Behaviour:** search matches canonical name, aliases, brand, category and (where enabled) photo similarity; results show variant identity + photo and state ambiguity explicitly.
- **Priority:** Must. **AC:** Tamil alias search finds the canonical product; results distinguish variants by brand/size.

### FR-CAT-007 User-proposed product/alias requests
- **Actor:** Retailer/Supplier. **Pre:** term not resolvable. **Trigger:** user submits new product/alias.
- **Behaviour:** proposal enters admin moderation queue with evidence photo; retailer may use a *shop-local provisional* item while awaiting approval (clearly labelled), so onboarding is never blocked — but provisional items cannot be bid upon until mapped to a canonical variant (BR-08).
- **Priority:** Should. **AC:** provisional items are visibly non-canonical; promotion preserves history and re-points aliases.

### FR-INV-001 Timestamped inventory ledger & equation
- **Actor:** System (all writers). **Pre:** shop+variant exist. **Trigger:** any stock-affecting confirmed event.
- **Behaviour:** `Available Stock = Opening Stock + Verified Purchases/Receipts − Recorded Sales − Adjustments` (§10.3). Every change is an immutable `InventoryMovement` (shop, variant, delta, type, source ref, actor, timestamp, idempotency key) applied atomically; current stock is a derived/cached projection reconcilable from movements (BR-01…03, BR-07).
- **Alternate:** projection drift detected → rebuild from ledger and alert (NFR-REL). **Priority:** Must.
- **AC:** replaying movements reproduces available stock exactly; no stock change exists without a movement row.

### FR-INV-002 Inventory initialization from handwritten stock register photo
- **Actor:** Retailer. **Pre:** shop ready; catalogue available. **Trigger:** retailer photographs register.
- **Behaviour:** OCR extracts name+quantity lines → alias/variant resolution (FR-CAT-002/003) → **review screen** per line (match, confidence, quantity) → retailer confirms/edits/discards → only confirmed lines create Opening movements. Uncertain results are **never silently inserted** (BR-04).
- **Alternate:** illegible line → flagged `Needs review` with photo crop shown; duplicate line → merged only after explicit retailer confirmation. **Priority:** Must (manual-entry fallback is the MVP-safe path; OCR quality per OD-04).
- **AC:** no movement is created before confirmation; a low-confidence line cannot be bulk-confirmed without per-line review; confirmed init matches reviewed quantities exactly.

### FR-INV-003 Manual inventory initialization / add-product
- **Actor:** Retailer/authorized Staff. **Pre:** catalogue variant resolvable. **Trigger:** manual add.
- **Behaviour:** retailer searches (alias-aware), picks exact variant, enters opening quantity (and selling price optionally, FR-CAT-005), confirms → Opening/Purchase movement with source `ManualInit`.
- **Priority:** Must. **AC:** manual init works with OCR disabled; wrong-variant selection is preventable via variant-distinct picker (FR-CAT-003).

### FR-INV-004 Shelf/rack location assignment at setup
- **Actor:** Retailer. **Pre:** variant in shop inventory. **Trigger:** retailer sets location.
- **Behaviour:** retailer records/updates rack/shelf location text per variant (see FR-LOC-001); assignment is editable anytime and audited.
- **Priority:** Should. **AC:** location saved per variant is returned by staff search (FR-LOC-003).

---

## 9. Functional requirements — Module 3 (three-channel inventory), Module 4 (low-stock), Module 5 discovery (FR-VOI, FR-INV, FR-LOW, FR-DIS)

### FR-VOI-001 Explicit voice-capture activation (push-to-talk)
- **Actor:** Retailer/authorized Staff. **Pre:** microphone permission granted; shop session active. **Trigger:** user activates dedicated voice-capture mode / push-to-talk button.
- **Behaviour:** capture starts **only** on explicit activation, shows recording state, and stops on release/timeout. No continuous/ambient capture of customer conversations (BR-05).
- **Alternate:** permission denied → guided permission flow + manual-entry fallback; capture timeout → partial transcript presented for review, never auto-committed. **Priority:** Must.
- **AC:** no audio is captured before activation; indicator is visible throughout capture; denied-permission path still allows manual deduction.

### FR-VOI-002 Speech-to-text with quantity extraction
- **Actor:** System. **Pre:** FR-VOI-001 active. **Trigger:** speech utterance(s) during a sale (e.g. "Two packets of Aashirvaad Atta", "One litre sunflower oil", "Three soaps").
- **Behaviour:** STT produces transcript(s); parser extracts (spoken name, quantity, unit/pack hints, brand/size hints where spoken). Tamil/English/code-mixed input handled where the selected engine is validated to support it (NO assumption of offline support, OD-03).
- **Alternate:** unintelligible/noise → prompt to repeat or type; empty transcript → no movement. **Priority:** Must.
- **AC:** spoken quantities in test utterances are extracted as structured (name, qty, unit-hint) fields; noise-only input creates no sale draft.

### FR-VOI-003 Voice sale draft creation
- **Actor:** System. **Pre:** FR-VOI-002 yields ≥1 parsed item. **Trigger:** utterance end / user stops capture.
- **Behaviour:** creates a `VoiceSaleDraft` (uncommitted) listing parsed items with raw transcript retained. Nothing deducts stock at this stage (BR-04 analogue).
- **Priority:** Must. **AC:** draft is inspectable/editable before any deduction; discarding a draft leaves stock unchanged.

### FR-VOI-004 Alias/variant resolution of spoken names
- **Actor:** System. **Pre:** draft items exist. **Trigger:** resolution step.
- **Behaviour:** each spoken name resolves via FR-CAT-002/003 considering brand, variant, pack size, unit, category. Confidence and candidate list computed; low-confidence/ambiguous (including brand/size missing) flagged for confirmation. Aliases never override incompatible brand/variant/pack-size (BR-08).
- **Priority:** Must. **AC:** "Thuvaram Paruppu" resolves to Toor Dal variant candidates; "Aashirvaad Atta 500 g" does not resolve to the 1 kg SKU; ambiguous mentions require selection.

### FR-VOI-005 Confirmation of voice deductions
- **Actor:** Retailer/authorized Staff. **Pre:** resolved draft presented. **Trigger:** user confirms (per-item or reviewed bulk for high-confidence items).
- **Behaviour:** confirmed items (with any edits) create `Sale` movements deducting available stock atomically per item, each with idempotency key (BR-07). Unconfirmed/low-confidence items are excluded until resolved.
- **Alternate:** stock would go negative → warn and require explicit override-with-reason or quantity edit (policy OD-09 default: warn, allow recorded sale with negative-stock flag for audit — config decided in SDD §11). **Priority:** Must.
- **AC:** confirmed deduction equals reviewed quantities; double-tap/retry does not double-deduct (same idempotency key); unreviewed low-confidence items never deduct.

### FR-VOI-006 Voice correction and reversal
- **Actor:** Retailer/authorized Staff. **Pre:** deduction committed. **Trigger:** user corrects/reverses from recent-updates flow (FR-INV-008).
- **Behaviour:** correction creates a compensating `Reversal`/`Adjustment` movement referencing the original; original movement is never erased (BR-06 analogue for inventory, §10.9).
- **Priority:** Must. **AC:** reversing a voice sale restores stock by the original quantity and leaves both movements auditable.

### FR-VOI-007 No diarization promise
- **Actor:** System/Product. **Behaviour:** the system shall not claim speaker separation/diarization. Multi-speaker/noisy overlap is treated as recognition uncertainty (FR-VOI-002 alternate) unless a future validated capability is separately specified and tested.
- **Priority:** Must (scope guard). **AC:** no UI/marketing copy promises diarization; overlapping-speech test input yields review prompts, not guessed attribution.

### FR-VOI-008 Voice must not impede billing
- **Actor:** Retailer/Staff (shop workflow). **Behaviour:** capture/confirmation is deferrable — items can be captured as drafts during billing and confirmed immediately after, without blocking the handwritten bill. Drafts expire per OD-09 default (configurable; expiry discards nothing committed).
- **Priority:** Must. **AC:** abandoning confirmation mid-sale leaves bill workflow unaffected and stock unchanged; deferred confirmation within the draft window still commits correctly.

### FR-INV-005 Manual purchase addition
- **Actor:** Retailer/authorized Staff. **Pre:** variant resolvable. **Trigger:** retailer enters purchase later (off-peak).
- **Behaviour:** manual product+quantity (+optional supplier/cost notes) → confirmation → `Purchase` movement. Supports purchases made entirely outside the platform.
- **Priority:** Must. **AC:** off-platform purchase increases stock only after confirmation, with source `ManualPurchase`.

### FR-INV-006 Purchase register/receipt OCR addition
- **Actor:** Retailer. **Pre:** handwritten supplier register/receipt available. **Trigger:** photo upload.
- **Behaviour:** same pipeline as FR-INV-002 (extract → resolve → per-line review → confirm → `Purchase` movements). Never auto-inserts uncertain lines (BR-04).
- **Priority:** Must (flow), Should-advanced (handwriting quality bar per OD-04; MVP may require per-line review of all lines).
- **AC:** confirmed OCR lines match reviewed quantities; uncertain lines block bulk-confirm.

### FR-INV-007 Delivery-receipt stock addition (channel C gate)
- **Actor:** System, triggered only by FR-DEL-005 receipt confirmation. **Pre:** `DeliveryReceipt` confirmed by retailer. **Trigger:** receipt commit.
- **Behaviour:** creates `VerifiedReceipt` movements **only** for retailer-verified received quantities. Order creation, supplier acceptance, or dispatch marking alone add **zero** stock (BR-01).
- **Priority:** Must. **AC:** dispatching 100 units changes stock by 0; confirming receipt of 60 changes stock by exactly 60.

### FR-INV-008 Recent-updates inspection (latest five), edit and reversal
- **Actor:** Retailer/authorized Staff. **Pre:** movements exist for shop. **Trigger:** opening Inventory listing.
- **Behaviour:** listing shows each product's **five most recent updates** (movement type, delta, resulting balance, actor, timestamp, source ref) with drill-down to full history. Authorized user may edit (via compensating movement) or reverse a mistaken entry with a reason; originals preserved (BR-06).
- **Priority:** Must. **AC:** exactly the latest five per product are shown first; reversal restores prior balance and retains both records with reason+actor+timestamp.

### FR-INV-009 Physical stock reconciliation
- **Actor:** Retailer. **Pre:** inventory exists. **Trigger:** retailer starts count/reconciliation.
- **Behaviour:** retailer enters physical counts; system proposes `Adjustment` movements per variance (counted − system), requires per-item/effective confirmation, and records count session. No silent overwrite of balances.
- **Priority:** Should. **AC:** variance of −3 creates a −3 adjustment only after confirmation; ledger replays to the reconciled balance.

### FR-INV-010 Inventory listing & stock visibility
- **Actor:** Retailer/Staff (authorized scope). **Pre:** shop scope resolved. **Trigger:** open inventory.
- **Behaviour:** lists variants with available quantity, low-stock flag (Module 4), selling price (owner scope), shelf location and latest-update peek (FR-INV-008). Staff see only authorized fields.
- **Priority:** Must. **AC:** staff without stock-view permission cannot see quantities; owner sees low-stock flags consistent with FR-LOW-001.

### FR-LOW-001 Configurable low-stock thresholds
- **Actor:** Retailer. **Pre:** variant in inventory. **Trigger:** retailer sets threshold.
- **Behaviour:** per-variant threshold (absolute qty and/or days-of-cover where data exists) set by retailer; sensible category defaults may be suggested but retailer value wins. Zero-threshold (alert at zero) is valid.
- **Priority:** Must. **AC:** lowering/raising threshold immediately reclassifies flags; unset threshold falls back to documented default flagged as default.

### FR-LOW-002 Low-stock detection & prioritized dashboard
- **Actor:** System → Retailer. **Pre:** movements keep balances current. **Trigger:** any movement crossing threshold, plus periodic sweep.
- **Behaviour:** variants at/below threshold flagged `Low`, at zero flagged `Out of Stock`; retailer dashboard prioritizes them (near-empty first) with one-tap path to procurement request (FR-BID-001). Detection is threshold-based, not a forecast claim.
- **Priority:** Must. **AC:** sale bringing stock to threshold raises Low flag same-session; out-of-stock after crossing zero is distinguishable from Low.

### FR-LOW-003 Low-stock / out-of-stock alerts
- **Actor:** System → Retailer (and authorized staff if configured). **Trigger:** crossing into Low/Out-of-stock (edge-triggered, deduped per FR-NOT-004).
- **Behaviour:** notification per §10.2 list. Repeated alerts for the same continuing condition are suppressed until recovery + re-crossing.
- **Priority:** Must. **AC:** one crossing = one alert; continued selling below threshold does not spam alerts.

### FR-LOW-004 Preventive vs emergency replenishment entry points
- **Actor:** Retailer. **Pre:** variant known. **Trigger:** retailer taps "Replenish" from Low (preventive) or Out-of-stock/search (emergency).
- **Behaviour:** both paths open the same procurement-request builder prefilled with variant (and suggested qty = threshold/shortfall basis shown transparently); urgency/preferred delivery time differs (emergency = ASAP flag). No separate hidden workflows.
- **Priority:** Must. **AC:** preventive and emergency entries both create valid requests with correct urgency flag; suggested quantity is editable.

### FR-LOW-005 Demand insights (bounded claim)
- **Actor:** System → Retailer. **Pre:** sufficient movement history (threshold OD-10). **Trigger:** dashboard/insights view.
- **Behaviour:** may show factual recent movement rates (e.g. units sold last 7/30 days) to inform reorder quantity. **Shall not** present ML demand forecasts as accurate predictions without a defined, validated method (BR-13). Any future forecast is a separate specified capability.
- **Priority:** Could (factual rates Should; forecasting deferred). **AC:** insights label their data window and are reproducible from movements; no "predicted demand" copy exists in MVP.

### FR-DIS-001 Nearby eligible-supplier discovery for a request
- **Actor:** System. **Pre:** procurement request drafted/published. **Trigger:** request publication or supplier-side browsing.
- **Behaviour:** eligible suppliers = `Verified`, serviceable-area/location compatible with delivery location, category/product compatible, account active. Eligibility is computed per request-item (variant/category), not globally.
- **Priority:** Must. **AC:** an unverified or out-of-area supplier never sees a request as biddable; an in-area verified grocery supplier does.

### FR-DIS-002 Supplier service-area management
- **Actor:** Supplier. **Pre:** supplier profile. **Trigger:** supplier sets coverage.
- **Behaviour:** supplier defines serviceable area (location + radius and/or named areas — representation per SDD §15, OD-11) and availability; discovery uses this. Changes apply to future requests only.
- **Priority:** Must. **AC:** shrinking service area excludes the supplier from new out-of-area requests immediately; in-flight bids unaffected.

### FR-DIS-003 Retailer-facing supplier discovery/search
- **Actor:** Retailer. **Pre:** retailer authenticated. **Trigger:** retailer searches suppliers by product/category/area.
- **Behaviour:** shows nearby suppliers with category, rating summary (FR-REV-004), fulfilment record and whether they can currently supply a variant — without exposing another retailer's private prices/history.
- **Priority:** Should. **AC:** search respects requester's area/category; private order/payment data of other retailers is never shown.

### FR-DIS-004 Supplier availability declaration
- **Actor:** Supplier. **Pre:** verified supplier. **Trigger:** supplier maintains availability.
- **Behaviour:** supplier declares products/variants they can supply and typical quantities; used for discovery relevance only — the binding quantity is the per-bid available quantity (FR-BID-003). Stale declarations are timestamped ("updated on …").
- **Priority:** Should. **AC:** bid-time quantity overrides stale catalogue availability on the bid card; declaration age is visible to admin.

---

## 10. Functional requirements — Modules 5–10 (FR-BID, FR-ORD, FR-DEL, FR-PAY, FR-REV, FR-LOC/FR-SHR, FR-NOT, FR-ADM)

### FR-BID-001 Procurement request creation
- **Actor:** Retailer (Verified for bidding; draft allowed while Pending). **Pre:** variant(s) resolvable to canonical SKUs. **Trigger:** retailer creates request (from FR-LOW-004, search, or manual).
- **Behaviour:** retailer selects product + brand/variant where applicable, required quantity per item (multi-item requests supported; MVP demo may use single-item but model must be multi-item), preferred delivery time, delivery location/service area and notes/requirements. Retailer sets/accepts the **bidding window** duration (deadline) and the post-selection **supplier acceptance deadline** (defaults per OD-12, retailer-adjustable within platform min/max).
- **Alternate:** provisional (non-canonical) item → blocked from publishing for bids until mapped (FR-CAT-007). **Priority:** Must.
- **AC:** published request shows items, quantities, delivery preference, location area, bid deadline and acceptance deadline unambiguously; provisional items cannot publish.

### FR-BID-002 Request publication & supplier visibility
- **Actor:** System. **Pre:** request complete. **Trigger:** retailer publishes.
- **Behaviour:** request enters `Open for Bids`; eligible suppliers (FR-DIS-001) can view it (retailer identity/location detail minimized until selection — §16); ineligible suppliers cannot view-as-biddable. Publication notifies eligible suppliers (FR-NOT-001).
- **Priority:** Must. **AC:** eligible in-area verified supplier sees the request; out-of-area/unverified supplier does not see a biddable request.

### FR-BID-003 Supplier bid submission
- **Actor:** Supplier (Verified, eligible). **Pre:** request `Open for Bids` and now < bid deadline. **Trigger:** supplier submits bid.
- **Behaviour:** bid captures supplier identity, per-item product/brand/variant, **quantity available**, unit price, total price (computed, not free-typed inconsistently), expected delivery time, terms/notes, and validity (until acceptance deadline). One active bid per supplier per round; resubmission before deadline replaces it with version history retained.
- **Alternate:** after deadline → rejected with `BiddingClosed` error; quantity > requested allowed only if flagged (retailer may cap at selection, FR-BID-007). **Priority:** Must.
- **AC:** late bid is rejected server-side; bid totals equal unit×quantity arithmetic; supplier cannot bid on ineligible request.

### FR-BID-004 Bidding window enforcement
- **Actor:** System. **Pre:** round open. **Trigger:** wall-clock reaches bid deadline (server time authoritative).
- **Behaviour:** round transitions to `Closed`; late submissions rejected; retailer may view cards and select/rebid/cancel (FR-BID-008). Early close by retailer allowed (with confirm) and recorded.
- **Priority:** Must. **AC:** bid submitted 1 s after deadline (server time) is rejected; retailer early-close is audited with actor+time.

### FR-BID-005 Bid expiry & freeze on selection
- **Actor:** System. **Pre:** retailer selects a bid. **Trigger:** selection action.
- **Behaviour:** selected bid's commercial terms (price, quantity available, delivery estimate) **freeze** into the order basis; supplier must not silently change price/quantity after selection (BR-09). Unselected bids expire at acceptance deadline; selected-but-not-accepted orders follow FR-ORD rejection/cancellation paths. Any supplier-proposed change after selection requires retailer explicit re-confirmation as a new bid version *before* order acceptance, else rejection.
- **Priority:** Must. **AC:** post-selection price edit attempt by supplier is blocked or requires retailer re-confirmation with full audit; frozen terms on the order equal the selected bid version.

### FR-BID-006 Bid comparison cards & margin definitions
- **Actor:** Retailer. **Pre:** bidding closed (or retailer explicitly views during window where platform allows — default: after close, OD-12). **Trigger:** retailer opens request results.
- **Behaviour:** one card per bid showing: supplier name, supplier rating (FR-REV-004), **quantity available vs requested** (+ shortfall), unavailable brands/variants (explicit empty-state), unit purchase price, total order cost, **estimated margin per piece** = retailer's configured selling price (FR-CAT-005) − bid unit price, **gross margin %** and **markup %** labelled as such (formulas §14), expected delivery time, fulfilment/reliability info where available. Cards sortable/filterable by price, quantity coverage, delivery, reliability — sort criteria labelled.
- **Alternate:** no selling price configured → margin fields show "Selling price not configured"; computation never guesses. Margin is always labelled **"Estimated margin (not guaranteed profit)"** (BR-10).
- **Priority:** Must. **AC:** card for 94/100 availability shows Requested 100 / Available 94 / Shortfall 6; margin arithmetic matches formulas; missing selling price yields honest empty state.

### FR-BID-007 Partial availability handling & multi-supplier fulfilment gate
- **Actor:** Retailer. **Pre:** bid with available < requested selected for consideration. **Trigger:** retailer acts on shortfall card.
- **Behaviour:** retailer may: (1) accept available quantity as the order quantity (shortfall explicitly cancelled/carried as remaining need), (2) create a follow-up request/order for the remainder, (3) rebid the full quantity (new round), or (4) cancel. Splitting fulfilment across multiple suppliers for one original request requires **explicit retailer consent** creating **separate order records** per supplier (BR-10b). System never auto-splits.
- **Priority:** Must (options 1/3/4 + gate). **AC:** accepting 94 creates an order for 94 with shortfall 6 recorded as unfulfilled-by-this-order; second-supplier fulfilment without consent action is impossible.

### FR-BID-008 Rebid / cancel / no-bids path
- **Actor:** Retailer. **Pre:** round closed. **Trigger:** retailer dissatisfied or no bids.
- **Behaviour:** with bids: retailer may select a supplier, or cancel and start a **new bidding round** (new deadline; prior bids retained as history, marked superseded). With zero bids: UI shows **"No bids — Cancel / Re-run"**; Re-run opens a new round (optionally edited quantity/window). Original request history is never deleted.
- **Priority:** Must. **AC:** no-bid request displays the exact Cancel/Re-run choices; re-run creates Round N+1 with prior round preserved.

### FR-BID-009 Bid withdrawal / supplier-side edit before deadline
- **Actor:** Supplier. **Pre:** own bid, round still open. **Trigger:** supplier edits/withdraws.
- **Behaviour:** edit creates a new bid version (prior retained); withdrawal marks bid `Withdrawn` before deadline. After close/selection, no unilateral edits (FR-BID-005).
- **Priority:** Should. **AC:** withdrawn bid disappears from comparison but remains in audit; post-close edit is rejected.

### FR-BID-010 Bidding concurrency integrity
- **Actor:** System. **Pre:** concurrent suppliers/retailer actions. **Trigger:** overlapping submits/selection.
- **Behaviour:** at most one selected bid per round converts to an order; duplicate selection/order-creation attempts are idempotent (BR-07). Server-side deadline and state checks are authoritative over client clocks.
- **Priority:** Must. **AC:** parallel select attempts yield exactly one order; retried submit with same idempotency key yields one bid version.

### FR-ORD-001 Order creation from selected bid
- **Actor:** System (on retailer selection). **Pre:** bid selected, round closed, retailer+supplier Verified. **Trigger:** FR-BID-006/007 selection confirm.
- **Behaviour:** creates `Order` + `OrderItem`s snapshotting frozen bid terms (SKU, qty committed, unit/total price, delivery estimate, deadlines), parties, delivery location ref. Order starts `Pending Supplier Acceptance` with acceptance deadline (FR-BID-001). Stock unchanged (BR-01).
- **Priority:** Must. **AC:** order terms byte-equal selected bid version; no inventory movement exists at order creation.

### FR-ORD-002 Supplier acceptance / rejection of order
- **Actor:** Supplier. **Pre:** order pending acceptance, now < acceptance deadline. **Trigger:** supplier accept/reject (reject with reason, dropdown + optional note).
- **Behaviour:** Accept → `Accepted` (fulfilment may proceed; delivery location shared per FR-SHR-001). Reject → `Rejected by Supplier`; retailer notified and may re-select another still-valid bid only if platform rules allow (else new round — SDD §16), rebid, or cancel. Deadline lapse without response → `Expired (No Response)` with same retailer options.
- **Priority:** Must. **AC:** expired acceptance cannot be accepted late; rejection reason is recorded and visible to retailer+admin.

### FR-ORD-003 Order status history
- **Actor:** System. **Pre:** order exists. **Trigger:** any order transition.
- **Behaviour:** append-only status history (from→to, actor, timestamp, reason) queryable by both parties (scoped) and admin. Current status is a projection of history's tail.
- **Priority:** Must. **AC:** every transition in UI traces to a history row; no direct status overwrite path exists.

### FR-ORD-004 Retailer cancellation (pre- and post-commitment)
- **Actor:** Retailer. **Pre:** order exists. **Trigger:** retailer cancel action.
- **Behaviour:** before supplier acceptance: cancels freely (request returns to retailer options: rebid/cancel). After acceptance: cancellation follows defined rules — allowed until dispatch of any item (with confirm+reason); after partial dispatch/receipt, cancellation applies only to the unreceived remainder (via FR-DEL-008 adjustment), never retroactively deleting receipts/payments. All paths audited + supplier notified.
- **Priority:** Must. **AC:** cancelling after a verified receipt does not delete the receipt or its stock/payment effects; remainder-only effect is explicit in UI.

### FR-ORD-005 Supplier cancellation of accepted order
- **Actor:** Supplier. **Pre:** order `Accepted` (or partially dispatched undelivered portions). **Trigger:** supplier cancel with **mandatory dropdown reason** (e.g. Out of stock, Vehicle/delivery issue, Price changed by market, Duplicate order, Other+note — final list OD-13, default in SDD §16).
- **Behaviour:** reason recorded on order + supplier history; retailer notified; retailer may reopen bidding/find another supplier for outstanding quantity. Effects on already-received quantities: none (receipts stand). Reputation impact via fulfilment record (FR-REV-004), not automatic punitive rating.
- **Alternate:** cancel without reason → blocked. **Priority:** Must.
- **AC:** reason-less supplier cancel is rejected; retailer sees reason and reopen options; received stock/payments unaffected.

### FR-ORD-006 Dispatch marking
- **Actor:** Supplier (or authorized Delivery Personnel). **Pre:** order `Accepted`. **Trigger:** supplier marks dispatch (full or partial load).
- **Behaviour:** creates `Delivery` (load) in `Dispatched` with dispatched quantities per item ≤ outstanding; retailer notified (FR-DEL-001). Dispatch alone adds no stock (BR-01). Dispatched quantity is recorded distinctly from received quantity throughout.
- **Priority:** Must. **AC:** dispatch of 60 on a 100 order records Dispatched=60, Received=0, Stock delta=0.

### FR-ORD-007 Outstanding-quantity tracking per order item
- **Actor:** System. **Pre:** order accepted. **Trigger:** dispatch/receipt/cancel-adjust events.
- **Behaviour:** per item maintains Ordered/Committed, Dispatched (cumulative), ReceivedVerified (cumulative), CancelledAdjusted, Outstanding = Committed − ReceivedVerified − CancelledAdjusted. Values derived from deliveries/receipts, never free-edited.
- **Priority:** Must. **AC:** after receipts 60+30 on 100, Outstanding=10; after explicit remainder cancellation, Outstanding=0 with adjustment audit.

### FR-ORD-008 Order lists & detail (party-scoped)
- **Actor:** Retailer / Supplier. **Pre:** authenticated party. **Trigger:** open Orders.
- **Behaviour:** each party sees only its own orders with status, counterparty business name, items, totals, outstanding qty/balance, next-action hint. (No Admin principal sees all — v1.2; ops-console demo visibility only.)
- **Priority:** Must. **AC:** retailer A cannot open retailer B's order by ID manipulation (403 + audit log).

### FR-DEL-001 Dispatch notification & delivery information sharing
- **Actor:** System → Retailer. **Pre:** dispatch marked (FR-ORD-006). **Trigger:** dispatch commit.
- **Behaviour:** retailer notified with delivery reference, dispatched items/qtys, expected arrival info (supplier-provided), and any delivery-personnel contact *only if supplier chooses to share it for that delivery*. Delayed/repeated notifications are deduped (FR-NOT-004).
- **Priority:** Must. **AC:** retailer receives exactly one effective notification per dispatch event (retries deduped).

### FR-DEL-002 Delivery-personnel update path (optional actor)
- **Actor:** Delivery Personnel *only where authorized for that order*. **Pre:** supplier granted order-scoped access. **Trigger:** personnel marks Out-for-delivery/Delivered-to-shop/issue.
- **Behaviour:** updates the `Delivery` status/info visible to retailer+supplier for that delivery only; no access to inventory, prices of other orders, or payments. If OD-08 keeps this out of MVP, supplier performs these updates directly with identical data model.
- **Priority:** Could (MVP: supplier-proxy acceptable). **AC:** personnel without order grant gets 403; granted personnel cannot read payment/inventory endpoints.

### FR-DEL-003 Retailer receipt confirmation (Full / Partial)
- **Actor:** Retailer. **Pre:** delivery dispatched (or goods physically present; late confirmation allowed). **Trigger:** retailer checks goods and chooses **"Order received: Full Qty"** or **"Order received: Partial"**.
- **Behaviour:** Full = received qty equals dispatched qty for that load (still requires explicit confirm). Partial = retailer enters **actual received quantity per item**. Confirmation creates `DeliveryReceipt` and triggers FR-INV-007 stock additions for verified quantities only. Receipt is immutable except via discrepancy/correction flow (FR-DEL-006/007).
- **Alternate:** received qty > dispatched qty → allowed only with explicit "extra quantity" flag+note (counts as verified receipt; payable impact per §10.8 rule — default: extra qty recorded, payable unchanged until supplier accepts charge, OD-14). **Priority:** Must.
- **AC:** Full-Qty confirm adds dispatched qty; Partial confirm of 60/100 adds exactly 60; unconfirmed dispatch adds 0.

### FR-DEL-004 Multi-load / iterative receipts against one order
- **Actor:** Retailer+Supplier/System. **Pre:** cumulative ReceivedVerified < Committed. **Trigger:** subsequent dispatches/receipts.
- **Behaviour:** each load gets its own Delivery+Receipt; inventory increases per receipt (normative example: 100 ordered → +60, +30, +10). Order reaches fully-received only when Outstanding=0 via receipts and/or explicit remainder adjustment (FR-DEL-008) — never by dispatch count.
- **Priority:** Must. **AC:** three receipts 60/30/10 sum to order fulfilment; order not "complete" after first 60 despite supplier marking all dispatched.

### FR-DEL-005 Receipt-commit stock & ledger effects
- **Actor:** System. **Pre:** FR-DEL-003 confirmed. **Trigger:** receipt commit (atomic with FR-INV-007 movements).
- **Behaviour:** within one transaction: persist Receipt, per-item VerifiedReceipt movements, update outstanding quantities, append order/delivery history. Failure anywhere rolls back all (NFR-REL atomicity). Idempotency key prevents double-receipt double-stock.
- **Priority:** Must. **AC:** simulated failure mid-commit leaves stock, receipt and outstanding mutually consistent (all-or-none); replayed commit with same key is a no-op returning the original receipt.

### FR-DEL-006 Discrepancy reporting (missing/damaged/incorrect)
- **Actor:** Retailer. **Pre:** delivery/receipt exists (report may be attached at receipt time or after). **Trigger:** retailer reports issue.
- **Behaviour:** retailer selects discrepancy type(s) per item (Missing qty, Damaged, Incorrect product/variant), enters actual/expected quantities, comments, and optionally attaches photographs. Creates `DeliveryDiscrepancy` linked to order + receipt + delivery, status `Open`. Stock effect: only confirmed-good received qty entered stock; disputed qty handling follows FR-DEL-007 resolution (damaged-on-arrival qty is *not* silently stocked — retailer enters good qty as received).
- **Priority:** Must. **AC:** discrepancy is queryable by both parties; photo evidence stored and linked; no automatic supplier-violation judgement is made (BR-14).

### FR-DEL-007 Discrepancy resolution workflow
- **Actor:** Supplier responds; Retailer confirms outcome; escalations surface in the ops-console demo for visibility (no admin mediation actor in v1.2). **Pre:** discrepancy `Open`. **Trigger:** supplier response / retailer agreement.
- **Behaviour:** states `Open → Responded → (Resolved | Escalated) → Closed` (§14). Resolution records agreed remedy (replace quantity, credit/adjust payable, accept-return, no-remedy-agreed) with quantities/amounts; remedies that add stock require a new verified receipt (FR-DEL-003) — dialogue alone never adds stock. Unresolved items remain visible in fulfilment record as *disputed*, not proven fault.
- **Priority:** Must (record+respond), Should (structured remedy amounts in MVP). **AC:** agreed replacement of 10 damaged units adds stock only after receipt confirmation of the replacement; disputed-but-unresolved discrepancy does not auto-deduct supplier rating beyond "disputed" factual marker.

### FR-DEL-008 Remainder adjustment / order completion by adjustment
- **Actor:** Retailer (with supplier notified; supplier may propose). **Pre:** Outstanding > 0. **Trigger:** parties agree remainder will not be delivered (or retailer cancels remainder per FR-ORD-004).
- **Behaviour:** records `CancelledAdjusted` quantity per item with reason+actor; payable recomputation follows §10.8 (framework SDD §18). Order can complete with ReceivedVerified < Committed only via this explicit adjustment. No silent expiry-write-off in MVP (any auto-expiry is OD-15, default off).
- **Priority:** Must. **AC:** adjusting remainder 10→0 outstanding completes order with full audit; payable reflects adjusted commitment per §10.8, original committed qty still visible.

### FR-DEL-009 Delivery status & receipt visibility
- **Actor:** Retailer/Supplier (party-scoped). **Pre:** order exists. **Trigger:** open order/delivery view.
- **Behaviour:** shows per-load Delivery status (§14), dispatched vs received quantities, receipts, discrepancies, and outstanding — parties see the *same* quantities (single ledger), differing only by permitted actions.
- **Priority:** Must. **AC:** both parties' views derive from the same receipt rows; a receipt confirmed by retailer is immediately visible to supplier.

### FR-DEL-010 Supplier delivery-information duties
- **Actor:** Supplier. **Pre:** accepted order. **Trigger:** dispatch/delay events.
- **Behaviour:** supplier provides dispatch contents, expected time, and delay/issue notes proactively; updates append to delivery history and notify retailer. Missing updates never auto-confirm receipt.
- **Priority:** Should. **AC:** delay note is timestamped in history and notified; absence of supplier update does not block retailer receipt confirmation.

### FR-PAY-001 Order payable basis
- **Actor:** System. **Pre:** order created (FR-ORD-001). **Trigger:** order creation and later FR-DEL-007/008 adjustments.
- **Behaviour:** order records Total Payable basis = Σ committed qty × frozen unit price at order creation. Adjustments (replacement credit, remainder cancellation, agreed price remedy) produce **payable-adjustment entries** with reason+actor; current payable is derived, original bid total remains visible. Extra-received qty (FR-DEL-003) does not auto-increase payable (OD-14).
- **Priority:** Must. **AC:** payable after cancelling remainder 10×₹50 drops by ₹500 via an adjustment entry, with original ₹5,000 basis still auditable.

### FR-PAY-002 Payment recording (cash/UPI/other, split payments)
- **Actor:** Retailer (payer) *or* Supplier (receiver may record on retailer's behalf where retailer confirms — both paths create `Recorded`, not `Acknowledged`, state). **Pre:** order exists with payable > 0. **Trigger:** party records a payment made outside the platform.
- **Behaviour:** stores amount, mode (`Cash`|`UPI`|`Other`), date/time, recorder, notes/UPI reference (free text in MVP; no gateway verification claimed), and linked order. Multiple/split payments per order supported (normative: ₹10,000 payable − ₹4,000 cash − ₹2,000 UPI = ₹4,000 outstanding before acknowledgement rules). No integrated gateway in MVP.
- **Priority:** Must. **AC:** two split recordings sum correctly; recording alone does **not** reduce acknowledged-outstanding until acknowledgement per FR-PAY-003/004 settlement rule — UI shows both `RecordedTotal` and `AcknowledgedTotal`.

### FR-PAY-003 Payment acknowledgement & dispute
- **Actor:** Counterparty (receiver acknowledges payer-recorded; payer acknowledges receiver-recorded). **Pre:** payment in `Recorded`. **Trigger:** counterparty confirms or disputes.
- **Behaviour:** states `Recorded → Acknowledged | Disputed` (§14). Acknowledged payments count toward settlement (BR-06/§10.8). Dispute requires reason, notifies recorder, and freezes that amount's settlement effect pending agreement/admin (FR-ADM-003). A recorded payment is never presented as independently verified cash transfer.
- **Priority:** Must. **AC:** recorded-but-unacknowledged ₹4,000 does not reduce *acknowledged outstanding* display's settled portion; dispute with reason notifies both parties.

### FR-PAY-004 Outstanding balance (derived)
- **Actor:** System → both parties. **Pre:** payable + payments exist. **Trigger:** any payable/payment/acknowledgement change.
- **Behaviour:** `Outstanding (acknowledged basis) = CurrentPayable − Σ AcknowledgedPayments`. Also expose `RecordedUnacknowledged` separately so neither party is misled. Outstanding is **derived, never hand-edited**; negative (overpay/advance) shown as `Advance/Credit` with same derivation, not clamped silently. Per-order and per-counterparty rollups derived identically.
- **Priority:** Must. **AC:** ₹10,000 payable, ₹4,000 acknowledged cash, ₹2,000 recorded-unacknowledged UPI → Outstanding ₹6,000 (acknowledged basis) + ₹2,000 pending acknowledgement shown distinctly.

### FR-PAY-005 Payment history & statements
- **Actor:** Retailer/Supplier (own/counterparty-scoped). **Pre:** payments exist. **Trigger:** open Payments/History.
- **Behaviour:** chronological ledger per order and per counterparty: payable, each payment (mode, amount, recorder, acknowledgement state/actor), adjustments, running outstanding. Export/print in MVP = shareable summary view (PDF export Could).
- **Priority:** Must. **AC:** statement reconciles: Payable − ΣAcknowledged = displayed Outstanding at any timestamp.

### FR-PAY-006 Transaction history as trust substrate
- **Actor:** System. **Pre:** orders/payments/receipts exist. **Trigger:** reputation computation (FR-REV-004) and party history views.
- **Behaviour:** fulfilment facts (on-time/full/partial/cancelled-by-whom, disputed discrepancies, payment timeliness where measurable) are stored as transaction facts reusable by reputation — ratings never substitute for facts, and facts are never overwritten by ratings.
- **Priority:** Must. **AC:** supplier fulfilment summary traces to order/receipt IDs; deleting/ editing a review does not alter transaction facts.

### FR-PAY-007 Overpayment / advance handling
- **Actor:** System. **Pre:** ΣAcknowledged > CurrentPayable. **Trigger:** acknowledgement commit.
- **Behaviour:** excess carried as counterparty credit on that order-relationship rollup (displayed, not hidden); application to future orders is explicit party action in later iteration (default MVP: display-only credit, OD-16). No automatic refund claims.
- **Priority:** Should. **AC:** overpay ₹500 shows as ₹500 credit; no silent absorption into other orders.

### FR-PAY-008 Payment access restriction
- **Actor:** System (enforcement). **Behaviour:** payment records visible only to the two order parties (+admin). Staff/delivery personnel have no payment access by default; retailer may grant staff *record-only* (not acknowledge-own-shop-on-behalf) via membership permissions (FR-ONB-006) — default deny.
- **Priority:** Must. **AC:** staff/delivery tokens receive 403 on payment endpoints; cross-retailer payment ID probing returns 403/404 without leakage.

### FR-REV-001 Retailer→Supplier review
- **Actor:** Retailer. **Pre:** order with ≥1 verified receipt (transaction exists). **Trigger:** after receipt/order completion (also allowed mid-order after first receipt? default: after first verified receipt, editable until order closed — OD-17).
- **Behaviour:** retailer rates supplier on Product Quality, Fulfilment Accuracy, Delivery Timeliness, Communication, Overall (1–5 each + optional comment + photos?). One active review per retailer per order; edits versioned.
- **Priority:** Must. **AC:** review without any transaction is rejected; edited review retains prior version in audit.

### FR-REV-002 Supplier→Retailer review
- **Actor:** Supplier. **Pre:** order exists with dispatch/receipt or cancellation history. **Trigger:** during/after order.
- **Behaviour:** supplier rates retailer on Payment Timeliness, Communication, Order Reliability, Overall (1–5 + comment). Payment-timeliness input is constrained to ledger facts (acknowledged outstanding age) shown alongside, not replaced by, the rating.
- **Priority:** Must. **AC:** supplier cannot rate a retailer with no shared order; rating screen shows factual outstanding context.

### FR-REV-003 Review visibility, reporting & moderation state
- **Actor:** Retailer (reads supplier reviews). **Pre:** review `Published`. **Trigger:** discovery/bid-card/profile views; report action.
- **Behaviour:** supplier reviews visible to other retailers (business name, ratings, comment, order-context badge "Verified transaction" where applicable) subject to moderation: states `Published|Flagged|Hidden|Removed` (§14). Anyone may report; admin acts via FR-ADM-003. Reviews are never labelled proven fact where disputed.
- **Priority:** Must. **AC:** hidden review disappears from public views but persists for admin/audit; report creates admin queue item.

### FR-REV-004 Reputation / fulfilment summary (fact-grounded)
- **Actor:** System. **Pre:** transaction facts exist. **Trigger:** bid-card/discovery/profile render.
- **Behaviour:** shows separate elements, never a single opaque score in MVP: (a) average star rating from published transaction-linked reviews with count, (b) fulfilment facts (orders accepted/completed, full-vs-partial receipt rate, supplier-cancel count with reasons, median dispatch→receipt timeliness where measurable), (c) disputed-discrepancy count labelled disputed. Advanced composite reputation deferred (§19).
- **Priority:** Must (a+b facts), Could (composite score). **AC:** bid card rating traces to published reviews count; fulfilment numbers trace to orders/receipts; no composite invents precision.

### FR-REV-005 Review eligibility & anti-gaming guards
- **Actor:** System. **Behaviour:** only order parties may review that order; self-review impossible (parties differ by construction); repeated identical reviews across orders by same pair flagged for admin pattern review (FR-ADM-004) but not auto-removed in MVP.
- **Priority:** Should. **AC:** third-party review attempt rejected; duplicate-submit retrying same review is idempotent.

### FR-REV-006 Dispute linkage (reviews ≠ dispute resolution)
- **Actor:** System. **Behaviour:** reviews referencing a discrepancy link to its ID and current state; a negative review does not close/alter a discrepancy, and closing a discrepancy does not alter a review except via new edit version.
- **Priority:** Should. **AC:** discrepancy state and review state evolve independently in test scenario.

### FR-LOC-001 Shelf/rack location recording
- **Actor:** Retailer/authorized Staff. **Pre:** variant in shop. **Trigger:** set/edit location.
- **Behaviour:** free-text (plus optional structured rack/shelf fields in SDD) location per variant per shop, e.g. "Rack 3, Shelf 2". Multiple variants may share a location; one variant has one current location per shop (history retained).
- **Priority:** Should (Must for Module 10 demo). **AC:** saving location updates staff-search results without touching stock movements.

### FR-LOC-002 Staff product search (name/alias/brand/category)
- **Actor:** Store Staff (authorized), Retailer. **Pre:** shop membership valid. **Trigger:** staff query ("Where is shampoo?").
- **Behaviour:** alias-aware search (FR-CAT-006) scoped to the staff member's shop; returns matching variants with brand/size disambiguation.
- **Priority:** Must. **AC:** Tamil alias query returns the canonical variant; cross-shop results never appear.

### FR-LOC-003 Staff location & availability answer
- **Actor:** System → Staff. **Pre:** FR-LOC-002 matches. **Trigger:** search/selection.
- **Behaviour:** returns product identity, rack/shelf location, and current stock availability **only if** stock-view permission granted (FR-ONB-006). No price/payment data by default.
- **Priority:** Must. **AC:** permissionless staff sees location without qty; permitted staff sees qty consistent with ledger.

### FR-LOC-004 Location correction without stock effects
- **Actor:** Retailer/authorized Staff. **Pre:** location exists. **Trigger:** edit.
- **Behaviour:** edits are audited (old/new/actor/time) in audit history but create **no** inventory movements.
- **Priority:** Should. **AC:** location edit leaves ledger replay unchanged.

### FR-LOC-005 Voice-assisted staff lookup (bounded)
- **Actor:** Store Staff. **Pre:** mic permission; explicit activation like FR-VOI-001. **Trigger:** spoken query.
- **Behaviour:** STT → alias resolution → same answer shape as FR-LOC-003, with confirmation screen for ambiguous matches. Same no-ambient-capture and no-diarization rules (BR-05).
- **Priority:** Could. **AC:** spoken "shampoo engay?"-style query (per validated language support) returns shelf candidates; ambiguous audio prompts touch confirmation.

### FR-SHR-001 Order-scoped delivery-location sharing
- **Actor:** System. **Pre:** order `Accepted` (or earlier only if needed for supplier's acceptance decision — default: on acceptance). **Trigger:** acceptance commit.
- **Behaviour:** retailer's delivery location for *that order* shared with the *selected supplier* (and granted delivery personnel) only; revoked/expired when order closes per retention policy (SDD §21, OD-18). Pre-selection bid views show area-level info only, never precise shop location.
- **Priority:** Must. **AC:** unselected bidding suppliers cannot retrieve precise delivery location; selected supplier can, for that order only.

### FR-SHR-002 Location & microphone consent
- **Actor:** System (enforcement). **Behaviour:** location and microphone used only with explicit permission/activation (FR-ONB-004, FR-VOI-001, FR-LOC-001); denial degrades gracefully to manual entry. Consent state is visible/revocable in profile/settings.
- **Priority:** Must. **AC:** denying location still allows manual-address onboarding+ordering with flagged reduced discovery.

### FR-NOT-001 Notification events coverage
- **Actor:** System. **Trigger:** domain events. **Behaviour:** notifications emitted for: low-stock/out-of-stock alerts (FR-LOW-003); request published/status changes; bids received & bid deadline approaching/closed; supplier acceptance/rejection/expiry; order cancellation (either party); dispatch updates & delay notes; delivery confirmation/receipt committed; discrepancy opened/responded/resolved; payment recorded/acknowledged/disputed; outstanding-balance reminders (FR-PAY-004 parties); verification status changes; review moderation outcomes affecting own review.
- **Priority:** Must (core events), Should (reminder cadence polish). **AC:** each listed event produces a notification record to the correct party/parties in integration tests.

### FR-NOT-002 Notification inbox & delivery channels
- **Actor:** Retailer/Supplier/Staff (scoped). **Behaviour:** in-app notification inbox is the system of record; push (and SMS fallback for critical OTP/verification events, OD-02) are delivery channels. Reading/snoozing inbox items does not alter domain state.
- **Priority:** Must (inbox), Should (push). **AC:** offline push failure still leaves inbox item; marking read is per-user scoped.

### FR-NOT-003 Verification-result & ops-queue notifications
- **Actor:** System → applicant shop owner (record); ops console (demo visibility). **Trigger:** automatic verification evaluated (Verified or flagged), reports, discrepancy escalations, provisional-product proposals. **Behaviour:** the applicant receives exactly one result notification (deduped by idempotency key) with status, method and flag reasons; flagged submissions additionally appear in the ops-console verifications queue (local demo, no login) for visibility — no human decision is part of the flow.
- **Priority:** Must. **AC:** each evaluation creates exactly one applicant notification; a flagged result lists its reasons; replaying the evaluation event does not duplicate the notification.

### FR-NOT-004 Notification dedupe, retry & ordering safety
- **Actor:** System. **Behaviour:** each notification carries an event idempotency key; retries/replays never create duplicate effective notifications; per-recipient ordering by event timestamp is preserved in inbox. Delayed notifications state their event time (not arrival time) so stale alerts are recognizable.
- **Priority:** Must. **AC:** replaying the same domain event 3× yields 1 inbox item per recipient.

> **v1.2 revision note (FR-ADM-*):** the Admin login and Admin Cognito pool are removed. FR-ADM-001…005 now describe **ops-console demo capabilities and system behaviours only** — the console is an unauthenticated local demo shell and is not a production principal. Enforcement that must hold in production (suspension gate, moderation state transitions, config scoping) is server-side in `authorize()`/Aurora regardless of who clicks in the demo. A production authorization model for suspend/moderation/config actions is **OD-28** (undecided; blocks any public deployment of ops tooling). Verification is FR-ONB-005 (automatic), not FR-ADM.

### FR-ADM-001 User/business administration
- **Actor:** Operator (ops-console demo). **Behaviour:** list/search users, shops, suppliers; view verification evidence/results; suspend/reactivate accounts (suspension blocks new bids/orders, preserves history); all actions reasoned+audited. (Shop verification itself is automatic — FR-ONB-005.)
- **Priority:** Must (demo + server-side suspension gate). **AC:** suspended supplier cannot submit bids; history remains readable by counterparties.

### FR-ADM-002 Catalogue & alias moderation
- **Actor:** Operator (ops-console demo). **Behaviour:** approve/reject provisional products/aliases/images (FR-CAT-004/007); resolve alias conflicts (FR-CAT-002); merge/deactivate canonical products only via audited operations that re-point variants/aliases without rewriting history.
- **Priority:** Must. **AC:** rejected provisional item remains shop-local provisional; approved promotion re-points aliases atomically.

### FR-ADM-003 Reports, reviews & discrepancy escalation handling
- **Actor:** Operator (ops-console demo). **Behaviour:** triage reported reviews, discrepancies escalated by parties, and suspicious-transaction reports; actions (hide review, record mediation outcome on discrepancy, warn/suspend account) are reasoned and notified to affected parties where applicable.
- **Priority:** Must (queue+hide/warn), Should (structured mediation in MVP). **AC:** hiding a review notifies its author with reason path; mediation outcome appends to discrepancy history, never edits original reports.

### FR-ADM-004 Suspicious-activity monitoring (MVP scope)
- **Actor:** System→Operator (ops-console demo). **Behaviour:** MVP surfaces objective flags only: repeated bid-price anomalies are *not* auto-judged; flags = duplicate accounts (same mobile/shop photo hash — recommendation; production non-GSTIN duplicate check FR-ONB-009), review-pattern bursts (FR-REV-005), excessive cancellations with reasons, acknowledgement-dispute repeats. No automated punishment in MVP; flagged items are visible for operator follow-up in the demo console.
- **Priority:** Should. **AC:** flags are listable with underlying fact links; no account is auto-suspended by flag engine in MVP.

### FR-ADM-005 Platform configuration
- **Actor:** Operator (ops-console demo / `admin_config` seeds). **Behaviour:** manages categories, cancellation-reason dropdown values (FR-ORD-005), bidding-window min/max/defaults (OD-12), low-stock defaults, notification templates (Tamil/English), and feature flags for staged capabilities.
- **Priority:** Must. **AC:** changing a cancellation-reason list affects future cancels only; historical reason strings remain intact.

---

## 11. Cross-cutting functional requirements (inventory correctness, audit, offline)

### FR-XCU-001 Idempotent confirmed writes
- **Behaviour:** every confirm/commit endpoint (voice sale, purchase, receipt, payment record/ack, bid, selection) accepts a client-generated idempotency key; duplicate submission returns the original result without re-applying effects (BR-07). **Priority:** Must. **AC:** network-retry simulation of each commit yields single-effect ledgers.

### FR-XCU-002 Timestamped audit history (all domains)
- **Behaviour:** append-only `AuditEvent` + per-domain history for verification, catalogue, inventory movements/corrections, request/bid/order, delivery/receipt/discrepancy, payment/acknowledgement, review/moderation, admin actions, location edits, permission grants. Corrections everywhere preserve original + corrected value + actor + timestamp + reason + source ref (BR-06). **Priority:** Must. **AC:** no correction path exists that mutates/deletes the original row; audit query reconstructs any record's lineage.

### FR-XCU-003 Offline / interrupted-network recovery
- **Behaviour:** drafts (voice, OCR review, receipt entry, payment record) persist locally; submissions queue and retry with idempotency keys; server remains authoritative on conflict (e.g. stock/order state changed meanwhile → conflict screen, never silent overwrite). Push-token/OTP SMS failures degrade to inbox/Pending states visibly. **Priority:** Must (draft persistence + idempotent retry), Should (full offline queue polish). **AC:** killing connectivity mid-confirm then retrying yields exactly one commit; conflict case shows server state for user resolution.

### FR-XCU-004 Concurrent-update conflict handling
- **Behaviour:** simultaneous edits to same inventory/order/payment by two authorized users resolve via optimistic locking (version check): second writer gets conflict with current server value; for stock, movements are additive ledger entries so true conflicts are limited to drafts/reviews/profile fields — balances never lose updates. **Priority:** Must. **AC:** concurrent sale confirmations both apply additively; concurrent profile edits: second sees conflict prompt.

### FR-XCU-005 Transaction history centre
- **Behaviour:** unified per-shop/per-counterparty history view composing inventory movements, orders, receipts, payments/outstanding and reviews (single source rows, filtered presentation) so either party can reconcile "what happened with X" without visiting five modules. **Priority:** Should. **AC:** selecting an order in history deep-links to identical order/payment/receipt rows as source modules.

---

### FR-AWS-001 AWS-backed authentication via Amazon Cognito (OTP ≠ business verification)
- **Justification:** retailers/suppliers/staff need secure mobile identity without building an auth system. **AWS dependency:** Amazon Cognito User Pool (phone/OTP sign-in), API Gateway Cognito authorizer, Lambda pre/post-auth hooks only where needed.
- **Behaviour:** a single Cognito Business User Pool proves control of the mobile number (FR-ONB-001; SMS via AWS End User Messaging SMS direct with a dedicated scoped caller role — T-AWS-03). **There is no Admin pool and no admin authorizer.** Business verification (FR-ONB-005/009) is a separate automatic Lambda workflow with its own status; Cognito attributes carry `accountType`, `shopId`(s) claims mapped server-side to memberships. Cognito groups/claims are *hints* — every API call re-checks membership (retailer/supplier ownership), shop scope, verification status and suspension server-side (SDD §10).
- **AC:** valid OTP (via Cognito) logs in; flagged/unverified business still cannot bid/order (BR-12); the synthesized template contains exactly one Cognito pool and no Admin pool/login; disabling a Cognito user blocks login but preserves history.
- **Failure:** Cognito/SMS provider outage → login unavailable with clear retry message; no bypass login exists; existing access tokens expire naturally (≤15 min) — documented customer impact, accepted for MVP.

### FR-AWS-002 Secure document upload to Amazon S3 with processing trigger
- **Justification:** shop photos, register photos, receipts and discrepancy evidence must be stored privately and processed asynchronously. **AWS dependency:** S3 (private buckets, SSE-KMS, block-public-access), API Gateway/Lambda presigned-URL issuance, S3 EventBridge notification.
- **Behaviour:** client uploads only via short-lived presigned PUT to a per-shop prefix; Lambda validates type/size on completion event; object keys carry shop/batch revision refs (SDD §29). No public URLs ever.
- **AC:** cross-shop presign request denied; oversize/wrong-type object quarantined (status `Rejected`) and never processed.
- **Failure:** S3/event delivery failure → upload stays `PendingProcessing`, client can re-check status; original photo retained for manual entry (BR-04 fallback).

### FR-AWS-003 Asynchronous register/purchase OCR pipeline (Textract + justified fallback)
- **Justification:** handwritten registers/receipts must become reviewable inventory lines without retailer typing every line. **AWS dependency:** S3 → EventBridge/SQS → Lambda → Step Functions (OCR workflow) → Amazon Textract *where language/script support is verified*; Aurora persistence of `OcrReviewBatch/Line`.
- **Behaviour (language limit, OD-24):** Textract documented support covers English and several other languages for printed text, with handwriting support narrower still; **Tamil handwritten-register extraction shall not be assumed**. Pipeline therefore routes by detected/declared document language: (a) supported printed documents → Textract; (b) Tamil handwritten documents → alternative OCR provider port *or* human-assisted transcription screen (retailer/staff/cloud-assisted entry) feeding the *same* review flow. Step Functions orchestrates extract→normalise→resolve→`NeedsReview` with retries/timeouts.
- **AC:** English printed receipt yields lines+crops for review; Tamil handwritten register yields the fallback path with identical review UX; zero movements before confirmation (BR-04).
- **Failure:** Textract/provider error or SFN timeout → batch `Failed` with reason + retry/manual-entry option; photos never lost (S3 source of truth).

### FR-AWS-004 Voice transcription via Amazon Transcribe with hybrid fallback
- **Justification:** voice-first sale deduction (FR-VOI) needs managed Tamil/English STT. **AWS dependency:** Amazon Transcribe (batch job from S3 and/or streaming per validated mode), SQS job queue, Lambda quantity parser + resolver, Aurora.
- **Behaviour (OD-23):** `en-IN` and `ta-IN` must be validated in the chosen Region (`ap-south-1` default, OD-22) for the *actual mode used* (batch vs streaming; features such as speaker diarization are **not** assumed per language — FR-VOI-007 stands). Explicit push-to-talk only (BR-05); audio lands in S3, Transcribe job runs async, draft presented for confirmation. **Hybrid fallback:** if cloud latency/cost/coverage fails validation, on-device capture stores drafts locally and syncs when connectivity allows; inventory sync stays cloud-side. Uncertain identity/quantity never auto-deducts (BR-04).
- **AC:** golden utterances (§18) pass in validated languages; unsupported-language attempt degrades to manual/type-to-fix, never silent drop.
- **Failure:** Transcribe job failure/throttle → draft `NeedsReview` with transcript-error state; manual deduction path unaffected.

### FR-AWS-005 Cloud alias/product resolution incl. optional Bedrock assistance
- **Justification:** regional/Tamil product names must resolve to canonical variants at scale. **AWS dependency:** Lambda resolver service (Aurora catalogue/aliases); Amazon Bedrock *only* as optional semantic-assist for ambiguous extracted text (flag-gated, OD-25).
- **Behaviour:** deterministic alias+identity filtering (C-06) is authoritative. Bedrock, when enabled, may *rank/explain* candidates for already-extracted text (no raw photos/audio sent; shop data minimised); its output is advisory inside the review screen and can never override brand/variant/pack constraints or auto-commit stock.
- **AC:** with Bedrock disabled, resolution behaviour is identical (deterministic path); Bedrock outage changes nothing except losing assist hints.
- **Failure:** Bedrock throttling/error → deterministic result returned, event logged; no workflow blocks.

### FR-AWS-006 Event-driven low-stock detection and notification (EventBridge + SNS)
- **Justification:** festive stockouts must alert retailers promptly without polling spam. **AWS dependency:** Aurora inventory ledger → Lambda threshold evaluator → EventBridge (scheduled sweep + domain events) → SNS topics (with in-app inbox as record, FR-NOT-002).
- **Behaviour:** edge-triggered evaluation on crossing (SDD §15): one `LowStockEntered`/episode per crossing; recovery then re-crossing re-arms. Scheduled EventBridge sweep reconciles missed edges. SNS push/email-style delivery is best-effort fan-out; inbox row (Aurora) is authoritative.
- **AC:** one crossing = one notification episode; threshold edit re-evaluates without duplicate spam (Tasks TC-LOW-01, TC-AWS-03).
- **Failure:** SNS failure → inbox still delivered on next sync; sweep self-heals missed evaluations.

### FR-AWS-007 Geospatial supplier discovery (Location Service + Aurora geo)
- **Justification:** "nearby supplier" must be computed from real distance/area, privacy-safely. **AWS dependency:** Amazon Location Service (geocoding/search; verify Region availability OD-22), Aurora `lat/lng+radius` eligibility (authoritative), Lambda.
- **Behaviour:** addresses geocoded via Location Service with manual-pin fallback (FR-SHR-002); eligibility = Verified + category + haversine/bounding-box vs service radius in Aurora (Location Service does not become a second source of truth). Precise retailer location never exposed to bidders (FR-SHR-001).
- **AC:** out-of-radius supplier excluded even if geocoding succeeds; geocoding outage → manual coordinates path still discovers correctly.
- **Failure:** Location Service error → cached/manual coordinates used; discovery degraded-flag shown to admin, never silently wrong-widened.

### FR-AWS-008 Bidding lifecycle on API Gateway/Lambda with EventBridge deadlines
- **Justification:** competitive bidding needs tamper-evident deadlines and reliable close/expiry. **AWS dependency:** API Gateway → Lambda (request/bid/card services), Aurora BiddingRound/Bid, EventBridge Scheduler/EventBridge rules for close + acceptance-expiry sweeps, SQS for reminder/notify tasks.
- **Behaviour:** server time (BR-17) enforced in Lambda; EventBridge-scheduled close is *also* checked lazily on every bid/select (belt-and-braces, SDD §15). Cards computed in Lambda from frozen bid versions + `ShopVariant` selling price.
- **AC:** post-deadline bid rejected even if scheduled close hasn't fired yet; parallel selects → exactly one order (TC-BID).
- **Failure:** EventBridge delay → lazy checks still enforce deadlines; cards remain correct, notifications may lag (inbox event time preserved).

### FR-AWS-009 Order orchestration with Step Functions + EventBridge/SQS
- **Justification:** multi-day, multi-actor order/delivery lifecycles need durable orchestration, retries and visible exception paths. **AWS dependency:** Step Functions state machine per (order-group), EventBridge domain bus (`order.*`, `delivery.*`), SQS queues+DLQs between stages.
- **Behaviour:** SFN models Request→Bidding→Selected→Accepted→Dispatched→Partially/Fully Received→Reconciled→Closed with exception branches (no-bids, expired, rejected, supplier-cancelled, delayed, discrepancy, partial, disputed) — *mirroring* Aurora status columns, which remain the transactional source of truth (SFN execution reflects/moves workflow, ledger writes only via Lambda+ Aurora tx). Each delivery iteration is its own execution/record; stock only via FR-AWS-010 receipt.
- **AC:** SFN execution history matches order status history; killing a Lambda mid-stage retries via SQS/SFN policy without double stock (C-05/C-08).
- **Failure:** SFN/SQS failure → DLQ + alarm; Aurora state unchanged until a successful stage commit; admin can inspect/replay from DLQ.

### FR-AWS-010 Transactional inventory/payment ledgers on Aurora Serverless v2
- **Justification:** inventory, order and payment ledgers need relational integrity + ACID (SDD §28 decision). **AWS dependency:** Amazon Aurora Serverless v2 (PostgreSQL), Lambda transaction writers, KMS-encrypted storage, automated backup/PITR.
- **Behaviour:** all C-01…C-10 rules enforced in Aurora transactions (receipt atomicity C-08, idempotency uniques C-05, append-only grants C-04). Lambda holds no ledger state in memory between invokes.
- **AC:** replay=projection; rollback injection leaves all-or-none (TC-DEL/INV); payment recorded≠acknowledged derives correctly.
- **Failure:** Aurora pause/unavailability → API returns retryable 503 with `Retry-After`; no partial writes (tx rollback); client drafts preserved locally (FR-XCU-003).

### FR-AWS-011 Payment/receipt event notifications (EventBridge + SNS) without gateway claims
- **Justification:** both parties need prompt payment/receipt awareness atop an out-of-platform cash/UPI reality. **AWS dependency:** Lambda payment service → EventBridge `payment.*` → SNS + inbox.
- **Behaviour:** record/acknowledge/dispute transitions publish events; SNS fans out to counterparty. Copy never claims AWS verified cash movement (BR-16).
- **AC:** acknowledgement notifies recorder exactly once (outbox dedupe); dispute freezes settlement effect immediately.
- **Failure:** SNS failure → inbox authoritative; ledger unaffected.

### FR-AWS-012 AWS security, observability and IaC baseline
- **Justification:** evaluators/operators must see least-privilege, traceable, reproducible AWS deployment. **AWS dependency:** IAM (per-Lambda roles), KMS, Secrets Manager, WAF (API Gateway), CloudWatch (logs/metrics/alarms), X-Ray, AWS CDK (IaC), Amplify (admin console hosting/client config where used).
- **Behaviour:** every Lambda role scoped to its tables/queues/buckets/topics; external credentials only in Secrets Manager (Lambda env holds secret *refs*); CloudWatch separates app/security/infra logs from the Aurora business audit ledger (FR-XCU-002 remains in Aurora); CDK stacks per environment deploy the full topology repeatably.
- **AC:** IAM policy tests deny cross-resource access; CDK synth+deploy to staging succeeds from clean account path (T-AWS-01); alarms fire in game-day.
- **Failure:** observability outage never blocks business writes (logs buffered by platform; audit in Aurora is independent).

## 12. Non-functional requirements (proposed targets — requiring validation, OD-19)

Targets below are **proposals to validate with pilot data**, not commitments. Each NFR states how it will be verified.

| ID | Category | Requirement (proposed target) | Verification |
|---|---|---|---|
| NFR-PERF-01 | Performance | Catalogue/staff search p95 < 800 ms on 4G from the app region; bid-card render < 1.5 s for ≤ 20 bids; voice draft resolution < 3 s after utterance end excluding network STT variance | Perf tests on pilot-like data (OD-19) |
| NFR-PERF-02 | Performance | All commit endpoints (sale/receipt/payment/bid/order) respond < 1 s server-side at MVP load; long OCR/STT jobs are async with progress state | API load tests |
| NFR-SCALE-01 | Scalability | Support pilot scale (OD-19 defaults: 1 town, ≤ 500 retailers, ≤ 100 suppliers, festive-peak concurrency) without redesign; stateless API tier, DB-backed queues | Load test + architecture review (SDD §25) |
| NFR-AVAIL-01 | Availability | 99.5% monthly for API/inbox during pilot (business-hours-weighted); maintenance windows announced in-app | Uptime monitoring |
| NFR-REL-01 | Reliability/integrity | Zero lost confirmed movements/payments; atomic multi-row commits; ledger replay = projection (FR-INV-001/FR-DEL-005) checked by scheduled reconciliation job | Chaos/failure tests, replay audits |
| NFR-REL-02 | Network resilience | App usable for drafts offline; sync on reconnect with idempotency (FR-XCU-003); no silent data loss on app kill during draft entry | Offline test scripts |
| NFR-SEC-01 | Security | TLS everywhere; OTP rate-limit+expiry; short-lived access tokens + refresh rotation; server-side authorization on every endpoint (deny by default); secret/voucher handling per SDD §24 | Security tests, authz matrix tests |
| NFR-PRIV-01 | Privacy | Data minimization: precise location order-scoped (FR-SHR-001); mic explicit-only (BR-05); photos access-logged; retention/deletion policy defined pre-launch (OD-18) | Privacy review, access-log audit |
| NFR-A11Y-01 | Accessibility | Tamil+English UI strings complete for MVP flows; large touch targets; status never conveyed by colour alone; screen-reader labels on primary actions (proposal: WCAG 2.1 AA for key flows, validate OD-20) | Manual a11y test with Tamil-speaking users |
| NFR-LOC-01 | Localization | Canonical IDs language-independent; alias/transliteration handling (FR-CAT-002); dates/numbers/currency (₹, Indian formatting) localized; language switch without data loss | Locale test matrix |
| NFR-USE-01 | Usability (busy-hour) | Voice sale confirmable in ≤ 3 taps for high-confidence items; receipt Full-Qty in ≤ 2 taps; every destructive action confirms + is reversible-by-compensation where ledger-based | Task-based pilot usability tests |
| NFR-CONS-01 | Data consistency | Single-writer-per-ledger-row via transactions + optimistic locking on mutable docs; derived values (stock, outstanding, outstanding-qty) always recomputed/checked from sources | Consistency test suite (Tasks T-16x) |
| NFR-OBS-01 | Observability | Structured logs, request/event IDs, audit trail (FR-XCU-002), alerting on ledger-drift, notification backlog, job failures | Ops runbook review |
| NFR-MAINT-01 | Maintainability | Serverless modular functions (SDD v1.1) with module boundaries matching §7–11; CDK IaC + versioned Aurora migrations; feature flags for staged AI/OCR capabilities | Code/architecture review |
| NFR-COST-01 | Cost guardrail | No architecture choice requiring per-transaction AI spend without a budget cap+fallback (manual path always available) — pricing validated in OD-03/04 spike | Spike report |
| NFR-AWS-01 | AWS service health | API availability inherits API Gateway/Lambda/Aurora behaviour; Aurora Serverless v2 min-capacity configured so festive-peak commits never cold-pause mid-tx; health checks via CloudWatch alarms | Game-day + uptime |
| NFR-AWS-02 | Cost | MVP runs on pay-per-use serverless (Lambda/API GW/SQS/EventBridge/SFN executions, Aurora v2 ACUs, S3, Textract/Transcribe per-unit) with AWS Budgets alerts at 50/80/100% of pilot envelope (amount OD-26) and auto-cleanup of dev resources; Free Tier only if verified eligible (OD-26) — never assumed | Budget reports, T-AWS-16 |
| NFR-AWS-03 | Region feasibility | Single primary Region `ap-south-1` (Mumbai) default (OD-22): verify per-service availability incl. Bedrock models, Location Service, Transcribe `ta-IN` mode, WAF-on-API-GW before committing features; any unsupported service degrades per FR-AWS failure clauses, never blocks core ledgers | Region service matrix (T-AWS-02) |
| NFR-AWS-04 | Async reliability | Every async hop (S3→SFN, Transcribe job, SQS notify, EventBridge rule) has retry + DLQ + alarm; poison messages never lose business writes (Aurora tx first, events after via outbox) | Failure tests TC-AWS-* |
| NFR-AWS-05 | Security baseline | Per-function IAM least-privilege, KMS SSE on S3/Aurora, Secrets Manager for provider keys, WAF managed rules + throttling on public API stages, single Business Cognito pool with scoped EUM SMS caller role (no Admin pool) | IAM/WAF tests T-AWS-13/14 |

## 13. User journeys and use cases

Each UC: **Actors · Preconditions · Main flow · Alternate/Exception flows**. Business rules (§14) and FRs are cited, not repeated.

### UC-01 Retailer onboarding to first inventory (Modules 1–2) — P-A1,P-A5
- **Actors:** Retailer, System (automatic verification). **Pre:** mobile + shop.
- **Main:** select language → mobile OTP (FR-ONB-001) → shop details: type/category/name/location (002) → verification inputs: GSTIN (test registry) or shop photo (003/004) → verify automatically (008): `Verified` → start using K-Assist; catalogue search/manual add or register-photo init with per-line review (FR-INV-002/003, FR-CAT-006) → set selling prices (FR-CAT-005) + thresholds (FR-LOW-001) + shelf locations (FR-LOC-001) → inventory ready.
- **Alternate:** non-GST shop verifies via photo+name+location; mismatched/uncertain submission is flagged `Requires Review` with reasons → user corrects and resubmits (no human queue); OCR illegible lines fall back to manual entry per line.

### UC-02 Voice sale deduction during billing (Module 3A) — P-A2,P-A3,P-A5
- **Pre:** inventory initialised; mic permission. **Main:** push-to-talk (FR-VOI-001) → speak items → draft (003) → alias/variant resolution (004) → confirm high-confidence, resolve ambiguous → `Sale` movements deduct (005) → low-stock flag may raise (FR-LOW-002).
- **Exceptions:** noise/overlap → repeat/type; permission denied → manual deduction (INV manual path); mistaken deduction → reversal (FR-VOI-006/FR-INV-008). No ambient capture at any point.

### UC-03 Off-peak purchase update, manual + OCR (Module 3B) — P-A1,P-A6
- **Main:** retailer photographs supplier register / types entries → extract+resolve → per-line review → confirm → `Purchase` movements (FR-INV-005/006). **Exception:** uncertain lines held for review; duplicates merged only explicitly.

### UC-04 Preventive replenishment via bidding (Modules 4–8) — P-B1…B4,P-D1…D3
- **Pre:** Low flag (or retailer foresight); retailer+suppliers Verified. **Main:** Replenish → request+window (FR-BID-001) → publish to eligible suppliers (002/DIS-001) → bids with available qty/price/delivery (003) within window (004) → cards with shortfall+estimated margin (006) → retailer accepts 94-of-100 / follow-up / rebid / cancel (007/008) → order frozen (ORD-001) → supplier accepts (002) → location shared (SHR-001) → dispatch partial loads (ORD-006) → retailer full/partial receipts (DEL-003/004) stock-by-receipt (INV-007) → discrepancies if any (DEL-006/007) → split cash/UPI records+acknowledgements → outstanding derived (PAY-002…004) → two-way reviews (REV-001/002).
- **Exceptions:** no bids → "No bids — Cancel / Re-run" (BID-008); supplier rejects/expires/cancels → retailer options (ORD-002/005); damaged/short goods → discrepancy without auto-fault (DEL-006/007, BR-14).

### UC-05 Emergency replenishment (stock-out) — P-B1,P-B4
- Like UC-04 from Out-of-Stock entry (FR-LOW-004) with ASAP urgency; identical bidding/order/receipt/payment guarantees. Emergency never bypasses receipt-verification or margin-honesty rules.

### UC-06 Staff shelf assistance (Module 10) — P-C1
- **Pre:** staff membership+locations set. **Main:** staff searches name/alias/brand/category (FR-LOC-002) → location (+stock if permitted) (LOC-003). **Exception:** ambiguous brand/size → candidate list; no permission → location-only answer.

### UC-07 Corrections & reconciliation (Module 9) — P-A6
- **Main:** open listing → latest-five (FR-INV-008) → correct/reverse via compensating movement with reason → balances restore, originals retained. Periodic physical count → adjustments (FR-INV-009).

### UC-08 Verification flags & ops queues (no login) — P-A6,P-D3
- **Main:** automatic evaluation writes Verified/flagged results with reasons (FR-ONB-005) and notifies the applicant; flagged submissions appear in the ops-console verifications queue (local demo, unauthenticated) alongside catalogue/alias/image approvals (ADM-002) and review/discrepancy queues (ADM-003). Demo actions are reasoned/audited in local state; production ops authorization is OD-28.

## 14. Business rules (normative) and status vocabularies

**Business rules**
- **BR-01** Orders, acceptances and dispatches add **zero** stock. Only retailer-verified `DeliveryReceipt` quantities add stock (FR-INV-007).
- **BR-02** Partial receipts add exactly the verified received quantity; Outstanding per FR-ORD-007.
- **BR-03** Available Stock equation (FR-INV-001) is the sole stock definition; projections must reconcile to the ledger.
- **BR-04** No silent insertion: voice/OCR/purchase/receipt results below confidence or unreviewed never commit.
- **BR-05** Explicit capture only: microphone/location require permission + explicit activation; no ambient listening, no diarization claims (FR-VOI-001/007).
- **BR-06** Corrections preserve originals everywhere (inventory compensating movements; payable adjustments; payment dispute states; review versions). Original rows are never edited/deleted.
- **BR-07** Idempotency: retried commits (same key) apply effects once, across inventory, bids/orders, receipts, payments, notifications.
- **BR-08** Alias mismatch guard: aliases resolve canonical identity but never override incompatible brand/variant/pack-size/unit/category; ambiguity → candidates.
- **BR-09** Frozen commerce: selected bid terms freeze into the order; no silent post-selection price/qty changes (FR-BID-005). Bid prices + accepted terms remain traceable to bid version.
- **BR-10** Margin honesty: cards show purchase price vs configured selling price, gross margin % = (SP−PP)/SP×100, markup % = (SP−PP)/PP×100, labelled "Estimated margin (not guaranteed profit)"; missing SP → "not configured". **BR-10b** Multi-supplier fulfilment only with explicit retailer consent as separate orders.
- **BR-11** OTP ≠ business proof. Business verification is automatic (FR-ONB-005): GSTIN checked against the registry/production port when provided; without GSTIN, shop photo + name + location together verify. GSTIN is never mandatory for non-GST businesses, and a shop photo alone never substitutes for OTP.
- **BR-12** Verification gate: only `Verified` businesses fully transact (publish-for-bids, bid, accept orders, acknowledge payments); flagged (`Requires Review`, incl. pharmacy regulatory gate) businesses may prepare catalogue/inventory but cannot transact until correction + resubmission evaluates `Verified`. Suspension blocks new transactions, preserves history.
- **BR-13** No forecast claims without defined method + sufficient data (FR-LOW-005).
- **BR-14** Discrepancies/reviews are allegations/records, not proven violations, until resolution/moderation records an outcome.
- **BR-15** **Pharmacy guardrail:** grocery workflows must not be assumed sufficient for pharmacy. Until OD-06 legal/regulatory validation (licences, schedule/prescription products, storage, catalogue controls, sale restrictions), pharmacy category remains gated (`Requires Review`/restricted catalogue) — see §19.
- **BR-16** Settlement rule: Outstanding = CurrentPayable − ΣAcknowledgedPayments; `Recorded` ≠ settled; disputes freeze settlement effect of the disputed amount. Cash/UPI truth is party-acknowledged, never platform-verified in MVP.
- **BR-17** Server time is authoritative for deadlines (bidding window, acceptance deadline, OTP expiry); client clocks never extend windows.
- **BR-18** Every state transition is history-appended with actor (human or `System` for automatic evaluation)+timestamp+reason; invalid transitions are rejected server-side with the current state returned.

**Status vocabularies (single source; SDD reuses verbatim)**
- Verification: `Verified | Requires Review` (written by automatic evaluation FR-ONB-005; `Pending|Rejected` legacy DB enum values only) (+ account `Active|Suspended` orthogonal).
- Procurement Request: `Draft | Open for Bids | Closed (Bidding Ended) | Awarded (Order Created) | Cancelled | Completed` (Completed when all its orders/request remainders terminally resolved).
- Bidding Round: `Open | Closed | Superseded`. Supplier Bid: `Submitted | Withdrawn | Selected | Expired | Rejected (post-selection)`.
- Order: `Pending Supplier Acceptance | Accepted | Rejected by Supplier | Expired (No Response) | Cancelled (by Retailer|Supplier) | Partially Received | Fully Received | Completed | Completed by Adjustment` (last two terminal; Completed = received+adjusted outstanding zero and payable settled-or-outstanding-tracked — payment state remains separate per BR consistency rule 10 in SDD).
- Delivery (load): `Prepared | Dispatched | Out for Delivery | Delivered to Shop (supplier-claimed) | Receipt Confirmed (Full|Partial) | Issue Reported`.
- Discrepancy: `Open | Responded | Resolved | Escalated | Closed`.
- Payment: `Recorded | Acknowledged | Disputed | Reversed-by-Agreement` (reversal only via new compensating record, BR-06).
- Review moderation: `Published | Flagged | Hidden | Removed`.
- Inventory item flag: `In Stock | Low | Out of Stock` (derived from threshold+balance, not stored lifecycle).

## 15. Data-requirements summary (detail in SDD §8–9)

System of record entities: User, RetailerProfile, SupplierProfile, Shop, BusinessVerification (incl. `verification_method`, `flag_reasons[]`), GstinRegistry (GSTIN lookup cache/test seed, FR-ONB-009), ShopMembership, Product (canonical), ProductVariant/SKU, ProductAlias, ProductImage, ShopVariant (retailer selling price/threshold/location binding), Inventory (projection), InventoryMovement, InventoryAdjustment(= movement subtype; reconciliation session), ShelfLocation (history), VoiceSaleDraft(+Item), OcrReviewBatch(+Line), ProcurementRequest(+Item), BiddingRound, SupplierBid(+Item), Order(+Item+StatusHistory), Delivery(+Item), DeliveryReceipt(+Item), DeliveryDiscrepancy(+Response/Resolution), PaymentTransaction, PaymentAcknowledgement(via status+actor fields/history), PayableAdjustment, Review(+Version), ReviewReport, Notification, AuditEvent, IdempotencyKey store. Requirement: every FR's stored facts above must be representable without loss; derived values (stock, outstanding qty/balance, payable-current, ratings aggregates) are computed from sources and never the sole copy. Full PK/FK/index/constraint design: SDD §8.

## 16. External interface requirements

| Interface | Requirement |
|---|---|
| Mobile app ↔ API | HTTPS REST/JSON (SDD §9 recommends; contract = SDD API catalogue). All mutations carry idempotency keys; all lists paginated; errors structured `{code,message,currentState?}`. |
| OTP provider | Send/verify OTP; expiry/attempt limits server-enforced; provider failure degrades to retry guidance, never bypass (OD-02). |
| GSTIN verification (production, FR-ONB-009) | Live GSTIN status/legal-name/trade-name lookup via GSTN through a licensed GSP port; results cached in `gstin_registry`. Test-seed registry until procured; provider outage flags, never verifies. |
| STT engine | Streaming/batch Tamil+English (engine TBD by spike OD-03); confidence+alternatives returned; timeout → draft-for-review, never auto-commit. |
| OCR engine | Handwritten Tamil/English lines + quantities; line-level confidence + crops; engine TBD (OD-04); manual path always available. |
| Maps/geolocation | Device location + address geocoding; manual fallback mandatory (FR-SHR-002); precise location shared order-scoped only. |
| Push/SMS | Push via platform service; SMS only for OTP/critical verification (cost-gated, OD-02); inbox is record (FR-NOT-002). |
| Object storage | Shop/register/product/discrepancy photos with signed, expiring access URLs; moderation before canonical display. |
| Ops console | Local demo web shell, **no login** (unauthenticated; demo state only). Production authorization model for ops actions is OD-28 — do not deploy publicly until decided. Server-side gates (suspension, verification, moderation states) apply regardless of console clicks. |
| Payment gateway | **None in MVP.** UPI reference is free-text record only; no claim of verification. Future integration = new SRS revision. |
| AWS platform (v1.1/v1.2) | Cognito **Business pool only** (identity + EUM SMS direct OTP; no Admin pool), API Gateway + WAF (edge), Lambda (logic incl. automatic verification), Aurora Serverless v2 PostgreSQL (record), S3+KMS (documents), Textract/Transcribe (AI ports, language-gated OD-23/24), Bedrock (optional assist OD-25), EventBridge/SQS/SFN (events/workflows), SNS (fan-out), Location Service (geocode), CloudWatch/X-Ray (ops), Secrets Manager/IAM (security), CDK (IaC), Amplify (ops-console demo hosting only, no auth). Full contracts: SDD §28–30, `AWS_UTILIZATION_MATRIX.md`. All AWS calls server-side only; clients hold Cognito tokens + presigned S3 URLs, never AWS keys. |

## 17. Security and privacy requirements

RBAC matrix (summary; enforcement detail SDD §10/§24): RetailerOwner (full shop), Staff (permission-scoped subset; no payments by default), Supplier (own bids/orders/payments), DeliveryPersonnel (order-scoped delivery only, FR-DEL-002). **There is no Administrator principal** (v1.2): verification is automatic (System actor), and the ops console is unauthenticated demo tooling, never a production authorization boundary (OD-28). Rules: shop-level isolation on every query (retailer/supplier ownership + membership resolved server-side from Cognito `sub` → Aurora, never from client claims); verification-status and suspension gates on every transact endpoint (BR-12); order-scoped location (FR-SHR-001); payment parties-only (FR-PAY-008); documents/photos private-by-default with logged access; OTP/token security (NFR-SEC-01); explicit mic/location consent (FR-SHR-002); input validation on money/quantities (integers/paise, no negative payments, qty bounds); audit-logged payment/inventory/system-evaluation corrections. Data-retention/deletion (photos, location, audio retention — default: audio discarded after draft resolution unless OD-21 decides otherwise) must be set pre-launch.

## 18. Validation, error-handling and acceptance approach

**Validation:** server-side re-validation of every client claim (deadlines BR-17, eligibility BR-12, variant identity BR-08, money arithmetic, state-machine legality BR-18). Quantities/prices: non-negative integers (paise for money), bounded; duplicate keys rejected idempotently; file uploads type/size-scanned. **Errors:** structured codes for `BiddingClosed`, `InvalidTransition(currentState)`, `NotVerified`, `InsufficientIdentity(candidates)`, `Conflict(version)`, `IdempotentReplay(originalRef)`, `PaymentDisputeRequired` — each with user-actionable Tamil/English message. **Acceptance:** per-FR ACs above + §13 UC walkthroughs + normative numeric examples (94/100 shortfall; 60+30+10 receipts; ₹10,000−₹4,000−₹2,000 split; Toor Dal aliases; 500 g≠1 kg) executed as automated/system tests (Tasks §17 test strategy). No FR is accepted on UI inspection alone where ledger effects exist — ledgers must be queried.

## 19. MVP scope, staged scope and traceability

**MVP (coherent end-to-end demo):** FR-ONB-001…005,008 (+009 port contracts/test-seed mode); FR-CAT-001…006 (seed catalogue); FR-INV-001…003,005,007,008,010; FR-VOI-001…006,008 (validated-language scope per OD-03; manual fallback); FR-LOW-001…004; FR-DIS-001/002; FR-BID-001…008,010; FR-ORD-001…008; FR-DEL-001,003…009; FR-PAY-001…006,008; FR-REV-001…004; FR-LOC-001…003 (+INV-004); FR-SHR-001/002; FR-NOT-001…004 (inbox+push best-effort); FR-ADM-001…003,005 (ops-console demo equivalents, minimal; no admin login); FR-XCU-001…004; FR-AWS-001…012 core subset (Cognito, API GW/Lambda, Aurora, S3, EventBridge/SQS/SFN, SNS, CloudWatch/X-Ray/IAM/KMS/Secrets/CDK; Textract/Transcribe language-gated per OD-23/24, Bedrock flag-off per OD-25).
**Staged (designed-for, later):** advanced handwriting OCR quality (INV-002/006 full-auto-assist), robust multilingual voice + FR-LOC-005, multi-supplier split UX polish (BID-007 follow-up tooling), advanced composite reputation + FR-REV-005/006 polish, structured dispute mediation amounts (DEL-007 full), demand forecasting (LOW-005 forecast form), production GSTN/GSP GSTIN verification + photo machine checks (FR-ONB-009; test registry in MVP), analytics/reporting beyond statements, PDF export, payment-gateway integration, delivery-personnel accounts (DEL-002), pharmacy enablement (post-BR-15 validation). Rationale per item is dependency/complexity/value in Tasks §15 — staging never removes the concept, only its activation order.
**Pharmacy:** category selectable at onboarding, but catalogue/transactions for regulated products stay gated until OD-06 completes a regulatory requirements addendum (licence verification, product schedules, prescription handling, storage/expiry, restricted-sale rules). MVP pilot recommendation: grocery-first.

**Traceability matrix (pain → FR → SDD → Tasks → Test).** SDD section refs are to `SYSTEM_DESIGN.md`; test IDs defined in `IMPLEMENTATION_TASKS.md` §17.

| Pain | FRs | SDD | Tasks | Tests |
|---|---|---|---|---|
| P-A1/A5/A6 | CAT-002/003, INV-001…003,008,009 | §8,§12 | T-04x,T-05x | TC-CAT-01…, TC-INV-… |
| P-A2 + voice (A3) | VOI-001…008, XCU-001/003 | §13 | T-06x | TC-VOI-… |
| P-A4/B1 (LOW) | LOW-001…004, BID-001 | §15 | T-08x | TC-LOW-… |
| P-B2/B3 (DIS/BID) | DIS-001…004, BID-001…010 | §15,§16 | T-09x,T-10x | TC-BID-… |
| P-B4/D1 (ORD/DEL) | ORD-001…008, DEL-001…010, SHR-001 | §16,§17 | T-11x,T-12x | TC-ORD/DEL-… |
| P-D2/D3 (PAY/REV) | PAY-001…008, REV-001…006 | §18,§19 | T-13x,T-14x | TC-PAY/REV-… |
| P-C1 (LOC) | LOC-001…004, ONB-006 | §21 | T-15x | TC-LOC-… |
| A1 OCR init/purchase | INV-002,INV-005,INV-006 | §14 | T-07x | TC-OCR-… |
| Cross-cutting | NOT-001…004, ADM-001…005, XCU-001…005, ONB-001…008 | §10,§20,§22–24 | T-02x,T-16x,T-17x | TC-XCU/NOT/ADM/ONB-… |

## 20. Acceptance criteria (system level)

Release MVP only when: (1) UC-01…UC-07 pass end-to-end on pilot-like data including Tamil aliases; (2) all Must FR ACs verified by automated/API/ledger tests (not screenshots); (3) normative numeric examples (§18) pass; (4) authorization matrix tests pass (cross-shop, cross-order, staff/payment, location-sharing negatives included); (5) offline/retry/idempotency tests pass; (6) pharmacy remains gated per BR-15 or OD-06 addendum shipped. Deferred-scope absence is not a failure; deferred-scope *presence as half-claims* (e.g. forecast copy, diarization copy, verified-cash copy) is a failure.

## 21. Open decisions and assumptions register

| ID | Question/assumption | Default until decided | Impact if wrong |
|---|---|---|---|
| OD-01 | Platform: Android-first vs cross-platform? | Cross-platform mobile (Flutter/React Native class — SDD §26) | Cost/timeline; voice/camera APIs differ natively |
| OD-02 | OTP/push/SMS vendors + costs? | Buy commodity OTP+push; inbox is record | Login/notification reliability+cost |
| OD-03 | STT engine, Tamil accuracy, offline? | Spike first; cloud STT + manual fallback; assume **no** offline Tamil | VOI scope/quality |
| OD-04 | OCR handwriting quality bar? | MVP: per-line review of all lines; spike measures | INV-002/006 effort |
| OD-05 | Seed catalogue size/categories for pilot? | ~200–500 festive grocery SKUs, admin-curated + alias seed | Demo credibility |
| OD-06 | Pharmacy regulatory requirements? | Gated (BR-15); grocery-first pilot | **Legal** — do not enable blindly |
| OD-07 | GSTIN verification mechanism available? | **Resolved (v1.2):** automatic registry lookup — TEST_SEED registry in dev/test (migration 0002); production via GSTN through a licensed GSP port (FR-ONB-009, procurement pending) | ONB-003/005/009 effort |
| OD-08 | Delivery-personnel accounts in MVP? | Supplier-proxy updates; same data model | DEL-002 scope |
| OD-09 | Negative-stock policy + voice-draft expiry? | Warn+allow-with-flag; draft expiry configurable (SDD §11) | INV/VOI behaviour |
| OD-10 | History maturity for insights? | Factual rates only, labelled windows | LOW-005 |
| OD-11 | Service-area representation? | Geo-point+radius (+named areas later); SDD §15 | DIS-001 |
| OD-12 | Bidding/acceptance window defaults+mins/maxs; cards during window? | Defaults in SDD §15; cards after close | BID fairness/UX |
| OD-13 | Supplier-cancel reason list? | SDD §16 default list, admin-editable (ADM-005) | ORD-005 |
| OD-14 | Extra-received qty payable? | Recorded, payable unchanged until supplier accepts charge | DEL-003/PAY-001 |
| OD-15 | Auto-expiry of stale outstanding qty? | Off; explicit adjustment only | DEL-008 |
| OD-16 | Credit (overpay) application to future orders? | Display-only in MVP | PAY-007 |
| OD-17 | Review timing/edit window? | After first verified receipt; editable till order closed | REV-001 |
| OD-18 | Retention: location, photos, audio, logs? | Audio discard post-draft; location order-scoped expiry; photos per dispute retention — set pre-launch with privacy review | Legal/trust |
| OD-19 | Pilot scale/performance targets? | NFR proposed targets (§12) | Sizing/cost |
| OD-20 | Accessibility standard level? | WCAG 2.1 AA key flows (proposed) | LOC/A11Y effort |
| OD-21 | Audio retention for quality improvement? | Discard by default; opt-in only | Privacy/ML data |
| OD-22 | AWS Region + per-service availability (Bedrock, Location, WAF, Transcribe modes)? | `ap-south-1`; verify matrix T-AWS-02 before enabling gated features | FR-AWS-004/005/007 scope |
| OD-23 | Transcribe `ta-IN` accuracy in chosen mode (batch vs streaming)? | Spike T-060/T-AWS-09; hybrid fallback if weak | VOI quality |
| OD-24 | Textract language/handwriting coverage for pilot documents? | English printed → Textract; Tamil handwriting → alt-OCR/human route (FR-AWS-003) | INV-002/006 effort |
| OD-25 | Enable Bedrock assist in MVP? | Built behind flag, OFF until privacy+cost review | FR-AWS-005 |
| OD-26 | Pilot AWS budget envelope + Free Tier eligibility? | Budgets alarms on; measure staging month-1, then set envelope | NFR-AWS-02 |
| OD-27 | Amplify scope (admin hosting only vs client libs)? | Ops-console demo hosting only, **no auth config** (Admin login removed v1.2); mobile native networking stays direct-to-API-GW | T-AWS-07 |
| OD-28 | Production authorization model for ops actions (suspend, catalogue/review moderation, platform config) now that Admin login is removed? | **Undecided — ops tooling stays local demo only; do not deploy publicly** until decided (options: reinstated staff IdP/pool, break-glass runbook-only actions, or drop live ops actions) | FR-ADM-*, NFR-AWS-05, T-AWS-07/13 |

*End of SRS. Next: `SYSTEM_DESIGN.md` explains how each requirement above is implemented; `IMPLEMENTATION_TASKS.md` sequences the build.*

