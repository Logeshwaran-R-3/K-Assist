# First dev deployment plan (T-AWS-01…18 scope) — PLAN ONLY, not executed

Status: **planned, not deployed.** No step below has been run against AWS.
Batch 0 (2026-12-18): reconciled against `batch-0-reconciliation.md` —
account/Region/bootstrap/OIDC confirmed from evidence; plan ready for
operator approval (OD-26 values, DLT/EUMS inputs, baseline commit).
Batch 2 (2026-12-19): `KassistData-dev` + `KassistEvents-dev` DEPLOYED
and verified live (Aurora available/Data API/encrypted, 53 public tables
after migrations 0001+0002+0003, KMS rotation on, both buckets fully
private, 10 queues, 4 bus rules, 5 schedules, presign/outbox Lambdas
Active). Outputs are recorded in git-ignored `infra/.env.local`.
Batch 3 (2026-12-19): Identity + Compute DEPLOYED in dev-only demo-auth
mode (`--context demoAuth=true` — no EUM params, no SMS; seeded demo
users for Retailer/Supplier/Staff behind the app's 123456 demo OTP).
API live at the stage root; `/health` 200, authenticated `/me` 200 for
all three types, and the full retailer→supplier journey (verification →
catalogue/stock → request → bid → select → accept → dispatch → receipt,
Fulfilled) verified against Aurora. Real-SMS Identity (DLT/EUMS
parameters) remains the production path and is unchanged.
Each step needs explicit operator approval at execution time. This plan
covers the first dev deployment of the stacks that exist today
(`KassistData-dev` incl. Aurora under T-AWS-04 and S3/presign under
T-AWS-05, `KassistEvents-dev`, `KassistIdentity-dev`,
`KassistCompute-dev` under T-AWS-06, `KassistAi-dev` under T-AWS-09/10/14/17,
`KassistWorkflows-dev` under T-AWS-11, and `KassistObservability-dev`
under T-AWS-15/16). The mobile/ops apps stay in labelled
demo mode until the Compute stack's API is deployed and smoke-tested.

## 0. Preflight (no AWS writes)

- [ ] `npm --prefix infra run typecheck` and `npm --prefix infra test` green; `npm test` green.
- [ ] `cdk synth` reviewed diff for all seven stacks (no unexpected resources).
- [ ] Confirm the target account/Region from `region-service-matrix.md` via
      operator env (`CDK_DEFAULT_ACCOUNT` / `CDK_DEFAULT_REGION=ap-south-1`);
      never commit filled `config.js` or parameter values.
- [ ] Confirm spend guardrails for dev: EUM SMS remains in **sandbox**
      ($1.00/month cap, ≤10 verified destination numbers) until a separate
      Service Quotas exit is approved; Budget alarms now exist in code
      (T-AWS-16) but stay **undeployed** until the operator supplies the
      budget amount + alert email (OD-26, no defaults) — deploy
      `KassistObservability-dev` before any SMS spending-threshold raise.
- [ ] Aurora dev sizing: Serverless v2 `minACU 0` (auto-pause), max ACU per
      the pilot envelope; storage/KMS/backup costs are the only idle cost.

## 1. Deploy data stack (KMS + S3 + Aurora Serverless v2)

- Deploy `KassistData-dev` (T-AWS-04 cluster: KMS-encrypted, 7-day backup/
  PITR window, Data API enabled — connection decision below).
- Record outputs: cluster endpoint/identifier, DB secret ARN, docs bucket.
- Apply migrations `0001_init` + `0002_gstin_registry` +
  `0003_aurora_persistence` (in order) against the dev cluster. The cluster
  VPC has no NAT and its security group admits no CI psql, so the dev path
  is the Data API runner `scripts/migrate-data-api.mjs` (Batch 2, see
  `batch-2-readiness.md` §2.1/§6); verify `gstin_registry` TEST_SEED rows
  and run `scripts/check-migrations.mjs`.
  (A Lambda one-shot migrations job is deferred; Data API runner is the dev path.)

**Connection strategy decision (T-AWS-04):** Aurora Data API for dev
Lambda access — no VPC endpoints/NAT fixed cost at dev scale, HTTPS-only.
Revisit RDS Proxy at the load spike (T-AWS-06/T-AWS-14 era) if connection
churn or pool sizing demands it. The cluster's VPC carries no NAT gateway
(`natGateways: 0`); Lambda functions later use the Data API over HTTPS.

## 2. Deploy events stack

- Deploy `KassistEvents-dev` (T-AWS-08 skeleton bus/queues as synthesised).

## 3. Identity stack — GATED on DLT/EUMS registration

`KassistIdentity-dev` cannot deploy without real values (parameters have
no defaults by design): the registered India Sender ID origination ARN and
the TRAI DLT Entity ID + Template ID (see `cognito-client-config.md`).
Options, operator's choice:

- **(a)** Complete DLT + EUM SMS Sender ID registration first, then deploy
  with `--parameters EumsOriginationIdentityArn=… EumsInEntityId=… EumsInTemplateId=…`.
- **(b)** Defer the identity stack until registration completes; steps 1–2
  still stand alone (apps remain in demo mode).

Do not request sandbox exit as part of this plan. While sandboxed, OTP can
only be sent to Service-Quotas-verified destination numbers.

## 3b. Deploy compute stack (API GW + WAF + Lambda chassis, T-AWS-06)

- After steps 1 and 3 (it imports the pool, cluster and DB secret ARNs
  cross-stack), deploy `KassistCompute-dev`: throttled stage, WAF managed
  rules associated, `GET /health` public + `GET /me` /
  `POST /shops/verification` behind the single Business authorizer.
- Smoke: `GET /health` 200 without token; `GET /me` 401 without token and
  200 with a sandbox-OTP JWT; WAF default-allow with managed rules visible
  in console; record `ApiUrl` output into operator env (never committed).

## 3c. Deploy AI, workflows and observability stacks (T-AWS-09…17)

- `KassistAi-dev`: Transcribe/Textract/Location/Bedrock Lambdas + ports;
  Bedrock assist flag stays OFF (parity) until the T-AWS-02 model ruling
  and privacy review land. Verify service availability/quota rulings in
  `region-service-matrix.md` first (Transcribe `ta-IN` modes, Bedrock model
  access, Location Service).
- `KassistWorkflows-dev`: `RegisterOcrWorkflow` + `OrderOrchestration`
  (imports docs bucket + cluster cross-stack). Smoke: start a stub
  `RegisterOcrWorkflow` execution against a test document.
- `KassistObservability-dev`: DLQ alarms + dashboard + Budgets. Needs the
  OD-26 parameters (`BudgetMonthlyAmountUsd`, `BudgetAlertEmail` — no
  defaults by design); deploy only when the operator supplies them.

## 4. Smoke tests (post-deploy, approval-gated)

- [ ] Data: migration 0002 present (`gstin_registry` 3 TEST_SEED rows);
      receipt-transaction rollback exercise on Aurora (TC-DEL) — T-AWS-04 AC.
- [ ] Identity (if deployed): OTP to a sandbox-verified tester number only;
      automatic-verification fixtures once T-AWS-06 Lambda exists (test
      GSTIN `33ABCDE1234F1Z5` → `Verified`; unknown GSTIN → flagged;
      photo+name+location → `Verified`).
- [ ] Record outputs (`BusinessUserPoolId/Arn`, `BusinessMobileClientId`,
      `BusinessEumsSmsRoleArn`, cluster/secret ARNs) into operator env;
      regenerate app `config.js` locally (never commit filled values).

## 5. Rollback / teardown

- Stacks delete in reverse order (Observability → Workflows → AI → Compute → Identity → Events → Data).
- Cognito pool is deletion-protected + `RETAIN`: disable deletion
  protection and delete the pool manually if teardown is intended.
- Aurora cluster/stack use `RETAIN` in dev: snapshot/export before any
  intentional cluster deletion; never delete the KMS key (alias retained).

## 6. Explicitly not in this plan

- Sandbox exit / spending-threshold raise (separate Service Quotas case;
  only after the T-AWS-16 Budget alarms are deployed and verified).
- Domain Lambda rewiring beyond the chassis vertical slice (T-AWS-06 follow-on per-module tasks).
- Any public exposure of the ops console (blocked by OD-28).
- Production GSTIN/photo providers (T-024/T-025, FR-ONB-009).
