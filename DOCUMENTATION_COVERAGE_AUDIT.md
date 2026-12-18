# Documentation Coverage Audit
## Festive Retail Operations & Nearby Supplier Procurement Platform (K-Assist)

| Field | Value |
|---|---|
| Audit of | `SRS.md` (KASSIST-SRS-001) · `SYSTEM_DESIGN.md` (KASSIST-SDD-001) · `IMPLEMENTATION_TASKS.md` (KASSIST-TASKS-001) |
| Method | Independent clause-by-clause check of every module/workflow/rule in the master prompt against the three documents; ID/status/entity consistency cross-read. Gaps found are listed honestly below — nothing is marked covered by assertion alone. |

## 1. Requirements coverage (master prompt Part 4/5/6 → SRS)

| Master-prompt clause | SRS location | Verdict |
|---|---|---|
| M1 onboarding 10 steps + verification rules (OTP≠proof, GSTIN optional, photo=evidence, 4 statuses) | FR-ONB-001…008, BR-11/12 | ✅ Covered; no GST API assumed (OD-07) |
| M2 catalogue many-to-one aliases (Toor Dal example), brand/variant/pack separation, photos, register-photo init with review, no silent OCR | FR-CAT-001…007, FR-INV-002, BR-04/08 | ✅ Covered incl. normative examples |
| M3A voice pipeline (push-to-talk, STT, resolver, confirm, correction; no ambient/diarization) | FR-VOI-001…008, BR-04/05 | ✅ Covered; diarization explicitly negated (VOI-007) |
| M3B manual + register/receipt OCR purchase | FR-INV-005/006 | ✅ Covered |
| M3C delivery stock gate + quantity distinctions + equation + ledger | FR-INV-001/007, BR-01…03 | ✅ Covered |
| M4 low-stock thresholds, dashboard priority, preventive+emergency, no false forecasting | FR-LOW-001…005, BR-13 | ✅ Covered |
| M5 request→discovery→bids→cards (all card fields)→94/100 shortfall (4 options)→rebid/no-bids→freeze/deadlines | FR-DIS-001…004, FR-BID-001…010, BR-09/10 | ✅ Covered; margin formulas defined, "not guaranteed profit" mandated |
| M6 order create/accept/reject, retailer+supplier cancellation (dropdown reason), history | FR-ORD-001…008 | ✅ Covered |
| M7 dispatch→Full/Partial receipt→multi-load 60+30+10→discrepancies/photos→location sharing | FR-DEL-001…010, FR-ORD-006/007, FR-SHR-001 | ✅ Covered; allegation≠proof (BR-14) |
| M8 cash/UPI ledger, split payments (₹10k example), recorded≠acknowledged≠disputed, outstanding derivation, two-way trust factors | FR-PAY-001…008, FR-REV-001…006, BR-16 | ✅ Covered; no gateway in MVP |
| M9 latest-five, edit/reverse, full audit, corrections retain original+actor+reason, reconciliation | FR-INV-008/009, FR-XCU-002, BR-06 | ✅ Covered |
| M10 shelf locations, staff alias search, "Where is shampoo?" | FR-LOC-001…005, FR-INV-004 | ✅ Covered (voice lookup staged Could) |
| Cross-cutting: multilingual, notifications list, RBAC/privacy, reliability/idempotency, business constraints | §12 NFRs, FR-NOT/SHR/XCU, §17, BR-05/17 | ✅ Covered; targets marked proposed (OD-19) |
| Pharmacy caution (Part 10.3) | BR-15, OD-06, §19 | ✅ Gated — explicitly *not* assumed grocery-equivalent |
| SRS structure (ISO 29148-ish, 22 items, FR format, traceability, MVP/deferred, open questions) | SRS §1…21 | ✅ Covered |

**Known SRS gaps/weaknesses (accepted, tracked):** (1) FR-LOC-005 voice staff lookup is thin (Could) — acceptable staging. (2) FR-ADM-004 suspicious monitoring is intentionally flag-only; any scoring is future work. (3) Exact window defaults, retention periods, scale targets are ODs with SDD defaults, not validated values. No master-prompt workflow is absent from the SRS.

## 2. Design coverage (Part 7 → SDD)

