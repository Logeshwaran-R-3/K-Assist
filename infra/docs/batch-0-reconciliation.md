# Batch 0 — Roadmap reconciliation & deployment-decision lock

Date: 2026-12-18 · Scope: T-AWS-01, T-AWS-02, OD-08, OD-26, OD-28.
Exit condition: corrected task ledger, reviewed dev deployment plan, and
the external-prerequisite list below. **No deployment was performed.**
Sources: `infra/README.md` (T-AWS-01 verification), `infra/docs/region-service-matrix.md`
(T-AWS-02 rulings, read-only checks), `.github/workflows/ci.yml`,
`infra/cdk.json` + `infra/bin/app.ts`, `infra/docs/dev-deployment-plan.md`,
SRS OD register.

## 1. Confirmed configuration (evidence-backed)

| Item | Confirmed value | Evidence |
|---|---|---|
| AWS account | `180294193666` | `infra/README.md`, region matrix header |
| Region | `ap-south-1` (Mumbai) | matrix; `infra/cdk.json` context `awsRegion`; app `config.js` region |
| Operator access | SSO profile `kassist`, assumed role `kassist-admin` (AdministratorAccess) | `infra/README.md` |
| CDK bootstrap | `CREATE_COMPLETE` in `ap-south-1`; SSM `/cdk-bootstrap/hnb659fds/version = 34`; assets bucket + ECR + CDK deploy/lookup roles present | `infra/README.md` |
| CDK versions | CLI 2.1151.0, lib 2.279.0 | `infra/README.md` |
| Environments | Single `stage` context (default `dev`); stacks `Kassist{Data,Identity,Events,Compute,Ai,Workflows,Observability}-{stage}`, tagged Project/Stage/ManagedBy. No per-env parameter files — stage string + deploy-time parameters only | `infra/bin/app.ts`, `infra/cdk.json` |
| GitHub OIDC workflow | `aws-auth-test` job on `main` only, environment `dev`, `id-token: write`, assumes `vars.AWS_ROLE_ARN` in `vars.AWS_REGION`, then `sts get-caller-identity` | `.github/workflows/ci.yml` |
| App config | `config.js` files are empty demo placeholders (no pool IDs/ARNs filled) | secret scan, §4 |

Not confirmable from this workspace (operator verifies in GitHub/AWS
consoles): that the `dev` environment variables are actually set, that the
GitHub OIDC provider exists in the account, and that the assumed role's
trust is scoped to this repo/branch. The CDK bootstrap roles are separate
from the GitHub OIDC deploy role the workflow assumes.

## 2. T-AWS-01 / T-AWS-02: done vs outstanding

**T-AWS-01 done:** account/Region/profile confirmed; CDK bootstrap
complete; all seven stacks synthesise env-agnostic with synth diffs
reviewed; CI secret scan in place.
**T-AWS-01 outstanding (live acceptance):** first `cdk deploy` from a
clean clone (TC-AWS-01); budget alarm firing on a test charge; live
no-long-lived-keys account check; GitHub `dev` vars + OIDC role confirm
above.

**T-AWS-02 done:** signed region/service matrix with a ruling per gated
service — Transcribe `ta-IN` batch-first proceed and `en-IN` proceed;
Textract English printed proceed, Tamil/Tamil-handwriting NOT AVAILABLE
(alt-OCR or human route in the same Step Functions design); Bedrock
REQUIRES ACCOUNT APPROVAL (deferred, flag OFF, Titan excluded);
Location Service proceeds with manual-pin primary; Aurora Serverless v2
suitable; Cognito/Lambda/S3/EventBridge/SQS/SFN/SNS/WAF standard.
**T-AWS-02 outstanding (not availability):** accuracy goldens (T-060 STT,
T-070 OCR), Bedrock model-access enablement only if the flag is ever
enabled, Location TN-coverage test (T-AWS-14), quota spot-checks and
Mumbai pricing confirmation at deploy/spike time.

## 3. Decision register

