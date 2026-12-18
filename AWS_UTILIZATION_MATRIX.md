# AWS Utilization and Evaluation Matrix
## Festive Retail Operations & Nearby Supplier Procurement Platform (K-Assist)

| Field | Value |
|---|---|
| Document ID | KASSIST-AWS-001 |
| Version | 1.0 (v1.1 AWS revision) |
| Rule | A service counts as *integrated* only with implementation task(s) + test(s) + demonstrable evidence below. Diagram presence alone earns nothing. Region default `ap-south-1` (SRS OD-22); all language/Region claims are verification-gated (T-AWS-02). |

## 1. Service matrix

### Amazon Cognito — Core MVP
- **Business problem:** secure OTP identity for retailers/suppliers/staff without building auth.
- **Module:** M1 Onboarding (FR-AWS-001). **Integration:** in = mobile OTP; out = JWT to API Gateway/Lambda; connected to API GW authorizers, Aurora `users.cognito_sub`.
- **Implementation:** Business pool (phone OTP, token lifetimes) + Admin pool (MFA); groups coarse role only (SDD D-AUTH-01). Business verification remains Lambda/Admin — Cognito never verifies GSTIN/shop.
- **Evidence:** live OTP login; unverified account blocked from bidding (Scenario 1 step 1); disabled user denied.
- **Failure:** outage ⇒ login retry message, no bypass; tokens expire ≤60 min.
- **Cost:** MAU + SMS per OTP; control via pool settings/dev-pool teardown. **Tasks:** T-AWS-03 · **Tests:** TC-AWS-02, TC-ONB.

### Amazon API Gateway (+ AWS WAF) — Core MVP
- **Business problem:** single secure, throttled, validated REST edge.
- **Module:** all (FR-AWS-008/012). **Integration:** in = Cognito JWT HTTPS; out = Lambda proxy calls; WAF rules front the stage.
- **Implementation:** REST API, Cognito authorizers (Business/Admin), request models, stage throttles + usage plans, WAF managed rules + rate limit.
- **Evidence:** endpoint latency/throttle behaviour in CloudWatch; WAF sampled requests blocked in game-day.
- **Failure:** Lambda/Aurora error ⇒ structured 5xx; WAF false-positive tuned via sampled logs (exclude-list process).
- **Cost:** per-request + WAF per-ACL/requests; caps via throttles. **Tasks:** T-AWS-06/13 · **Tests:** TC-AWS-01/02.

### AWS Lambda — Core MVP
- **Business problem:** all business logic without always-on servers.
- **Module:** M1–M10 (§6 SDD). **Integration:** in = API GW/SQS/SFN/S3 events; out = Aurora txs, S3 presigns, EventBridge, SNS, Textract/Transcribe/Bedrock/Location calls.
- **Implementation:** per-module functions + shared layers (authz, Aurora tx, idempotency, outbox); per-function IAM roles; X-Ray tracing.
- **Evidence:** CloudWatch invocations/errors per function; kill-mid-stage retry demo (TC-AWS-03).
- **Failure:** throttles/timeouts caught by SFN/SQS retry→DLQ; Aurora tx rollback prevents partial writes.
- **Cost:** requests × duration (GB-s); concurrency caps + Aurora min-ACU discipline. **Tasks:** T-AWS-06 (+each feature task) · **Tests:** TC-AWS-01/03.

### Amazon Aurora Serverless v2 (PostgreSQL) — Core MVP (Decision D-DB-01)
- **Business problem:** relational ACID ledgers (inventory/orders/payments) with joins/constraints.
- **Module:** all persisted modules. **Integration:** in = Lambda txs; out = API reads, PITR backups, nightly replay checks.
- **Implementation:** §8 schema unchanged; KMS encryption; Proxy/Data-API per T-AWS-04; append-only grants.
- **Evidence:** replay=projection audit; 60+30+10 receipt tx; PITR restore drill (TC-AWS-06).
- **Failure:** unavailability ⇒ 503+Retry-After, zero partial writes, local drafts preserved.
- **Cost:** ACU-hours + I/O/storage (only quasi-fixed cost; min-ACU 0 dev). **Tasks:** T-AWS-04 · **Tests:** TC-AWS-05/06, TC-INV/DEL/PAY.