All 27 SDD headings present (§1 arch overview … §27 risks). Mandatory entities: all 27 listed entities modelled in §8 (InventoryAdjustment = typed movements + reconciliation session; PaymentAcknowledgement = status+actor+events; OutstandingBalance = derived §18 — each mapping stated, not dropped). Consistency rules C-01…C-10 (§5) map 1:1 to prompt rules 1–10 with enforcement points. State machines for verification/request/round/bid/order/delivery/discrepancy/payment/review in §16 with invalid-transition handling (409 + currentState, BR-18). Voice (§13), OCR (§14), bidding (§15), receipt ledger (§17), payment ledger (§18), reputation (§19), notifications (§20), location (§21), error/recovery (§22), audit (§23), security (§24), deployment (§25), tech choices+alternatives+costs (§26) all present. AWS treated as optional mapping (§25), not forced. **Gap:** diagrams are textual (Mermaid-ready) rather than rendered graphics — deliberate for reviewability in text; teams should render SDD §3/§4/§7 into diagrams at kickoff without changing semantics.

## 3. Task coverage (Part 8/9 → Tasks)

Roadmap groups 1–17 all present (T-010…T-172): foundation, auth/onboarding, catalogue, inventory setup, voice, manual+OCR, low-stock, discovery, bidding, orders, delivery, payment, trust/reviews, staff, notifications/admin/security, testing (§16), deployment/demo (§17). Every task carries Desc/Req/Dep/Deliverable/AC/Priority/Complexity/Owner; disciplines separated by owner tags (FE/BE/DB/AI-ML/INFRA/QA/DOC). Critical path (§18) matches the mandated chain with voice/OCR as parallel branches after catalogue→ledger. Testing strategy includes all 12 mandated test types with edge cases (deadline races, rollback injection, replay×3, authz negatives). MVP vs staged (§18) mirrors SRS §19 with rationale. **Gap:** estimates are T-shirt sizes pending spikes/ODs — plan durations only after T-060/T-070 reports and OD-01/02/05 decisions.

## 4. Consistency audit findings

- Terminology/statuses/IDs: single-sourced in SRS §8/§14, reused in SDD §5/§8/§16 and Tasks Req fields. Spot-checked normative numbers (94/100, 60+30+10, ₹10,000 split, Toor Dal aliases, 500 g≠1 kg) appear identically in SRS FRs, SDD sections and Tasks ACs/tests.
- One cosmetic defect found and fixed at audit: duplicated phrase in SRS OD-13 row (see git/file history); no semantic impact.
- No contradictory transitions found: order "Completed" is quantity-terminal only, payment axis independent (C-10) — stated in both SRS §14 and SDD §16. Bid selection after supplier rejection: SRS FR-ORD-002 defers the re-select-vs-rebid choice to SDD §16 rules (re-select only still-valid bids before acceptance deadline; else new round) — consistent.

## 5. Unresolved assumptions (must decide before/at build)

OD-01 platform/framework · OD-02 OTP/push vendors+costs · OD-03 STT viability/Tamil quality · OD-04 OCR handwriting bar · OD-05 seed catalogue scope · **OD-06 pharmacy regulation (legal — grocery-first pilot until cleared)** · OD-07 GST check availability · OD-08 delivery-personnel MVP? · OD-09 negative-stock/draft-expiry policy · OD-10 insights maturity · OD-11 service-area model · OD-12 window defaults · OD-13 cancel-reason final list · OD-14 extra-qty payable · OD-15 stale-qty auto-expiry (default off) · OD-16 credit application · OD-17 review timing · OD-18 retention (location/photos/logs) · OD-19 scale/perf targets · OD-20 a11y level · OD-21 audio retention. Defaults for all are stated in SRS §21 / SDD — defaults are *proposals*, not decisions.

## 6. Critical risks

1. **AI quality (Tamil STT/OCR in noisy shops, handwritten registers)** — mitigated by spikes + review-everything + manual fallbacks; demo must rehearse fallback.
2. **Pharmacy regulation** — legal exposure if enabled unchecked; BR-15 gate is non-negotiable until OD-06.
3. **Ledger correctness** — the product's trust core; C-05/C-08/C-09 + failure tests are MVP blockers, not polish.
4. **Catalogue/alias data quality** — seed content effort (T-040) is on the critical path and chronically underestimated.
5. **Adoption realities** — low-end phones, patchy networks, busy-hour tolerance; offline/idempotency/usability tests with real shopkeepers gate pilot readiness.

## 7. Recommended implementation sequence