| ID | Decision | Status | Effect on first dev deploy |
|---|---|---|---|
| OD-08 | Delivery-personnel accounts in MVP? | **Undecided.** Default in force: supplier-proxy updates over the same APIs (implemented, T-123) | Does not block deploy; blocks personnel-owned accounts only |
| OD-26 | Pilot budget envelope + Free Tier eligibility? | **Undecided.** Budgets 50/80/100 exist in synth with no-default parameters; Free Tier never assumed | Blocks `KassistObservability-dev` deploy only (needs amount + email); deploy it before any SMS spend-threshold raise |
| OD-28 | Production authorization for ops actions (no Admin pool exists) | **Undecided.** Ops console is local demo only | Blocks T-AWS-07 public hosting and live ops APIs; does not block the backbone deploy |

## 4. Working-tree review (2026-12-18)

- 13 tracked files modified and the full feature implementation untracked
  — expected: no baseline commit of feature code exists yet. Recommend a
  baseline commit before deployment work begins (operator decision).
- Secret scan over the tree (excluding `node_modules`, `dist`, `cdk.out`,
  `.android-sdk`, build dirs): **clean** — no AWS keys, private keys, or
  `aws_secret_access_key` values. Both `config.js` files hold empty demo
  values only.
- Account ID appears in two docs (`infra/README.md`,
  `region-service-matrix.md`) and a fake `123456789012` ARN in one test
  fixture. Account IDs are not credentials; scrub-or-keep is an operator
  call before any public push.
- `.idea/` (IDE files) was untracked and not ignored — added to root
  `.gitignore` in Batch 0. `apps/mobile/android/` is untracked (generated
  Capacitor project; `local.properties` already ignored) — review at
  baseline-commit time. `dist/`, `cdk.out/`, `.android-sdk/` correctly
  ignored.

## 5. Cost controls in force before deploy

- Aurora dev: Serverless v2 `minACU 0` (auto-pause); idle cost is
  storage/KMS/backup only (README estimate ≈ $1/mo KMS key — confirm in
  Cost Explorer after deploy).
- EUM SMS: sandbox caps ($1.00/month, ≤10 verified destination numbers)
  until a separate Service Quotas exit is approved.
- Budgets 50/80/100: synth only until OD-26 amount + email are supplied.
- Bedrock assist flag OFF ($0); Location/Textract/Transcribe pay-per-use
  with no calls until their stacks run workloads.
- No NAT gateway fixed cost (Data API design); dev teardown is manual
  reverse-order stack deletion (plan §5) — auto-teardown remains a
  T-AWS-16 remainder.

## 6. External prerequisites (operator-supplied)

Blocking the named stack (everything else can proceed without them):

1. `KassistIdentity-dev`: EUMS origination identity ARN (registered India
   Sender ID) + TRAI DLT Entity ID + Template ID — deploy parameters, no
   defaults by design. Alternative: defer Identity stack (plan option b).
2. `KassistObservability-dev`: `BudgetMonthlyAmountUsd` +
   `BudgetAlertEmail` (OD-26).
3. Deploy-time pinning: `CDK_DEFAULT_ACCOUNT=180294193666` (never commit
   filled values).
4. GitHub `dev` environment: `AWS_ROLE_ARN`, `AWS_REGION` set; OIDC
   provider + role trust scoped to this repo/`main`.

Not blocking first dev deploy: OD-08 and OD-28 decisions, Bedrock
enablement, alt-OCR vendor choice (T-070), sandbox exit (separate
Service Quotas approval, explicitly after Budgets are live).

## 7. Dev deployment plan status

`infra/docs/dev-deployment-plan.md` reviewed against §§1–6: stack order,
Data-API decision, sandbox posture, and teardown remain accurate.
**Plan is ready for operator approval; it is not executed.** Approval
sign-off needed on: OD-26 values (or defer Observability), DLT/EUMS
inputs (or defer Identity), and the baseline-commit decision in §4.