### Amazon S3 (+ KMS SSE) — Core MVP
- **Business problem:** private durable photos/audio with event triggers.
- **Module:** M1 photos, M2/M3 registers/receipts/audio, M7 discrepancy evidence. **Integration:** in = presigned PUTs; out = EventBridge `s3:ObjectCreated` → SFN/SQS; GETs presigned ≤15 min.
- **Implementation:** §29 layout/versioning/lifecycle (audio ≤7-day delete), Block Public Access, prefix-scoped roles.
- **Evidence:** upload→SFN execution visible in console; cross-shop GET denied.
- **Failure:** event loss ⇒ batch stays PendingProcessing, re-check/manual path (photo retained).
- **Cost:** storage + requests; lifecycle caps growth. **Tasks:** T-AWS-05 · **Tests:** TC-AWS-02.

### Amazon EventBridge (+ Scheduler) — Core MVP
- **Business problem:** reliable domain-event routing + deadline/sweep timing without cron servers.
- **Module:** M4 low-stock, M5 bidding deadlines, M6–M8 events, sweeps. **Integration:** in = Aurora outbox/S3/Scheduler; out = SQS, SFN, Lambda, SNS (§29 catalogue).
- **Implementation:** bus `kassist-{env}`, one-shot Scheduler per round deadline, 15-min/nightly schedules; lazy Aurora checks backstop delays.
- **Evidence:** bid closes on time with Scheduler delayed in test (lazy path) — both shown.
- **Failure:** delay ⇒ notifications lag, deadlines still enforced lazily; inbox event-time preserved.
- **Cost:** per-event/schedule (negligible at pilot scale). **Tasks:** T-AWS-08 · **Tests:** TC-AWS-03, TC-BID.

### Amazon SQS (+ DLQ) — Core MVP
- **Business problem:** durable at-least-once buffering between stages.
- **Module:** STT jobs, notify, deadlines, order-events. **Integration:** in = EventBridge; out = Lambda consumers; DLQ→alarm→admin replay.
- **Implementation:** §29 queues, visibility>timeout, max-receives→DLQ, FIFO only for `order-events` (GroupId=orderId).
- **Evidence:** poison-message DLQ + alarm during demo/test.
- **Failure:** consumer errors retry→DLQ; business writes already committed in Aurora (outbox-first).
- **Cost:** per-request (near-free pilot). **Tasks:** T-AWS-08 · **Tests:** TC-AWS-03.

### AWS Step Functions — Core MVP
- **Business problem:** durable multi-stage OCR + order orchestration with retries/waits.
- **Module:** M2/M3 OCR workflow; M6/M7 order lifecycle. **Integration:** in = S3/order events; out = Lambda states, Textract/alt-OCR, SNS; executions mirror Aurora statuses.
- **Implementation:** `RegisterOcrWorkflow` + `OrderOrchestration` (§29; Retry/Catch/Timeout/task-token human step).
- **Evidence:** SFN execution graph live during register upload + order lifecycle (Scenarios 1–3).
- **Failure:** stage failure retries→Catch→batch/order flagged; Aurora unchanged until stage tx commits; divergence checker alarms.
- **Cost:** per state transition; Standard (human waits) over Express. **Tasks:** T-AWS-11 · **Tests:** TC-AWS-03/05.

### Amazon SNS — Core MVP
- **Business problem:** fan-out push/event hints to both parties instantly.
- **Module:** M4/M5/M6/M8 notifications. **Integration:** in = dispatcher Lambda; out = platform push endpoints / push-adapter Lambda. Inbox (Aurora) remains truth.
- **Implementation:** per-party topics, subscription Lambdas (T-AWS-12 endpoint-strategy spike).
- **Evidence:** phone receives bid/payment pushes; SNS-killed test still inboxes.
- **Failure:** SNS failure ⇒ inbox-on-sync only; no ledger impact.
- **Cost:** per-notification/request; topic model avoids per-user topic sprawl cost. **Tasks:** T-AWS-12 · **Tests:** TC-AWS-03.

### Amazon Textract — Core (language-gated)
- **Business problem:** extract printed receipt/register lines+tables without typing.
- **Module:** M3B purchase/register OCR (FR-AWS-003). **Integration:** in = SFN state + S3 object; out = lines/crops/confidence → Lambda normalise/resolve → review batch.
- **Implementation:** `AnalyzeDocument` adapter **only for verified-supported documents (English printed)**. **Tamil handwriting is outside documented Textract support (OD-24)** ⇒ route to alt-OCR port/human transcription inside same SFN.
- **Evidence:** English printed receipt auto-lines in review (Scenario 1 variant); Tamil register shows fallback route — both honest.
- **Failure:** API error/timeout ⇒ SFN retry→`Failed`+manual entry; S3 original kept.
- **Cost:** per-page; per-shop page caps. **Tasks:** T-AWS-10 (+T-070) · **Tests:** TC-AWS-04, TC-OCR.