1. **Week-0 decisions+spikes:** OD-01/02/05 picks; T-060/T-070 spikes launched day one.
2. **Foundation+core:** T-010…T-014 → T-020…T-022 → T-040/T-041 → T-050…T-052 (manual inventory usable).
3. **Money-path vertical slice:** T-080 → T-090 → T-100…T-102 → T-110/T-111 → T-120…T-122 → T-130…T-132 (the UC-04 demo skeleton with manual stock entry).
4. **Intelligence branches:** T-061…T-063 (voice) ∥ T-071 (OCR) behind flags.
5. **Trust+ops:** T-140/T-141, T-150/T-151, T-160/T-161, T-162, T-170…T-172 → festive demo (T-171) with fallback rehearsal.

**Audit verdict:** Documentation is implementation-ready modulo the OD register. No critical master-prompt workflow is missing; all residual unknowns are named, defaulted and owned by tasks — none silently invented.

---

# AWS REVISION AUDIT (v1.1)

## A. Product completeness re-audit (original workflows intact after AWS revision)

Re-checked against SRS FRs (unchanged IDs) + SDD §6/§7/§16 + Tasks: onboarding ✅ (Cognito added *below* FR-ONB, verification still separate) · catalogue/aliases ✅ (Lambda/Aurora resolver, Bedrock optional-advisory only) · register OCR ✅ (S3→SFN→Textract-gated/alt/human→review; Tamil handwriting gap explicitly routed, never claimed as Textract) · voice sales ✅ (Transcribe-gated + hybrid/manual fallback; BR-04/05 intact) · manual purchase ✅ · low-stock ✅ (EventBridge edge+sweep, episode dedupe) · discovery ✅ (Location geocode-write-time only; Aurora eligibility authoritative; precise location still order-scoped) · bidding/rebidding/partial-availability ✅ (Scheduler+lazy deadlines, frozen terms) · orders ✅ (SFN mirrors Aurora; Aurora decides) · multiple receipts ✅ (per-load txs) · discrepancies ✅ (allegation≠proof preserved) · cash/UPI ledger + split + two-party acknowledgement ✅ (recorded≠acknowledged; AWS never claims cash verification) · corrections/audit ✅ (Aurora ledger is truth; CloudWatch explicitly not a substitute) · staff assistance ✅ · reviews/reputation ✅ (transaction-gated facts). **No business rule (BR-01…18) was altered by the AWS revision** — FR-AWS-001…012 only bind implementations and failure behaviour.

## B. AWS integration audit (per service: required? clear? integrated? tasked? tested? demonstrable? failure? cost?)

| Service | Required | Clear owner | Integrated with | Task | Test | Demo | Failure | Cost |
|---|---|---|---|---|---|---|---|---|
| Cognito | ✅ identity | ✅ pools | API GW, Aurora | T-AWS-03 | TC-AWS-02 | S1 | ✅ SRS FR-AWS-001 | ✅ matrix |
| API Gateway+WAF | ✅ edge | ✅ | Lambda, Cognito | T-AWS-06/13 | TC-AWS-01/02 | S1–4 | ✅ | ✅ |
| Lambda | ✅ logic | ✅ per-module | Aurora/AI/events | T-AWS-06+features | TC-AWS-01/03 | S1–4 | ✅ SFN/SQS retry | ✅ |
| Aurora Serverless v2 | ✅ record (D-DB-01) | ✅ | Lambda, PITR | T-AWS-04 | TC-AWS-05/06 | S1–4 | ✅ 503/no partial | ✅ ACU |
| S3+KMS | ✅ documents | ✅ §29 layout | SFN, presign | T-AWS-05 | TC-AWS-02 | S1/S2 | ✅ pending-state | ✅ lifecycle |
| EventBridge+Scheduler | ✅ events/deadlines | ✅ catalogue | SQS/SFN/SNS | T-AWS-08 | TC-AWS-03 | S3 | ✅ lazy backstop | ✅ |
| SQS+DLQ | ✅ async durability | ✅ queues | Lambda consumers | T-AWS-08 | TC-AWS-03 | poison demo | ✅ DLQ alarm | ✅ |
| Step Functions | ✅ OCR+order | ✅ 2 workflows | Lambda states | T-AWS-11 | TC-AWS-03/05 | S1/S3 | ✅ Catch/retry | ✅ transitions |
| SNS | ✅ fan-out hints | ✅ topics | Dispatcher, inbox | T-AWS-12 | TC-AWS-03 | S3/S4 | ✅ inbox truth | ✅ |
| Textract | ✅ (gated EN printed) | ✅ SFN branch | S3, resolver | T-AWS-10 | TC-AWS-04 | S1 variant | ✅ alt/human route | ✅ per-page caps |
| Transcribe | ✅ (gated ta/en) | ✅ job pipeline | S3, parser | T-AWS-09 | TC-AWS-04 | S2 | ✅ hybrid/manual | ✅ per-min caps |
| Location Service | ◐ secondary | ✅ write-time geocode | Aurora cache | T-AWS-14 | TC-AWS-04 | S3 setup | ✅ manual pin | ✅ write-time only |
| CloudWatch+X-Ray | ✅ ops (not ledger) | ✅ §23 planes | All services | T-AWS-15 | TC-AWS-05 | dashboards | ✅ buffered | ✅ sampled |
| IAM/KMS/Secrets | ✅ guardrails | ✅ per-function | CDK, Lambda | T-AWS-01/13 | TC-AWS-02 | deny-tests | ✅ fail-closed | ✅ |
| CDK | ✅ IaC | ✅ stacks | CI, all AWS | T-AWS-01 | TC-AWS-01 | fresh deploy | ✅ alias rollback | ✅ $0 |
| Amplify | ◐ secondary | ✅ admin hosting | API GW admin | T-AWS-07 | UC-08 | S1 admin | ✅ API unaffected | ✅ |
| Bedrock | ◐ optional flag-off | ✅ advisory only | Resolver hook | T-AWS-17 | TC-AWS-04 | S2 assist | ✅ deterministic fallback | ✅ flag=$0 |