### Amazon Transcribe — Core (language-gated)
- **Business problem:** Tamil/English speech→text for voice sales.
- **Module:** M3A voice (FR-AWS-004). **Integration:** in = S3 audio via SQS/Lambda job start; out = transcript→parser/resolver→draft.
- **Implementation:** batch jobs default; streaming only if T-AWS-02/T-060 validates `ta-IN`/`en-IN` in `ap-south-1` for that mode (features vary by language/mode — diarization never assumed, FR-VOI-007). Hybrid on-device drafts when cloud path is weak.
- **Evidence:** golden utterances transcribed→drafts (Scenario 2); unsupported-language graceful degradation shown.
- **Failure:** job failure/throttle ⇒ draft NeedsReview/type-to-fix; manual deduction unaffected.
- **Cost:** per-minute; per-shop minute caps + audio lifecycle. **Tasks:** T-AWS-09 (+T-060) · **Tests:** TC-AWS-04, TC-VOI.

### Amazon Location Service — Secondary
- **Business problem:** address→coordinates for nearby-supplier discovery.
- **Module:** M1/M5a (FR-AWS-007). **Integration:** in = shop/service addresses at write-time; out = lat/lng cached in Aurora (eligibility computed in Aurora/Lambda, never per-bid Location calls).
- **Implementation:** geocode Lambda + manual-pin fallback; Region availability verified T-AWS-02.
- **Evidence:** address entered → pin/coords → radius-eligible supplier list changes.
- **Failure:** outage ⇒ manual coords; discovery flagged degraded to admin only.
- **Cost:** per-request geocode (write-time only ⇒ tiny). **Tasks:** T-AWS-14 · **Tests:** TC-AWS-04.

### Amazon CloudWatch + AWS X-Ray — Core MVP
- **Business problem:** prove health, diagnose failures, alarm on drift/DLQ/cost.
- **Module:** cross-cutting (SDD §23 planes 2–3). **Integration:** in = all AWS services; out = dashboards/alarms to operators (never business decisions).
- **Implementation:** log groups per function, metric alarms (DLQ, drift, 5xx, lag), X-Ray sampling API GW→Lambda→Aurora/AI hops.
- **Evidence:** live dashboard + fired test alarm + end-to-end trace of a receipt commit.
- **Failure:** telemetry loss buffers per-service; Aurora audit unaffected (by design).
- **Cost:** logs/traces sampled; retention capped. **Tasks:** T-AWS-15 · **Tests:** TC-AWS-05.

### AWS IAM / AWS KMS / AWS Secrets Manager — Core MVP (security trio)
- **Business problem:** least-privilege, encryption, no keys in code.
- **Module:** cross-cutting. **Integration:** in = CDK; out = Lambda/S3/Aurora/SFN permissions & encryption.
- **Implementation:** per-function roles (prefix/queue/topic-scoped), customer-managed KMS keys (rotation), provider secrets in Secrets Manager (Lambda holds ARNs).
- **Evidence:** deny-tests (cross-shop S3, cross-queue send) pass; key/secrets inventory in console.
- **Failure:** mis-scoped role fails closed (deny) with CloudWatch alarm — availability cost accepted over breach risk.
- **Cost:** IAM/KMS/Secrets near-free pilot (per-key/request). **Tasks:** T-AWS-01/13 · **Tests:** TC-AWS-02.

### AWS CDK — Core MVP
- **Business problem:** reproducible multi-env infra (SAM rejected: CDK expresses this topology/env matrix more safely, SDD §29).
- **Module:** all infrastructure. **Integration:** repo→CI→env stacks (§25).
- **Implementation:** §29 `infra/lib/*` stacks; OIDC deploy roles; Lambda alias promotion.
- **Evidence:** fresh-env `cdk deploy` + teardown demo (TC-AWS-01).
- **Failure:** failed deploy rolls stacks stage-wise; Lambda aliases roll back instantly.
- **Cost:** $0 licences; CI minutes only. **Tasks:** T-AWS-01 · **Tests:** TC-AWS-01.

### AWS Amplify — Secondary
- **Business problem:** hosted admin console + client config without servers.
- **Module:** Admin (FR-ADM-*, OD-27). **Integration:** Git branch→Hosting; console→API GW (Admin pool).
- **Implementation:** Hosting + auth/storage config outputs consumed by console; mobile app does *not* depend on Amplify runtime (direct Cognito/API GW).
- **Evidence:** admin queue from hosted URL; verification decided there (Scenario 1).
- **Failure:** hosting outage ⇒ APIs/data unaffected; console redeploy/new branch restores.
- **Cost:** hosting builds/requests (tiny pilot). **Tasks:** T-AWS-07 · **Tests:** UC-08 E2E.

### Amazon Bedrock — Optional (flag OFF default, OD-25)
- **Business problem:** semantic help for ambiguous extracted product names only.
- **Module:** M2 resolver assist (FR-AWS-005). **Integration:** in = extracted text + candidate list (no photos/audio/PII beyond names); out = rank/explain hints → review UI.
- **Implementation:** Lambda hook behind feature flag + kill-switch; deterministic resolver authoritative; model availability verified T-AWS-02.
- **Evidence:** ambiguous Tamil-English name ranked with explanation; flag-off parity shown.
- **Failure:** throttle/outage ⇒ deterministic result, zero workflow impact.
- **Cost:** per-token only when enabled; hard budget cap. **Tasks:** T-AWS-17 · **Tests:** TC-AWS-04.

## 2. Rejected / excluded (evaluator honesty)

| Service | Why excluded |
|---|---|
| Amazon DynamoDB (as record) | Relational joins + multi-entity ACID + FK/UQ dominate (SDD §28); hybrid duplication unjustified at pilot scale. Revisit only as rebuildable cache if inbox reads hotspot. |
| Amazon ECS/EKS/MSK | Always-on/ops cost with no pilot benefit over Lambda+SQS+EventBridge. |
| Cognito as business verification | Category error (BR-11): OTP proves phone control, not GSTIN/shop ownership. |
| Bedrock/Transcribe/Textract substitutions | Each AI service owns only its extraction job; Bedrock never OCRs/STTs, Transcribe never resolves products. |
| Location Service as eligibility engine | Aurora haversine is authoritative + privacy-preserving; Location only geocodes writes. |
| S3 public/website hosting for business photos | Privacy: private buckets + presigned access only. |

## 3. Demonstration scenarios (single system, four acts)

**Scenario 1 — Register & initialize a retailer:** Cognito OTP login → API GW/Lambda onboarding + S3 shop photo → verification queue (Amplify admin decides) → register photo PUT→S3 → EventBridge→SFN `RegisterOcrWorkflow` (Textract for English printed; Tamil handwriting takes alt/human branch) → Lambda resolver → review batch in Aurora → retailer confirms → Opening movements persisted. *Evaluators see:* Cognito console session, API GW logs, S3 objects, SFN execution graph, Aurora rows.

**Scenario 2 — Voice-driven inventory:** push-to-talk → S3 audio → SQS → Transcribe job (`ta-IN`/`en-IN` as validated) → Lambda parser+resolver → draft confirm → Aurora Sale movements + low-stock edge event. *Fallback act:* mic-denied/noise ⇒ type-to-fix/manual sale, stock unchanged until confirm.

**Scenario 3 — Festive low-stock procurement:** sale crosses threshold → `lowstock.entered` → SNS retailer alert → procurement request → EventBridge Scheduler deadline → supplier bids (cards with 94/100 shortfall) → select → SFN `OrderOrchestration` → supplier accept (location grant) → SNS throughout.

**Scenario 4 — Partial delivery & payment:** dispatch (stock Δ0) → receipts 60+30+10 (atomic Aurora txs, SFN loop advances) → discrepancy branch optional → split cash/UPI records → acknowledge → outstanding derives → SNS + statements reconcile. *Failure act:* kill SNS/push ⇒ inbox still correct; replay a payment ⇒ single effect.

## 4. Minimum demonstrable AWS architecture

Cognito + API GW/WAF + Lambda chassis + Aurora Serverless v2 + S3/KMS + EventBridge/SQS + SFN (OCR workflow; order workflow joins at T-110) + CloudWatch/X-Ray/alarms + Budgets + CDK (Tasks T-AWS-01…06, 08, 11-OCR, 15, 16) running Scenarios 1–2 end-to-end. SNS, Location, Amplify, Textract/Transcribe depth, Bedrock flag deepen Scenarios 3–4. Anything Core without a passing TC-AWS/model spike is *not* claimed as demonstrated.