**Decorative integrations removed:** DynamoDB-as-record, MSK/ECS/EKS, Cognito-as-verification, Bedrock-as-extractor, Location-as-eligibility-engine, public S3 — all explicitly rejected with reasons (SDD §26/§28, Matrix §2). **Missing opportunities considered, not forced:** RDS Proxy vs Data API left as T-AWS-04 spike decision (either fits); SNS platform-endpoint vs adapter-Lambda left as T-AWS-12 spike; neither inflates the count. **Verdict:** every retained service passes all eight questions; every Core service has a demo scenario.

## C. What changed (v1.0 → v1.1), selected/rejected, minimum, path, risks, approvals

- **Changed:** SRS +FR-AWS-001…012, NFR-AWS-01…05, OD-22…27 (as capabilities with AWS dependencies + failure clauses, not "use Lambda" prose); SDD §§1–5/7/9/10/13/14/15/20/22–26 rewritten AWS-native, §8 bound to Aurora, new §28 (DB decision), §29 (event/SQS/SFN/S3/IaC catalogues), §30 (cost/Region), §31 (AWS risks); Tasks +§19 T-AWS-01…18 + TC-AWS-01…06, infrastructure separated from feature tasks; new `AWS_UTILIZATION_MATRIX.md`. All v1.0 FR/BR/entity/state content preserved (surgical revision, not regeneration).
- **Selected:** Aurora Serverless v2 over DynamoDB (relational ACID/joins/constraints — SDD §28); CDK over SAM (topology/env expressiveness); serverless Lambda over containers (cost/ops at pilot scale); Textract EN-printed-only + alt/human Tamil route; Transcribe batch-first gated by `ta-IN` validation; Bedrock optional flag-off.
- **Minimum demonstrable AWS architecture:** Cognito + API GW/WAF + Lambda + Aurora + S3 + EventBridge/SQS + SFN-OCR + CloudWatch/X-Ray + Budgets + CDK (Scenarios 1–2).
- **Critical path (AWS):** T-AWS-01→02→03/04/05→06→08→(09∥10)→11→12→15/16, interleaved with business path T-040→041→050→…→121 (matrix §4 in Tasks §19).
- **Unresolved risks:** Transcribe Tamil quality/mode (OD-23) · Textract Tamil gap forces alt-OCR/human cost (OD-24) · Bedrock Region/privacy (OD-25) · Aurora cold-pause + connection strategy · pilot budget envelope unknown until staging metering (OD-26) · pharmacy regulation unchanged (OD-06, still gating).
- **Needs user approval:** Region `ap-south-1` single-primary assumption (OD-22) · Bedrock enablement + prompt-data policy (OD-25) · alt-OCR vendor spend if Textract-fallback chooses external provider (OD-24) · pilot budget envelope (OD-26) · Amplify scope (OD-27). Defaults in docs are proposals until approved.
