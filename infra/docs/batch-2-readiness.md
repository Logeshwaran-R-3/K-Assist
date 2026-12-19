# Batch 2 — Deployment readiness report (preparation only, nothing deployed)

Status: **no AWS resources created, no deployment run.** This report covers
Batch 2 items 1–6 against the Batch 1 accepted state (Aurora repositories for
all non-staff aggregates, 50-table baseline, root suite then 148/148).

Evidence gathered in this batch (all local, reproducible):

- Root suite `npm test`: **150/150 pass** (148 + 2 new SigV4 tests) +
  `check-migrations: OK — 50 tables`.
- Infra suite `npm --prefix infra test`: **green** (all chained stack tests,
  exit 0); `npm --prefix infra run typecheck`: clean.
- `cdk synth` (env-agnostic): **all 7 stacks synthesized**; synthesized
  templates verified to contain the Batch 2 fixes (handler, env ARNs, proxy
  route, dev MaxCapacity 4, AuroraClusterArn output).
- Migration runner dry-run: `0001_init: 69`, `0002_gstin_registry: 3`,
  `0003_aurora_persistence: 41` statements; split kinds cross-checked against
  raw files (50 CREATE TABLE / 8 CREATE INDEX in 0001 — exact match).
- SigV4 signature for the pinned test vector computed twice by independent
  code paths (implementation + manual step-by-step recomputation): identical.

## 1. PostgreSQL-specific risks (Batch 1 review)

Reviewed: `db/migrations/0001|0002|0003`, `services/api/src/repositories.mjs`,
`aurora-client.mjs` parameter typing.

- **`gen_random_uuid()` defaults (48 uses): SAFE on Aurora PG 16.13.**
  The function is core since PostgreSQL 13; 0001 also runs
  `CREATE EXTENSION IF NOT EXISTS pgcrypto` (supported on Aurora, harmless).
  The CDK stack pins `VER_16_13`, so no version risk.
- **UUID comparisons: HARDENED.** Data API `stringValue` parameters compare
  as text; `uuid = varchar` has no operator in PostgreSQL. Batch 1 already
  used `col::text = :p` in most repositories; this batch swept **every**
  remaining `= :param` comparison (55 hesitant sites across orders,
  procurement, reviews, memberships, payments, discrepancies, notifications,
  ops). Remaining uncast matches are correct: SET assignments (assignment
  casts apply) and TEXT columns (`target_ref`, `actor_id`, `cognito_sub`,
  `mobile_e164`). Re-sweep returns zero uuid-comparison hits. Suite still
  150/150 (SQLite fake strips `::text`, so behaviour there is unchanged).
- **INSERT/SET uuid parameters: assignment cast, LOW risk, UNVERIFIED on
  Aurora.** `VALUES (:p)` with a text parameter into a uuid column relies on
  PostgreSQL's assignment cast (I/O conversion), which exists. Not yet
  exercised against a real Aurora cluster — first dev smoke must cover an
  insert round-trip (mutation flow does this naturally).
- **Typed parameters: mostly SAFE.** `param()` sends integers as `longValue`
  — the one `LIMIT :limit` (notifications list) is therefore integer-typed
  and valid. jsonb/timestamptz/boolean are sent as string/boolean values and
  rely on assignment casts into typed columns; known-good pattern, but a
  live-Aurora round-trip test per type is a staging gate (§5D).
- **ON CONFLICT inference:** used for inventory projection, idempotency keys
  and outbox (`ON CONFLICT (idempotency_key) DO NOTHING` requires the unique
  index from 0003 — present). Standard PostgreSQL, no Aurora quirk known.
- **Data API transaction limits:** each repository aggregate write is one
  short transaction; DDL migration transaction (69 statements) is the longest
  planned use — comfortably inside limits once the cluster is awake,
  but a cold (scale-to-zero) cluster may make the *first* statement wait
  through resume. See §2/§5C.
- **Unbounded lists:** several repositories `listAll`-style SELECT without
  LIMIT (orders, requests, discrepancies). Fine at dev scale; pagination is
  a staging item (§5C/D), not a dev blocker.

## 2. Migration validation on a real PostgreSQL-compatible instance

**Not executed on real PostgreSQL in this batch — environment-blocked, and
the block is documented precisely so it can be re-run:**

- No local PostgreSQL, no docker, no PG service on this machine (probed).
- `pg-mem` install attempted twice via the configured proxy
  `127.0.0.1:7890`: first `EACCES` (sandbox), escalated retry gave
  `ECONNREFUSED` and `Test-NetConnection` confirmed nothing listens on
  7890 — **the local proxy is currently down**. No project-local or cached
  copy of pg-mem exists (workspace `node_modules` search: none; global npm
  cache inaccessible from the sandbox).
- Per constraints, no alternate download routes were probed.

Fallback evidence instead: Batch 1's integration tests execute
migration-derived DDL plus every repository SQL shape against an embedded
engine (SQLite with FK enforcement, transforms documented in
`aurora-fake.mjs`); `check-migrations` validates structure/seeds/grants;
this batch's dialect review found no PG16-incompatible constructs
(no `WITH OIDS`, no procedural blocks — the files are pure DDL/DML,
which is also what makes the Data API runner below possible).

**Re-run commands for the operator/CI once the proxy (or any npm route)
works** — validation must pass before production, should pass before dev:

```powershell
mkdir .pgcheck; cd .pgcheck; npm init -y; npm install pg-mem
# then run db/migrations/*.up.sql in order against pg-mem and assert
# 50 tables + gstin_registry TEST_SEED rows (same assertions as §6 smoke)
```

### 2.1 Migration path for dev (new in this batch)

`scripts/migrate-data-api.mjs` — applies `0001→0002→0003` **over the Data
API** (the dev cluster's VPC has no NAT and its security group admits no
CI psql, so the plan's "CI migration step" needs this runner or a bastion).
Each file runs in ONE Data API transaction with its `schema_migrations`
version row, so a file either lands completely or not at all; `--down
<version>` reverses one file the same way. `--dry-run` needs no AWS.

## 3. Cross-aggregate atomicity (business + idempotency + audit + outbox)

Current flow (`mutation()` in `services/api/src/index.mjs`): replay check →
domain `apply()` (own transaction, commits) → ops triple. Windows:

- **W1 (crash after apply, before idempotency record):** retry re-applies.
  Domain guards block some duplicates (state machines), but e.g. a repeated
  payment/movement with fresh ids is possible.
- **W2 (concurrent same-key requests):** both pass the replay check; both
  apply. `ON CONFLICT DO NOTHING` only dedupes the *record*, not the work.
- **W3 (crash between ops writes):** response recorded but event lost, or
  audit lost. **Fixed in this batch** (below).
- **W4 (audit failure after commit):** client sees 500, retry replays the
  recorded 200 — benign once the triple is atomic.

**Hardening applied:** `ops.recordMutation()` writes idempotency + audit +
outbox in **one transaction** (`tx()` helper, `resolveUserUuid` threaded
with the txId); `mutation()` uses it when present, legacy triple otherwise.
Zero semantic change; suite green.

**Remaining (staging gate, §5D): claim-first.** Insert the idempotency row
(status `in_progress`, response null) in its own transaction *before*
`apply()`; on conflict return replay/in-progress; after `apply()`, complete
the row + audit + outbox in one transaction. Needs a claim-expiry/steal
policy (e.g. 2-minute TTL + takeover) — an operator-visible behaviour
decision, deliberately not improvised in a preparation batch. True
single-transaction mutations (domain write + claim in one tx) would need
tx threading through every domain function; claim-first gets the same
exactly-once effect with far less churn.

## 4. CDK review (Aurora, Lambda connectivity, secrets, SG, encryption, backups, cost)

### Data stack (`KassistData-dev`) — sound, two tweaks applied

- Aurora PostgreSQL **16.13**, Serverless v2, `enableDataApi: true` ✓
  (matches the Batch 1 client), cluster in CDK-created VPC, `natGateways: 0`.
- **Encryption ✓:** `storageEncrypted` with the stack CMK (rotation on);
  docs bucket SSE-KMS + block-public-access + access logging.
- **Secrets ✓:** `Credentials.fromGeneratedSecret('kassist_admin')` — no
  operator-supplied or committed secret material. Rotation schedule could
  not be confirmed from code alone; verify in the deployed secret's
  rotation settings at first deploy (§5B smoke item).
- **Backups ✓ for dev:** 7-day retention + PITR window `03:00-04:00`;
  `deletionProtection` off in dev, on elsewhere; `RETAIN` removal policy.
- **Cost:** min ACU 0 in dev (scale-to-zero; idle cost = storage/KMS only).
  Max ACU was 16 in dev — **lowered to 4 for dev** in this batch (16 kept
  for other stages) while budget alarms await OD-26 values. Synthesized
  template verified (`"MaxCapacity": 4` for dev stack).
- **Security group reality:** CDK's default cluster SG admits no external
  5432 — correct for Data-API-only access, and exactly why migrations must
  use the Data API runner (§2.1), not psql from CI.
- Added `AuroraClusterArn` stack output (operator convenience; compute
  already receives it cross-stack).

### Compute stack (`KassistCompute-dev`) — four dev blockers found & fixed

1. **Missing Aurora env wiring (silent memory fallback).** The ApiHandler
   set only `STORE_MODE: 'memory-skeleton'` (read nowhere in the code).
   Without `AURORA_SECRET_ARN`/`AURORA_RESOURCE_ARN`, `createStores()`
   silently selects **in-memory repositories** — the exact production
   failure Batch 1 was meant to eliminate. Fixed: env now wires the cluster
   secret ARN, cluster ARN and `AURORA_DB_NAME=kassist` from the Data stack.
   Test updated to pin handler + env contract.
2. **Wrong Lambda handler.** `'lambda.handler'` pointed at a file that does
   not exist at the asset root (code lives at `services/api/src/lambda.mjs`)
   — the deployed function would fail to initialize. Fixed to
   `'src/lambda.handler'`; existing test pinned the broken value and was
   corrected.
3. **Gateway only routed 3 paths.** `/health`, `/me`, `/shops/verification`
   existed; every domain route (orders, payments, bids…) would 404 at API
   Gateway despite the handler supporting it. Fixed: catch-all
   `{proxy+} ANY` behind the Business authorizer (health stays public).
4. **Timeout 10s too tight.** Data API round-trips plus Serverless v2
   resume-from-zero (up to ~30s after idle) exceed it. Raised to **29s**
   (the REST API integration ceiling). First-request-after-idle in dev may
   still fail or run slow — documented limitation (§5C), retry-safe.

IAM was already least-privilege (rds-data actions on this cluster ARN only;
secret read on this secret only) — unchanged. All four fixes verified in
synthesized template + infra tests.

### Lambda → Aurora connectivity (the SigV4 blocker) — fixed

`createAuroraClient` sent **unsigned** `fetch` requests. The RDS Data API
requires SigV4-signed IAM requests, so the deployed Lambda would have
received 403 on every call regardless of role policy. Fixed with a
zero-dependency SigV4 signer (`node:crypto`, service `rds-data`) in
`aurora-client.mjs`: credentials from explicit config or the standard
`AWS_*` env chain (Lambda execution-role credentials in situ); no
credentials → unsigned (tests/fakes only). Deterministic test vector pinned
and double-computed (§0). **Still unverified against AWS** — first dev
smoke call is the acceptance check (§5B); if AWS rejects the signature,
fallback is bundling `@aws-sdk/client-rds-data` (needs npm access).

### Identity / observability gating (unchanged, operator-owned)

- `KassistIdentity-dev` has **no-default parameters**
  (`EumsOriginationIdentityArn`, `EumsInEntityId`, `EumsInTemplateId`):
  deploy is blocked until DLT/Sender-ID registration supplies real values
  (plan §3 options a/b stand). Compute imports the pool, so **compute is
  gated on identity** unless the operator defers both.
- Mobile client flows (`user`, `userSrp`) match the app's USER_AUTH usage;
  60-min access/ID tokens, 30-day refresh. Refresh-token flow enablement
  follows Cognito defaults — confirm `ALLOW_REFRESH_TOKEN_AUTH` on the
  deployed client during smoke (§5B).
- `KassistObservability-dev` budget alarms need OD-26 amount + email
  (no defaults by design): deploy before any SMS spend-threshold raise.

## 5. Readiness categories

### A. Safe to deploy to dev now (after §6 preflight, operator approval per step)

- `KassistData-dev` (KMS, buckets, Aurora Serverless v2, Data API) —
  configuration reviewed above; cost-bounded (0 min / 4 max ACU in dev).
- Migrations **0001+0002+0003 via `scripts/migrate-data-api.mjs`** —
  transactional per file, versioned, reversible with `--down`.
- `KassistEvents-dev` skeleton backbone (no application dependency).

### B. Must fix / confirm before dev (compute & identity path)

- **Operator inputs (no code fix possible):** DLT/EUMS parameter values for
  identity, or explicitly defer Identity+Compute; OD-26 budget amount/email
  before Observability (and before any SMS sandbox-threshold raise).
- **First-smoke verifications on the real dev cluster** (each is a §6 step):
  SigV4 acceptance by `rds-data` (any `AURORA_UNAVAILABLE` 403 → SDK
  fallback decision); INSERT/SET uuid + jsonb/timestamptz parameter coercion
  round-trip; secret rotation settings on the generated master secret;
  `ALLOW_REFRESH_TOKEN_AUTH` on the mobile client; cold-resume behaviour
  (measure first-call latency after >30 min idle; if it breaches the 29s
  budget, dev min-ACU 0.5 is the costed fallback — measure before paying).
- **Real-PostgreSQL migration validation (§2) re-run** if npm access returns
  before deploy; otherwise the dev migration itself is the first live
  validation, with `--down` as the rollback. Do not skip straight to staging
  without it (§5D).

### C. Documented limitations — acceptable until staging

- Crash windows **W1/W2** (claim-first not yet implemented, §3); ops triple
  itself is now atomic (W3/W4 closed).
- First request after Aurora scale-to-zero may be slow or fail once;
  clients retry (idempotency keys make mutation retries safe modulo W1/W2).
- Unbounded `listAll` result sets in several repositories (dev data volumes).
- Batch 1 known deviations carry over: `skeleton_json` catch-all fields,
  reconciliation lines inside `lines_json` (canonical
  `reconciliation_lines` unused), notifications addressed to shop owner
  only, parent rows (shops/users) assumed seeded by the onboarding slice.
- Unsigned-request fallback exists for local tests only; in Lambda the
  execution-role env credentials make signing unconditional.
- Stale comment in `lambda.mjs` naming `AURORA_DATA_API_*` env vars (actual:
  `AURORA_SECRET_ARN`/`AURORA_RESOURCE_ARN`) — cosmetic, fix opportunistically.
- CDK synth prints a cross-stack-references "strong" default warning —
  cosmetic for this topology.

### D. Must resolve before production (and before staging where marked)

- **Before staging:** claim-first idempotency (§3) with concurrency tests
  (parallel duplicate mutation → exactly one apply); live-Aurora
  round-trip tests per parameter type (uuid insert, jsonb, timestamptz,
  boolean, LIMIT); restore drill from backup/PITR; confirm master-secret
  rotation actually scheduled.
- **Before production:** real-PostgreSQL validation in CI (pg-mem or a
  throwaway PG container) on every migration change; RDS Proxy / Data API
  load re-evaluation at the T-AWS-06 spike (connection churn, per-request
  Data API latency); pagination/bounds on all list endpoints; backup
  retention beyond 7 days + deletion-protection review per stage;
  budget alarms live with OD-26 values and ACU ceiling review from real
  usage; WAF/API throttling review under load; remove or gate the
  unsigned-client path so production can never run unsigned.

## 6. Dependency-ordered dev deployment (commands + expected outputs)

Order follows `dev-deployment-plan.md` (Data → Events → Identity(gated) →
Compute → AI/Workflows/Observability). Nothing here has been run against
AWS. Set operator env once (never commit filled values):

```powershell
$env:CDK_DEFAULT_ACCOUNT = '<operator-account>'   # from region-service-matrix.md
$env:CDK_DEFAULT_REGION  = 'ap-south-1'
```

```powershell
# 0. Preflight — expect: 150/150 pass, check-migrations OK, typecheck clean,
#    infra tests green, dry-run prints 69 / 3 / 41 statements.
npm test
npm --prefix infra run typecheck
npm --prefix infra test
node scripts/migrate-data-api.mjs --dry-run

# 1. Data stack (skip bootstrap line if the account is already bootstrapped):
npx --prefix infra cdk bootstrap aws://$env:CDK_DEFAULT_ACCOUNT/ap-south-1
npx --prefix infra cdk deploy KassistData-dev
#    Expect outputs: DocsBucketName, AccessLogsBucketName, KmsKeyId,
#    AuroraClusterArn, AuroraClusterEndpoint, AuroraClusterIdentifier,
#    DatabaseSecretArn (+ presign/validator function names).

# 2. Migrations over the Data API — copy ARNs from step-1 outputs into env:
$env:AURORA_SECRET_ARN   = '<DatabaseSecretArn output>'
$env:AURORA_RESOURCE_ARN = '<AuroraClusterArn output>'
node scripts/migrate-data-api.mjs
#    Expect: "up 0001_init: 69 statements committed" / 0002: 3 / 0003: 41.
node scripts/check-migrations.mjs   # expect: OK — 50 tables

# 3. Events stack:
npx --prefix infra cdk deploy KassistEvents-dev

# 4. Identity — ONLY with real DLT/EUMS values (option a), else STOP here
#    (data+events+migrations stand alone; apps stay in demo mode):
npx --prefix infra cdk deploy KassistIdentity-dev --parameters EumsOriginationIdentityArn=<arn> EumsInEntityId=<pe-id> EumsInTemplateId=<tpl-id>
#    Expect outputs: BusinessUserPoolId/Arn, BusinessMobileClientId, role ARN.

# 5. Compute (imports pool + cluster + secret from steps 1 and 4):
npx --prefix infra cdk deploy KassistCompute-dev
#    Expect output: ApiUrl. Smoke:
#      GET  <ApiUrl>/health            -> 200 (no token)
#      GET  <ApiUrl>/me                -> 401 (no token), 200 (sandbox JWT)
#      POST a mutation with Idempotency-Key + sandbox JWT -> 200;
#      same key again -> 200 replayed:true. Check CloudWatch logs:
#      no AURORA_UNAVAILABLE. First call after long idle may fail once —
#      retry counts as pass only if the retry succeeds immediately.

# 6. AI / Workflows / Observability (Observability needs OD-26 params;
#    Bedrock assist flag stays OFF per plan §3c):
npx --prefix infra cdk deploy KassistAi-dev KassistWorkflows-dev
npx --prefix infra cdk deploy KassistObservability-dev --parameters BudgetMonthlyAmountUsd=<amount> BudgetAlertEmail=<email>

# Rollback: reverse order — Observability -> Workflows -> AI -> Compute ->
# Identity -> Events -> Data. Migration rollback per version:
node scripts/migrate-data-api.mjs --down 0003_aurora_persistence
# (RETAIN policies mean stacks empty rather than vanish; see plan §5.)
```

## 7. Changes made in this preparation batch

- `infra/lib/compute-stack.ts` — handler `src/lambda.handler`; Aurora env
  ARNs wired (no more silent memory fallback, dead `STORE_MODE` removed);
  timeout 29s; `{proxy+}` catch-all route. Tests updated/pinned.
- `infra/lib/data-stack.ts` — dev `serverlessV2MaxCapacity` 16→4;
  `AuroraClusterArn` output. Test updated (dev 4 / prod 16 asserted).
- `services/api/src/repositories.mjs` — `::text` hardening sweep (55 sites);
  ops triple single-transaction `recordMutation` (+ tx threading).
- `services/api/src/aurora-client.mjs` — SigV4 signer for `rds-data`
  (zero-dependency); unsigned only when no credentials exist (tests/fakes).
- `services/api/src/index.mjs` — `mutation()` uses `recordMutation` when present.
- `services/api/test/persistence.test.mjs` — 2 new tests (vector pin, signed client).
- `scripts/migrate-data-api.mjs` — NEW: transactional Data API migration runner.
- `infra/docs/batch-2-readiness.md` — NEW: this report.
- `infra/docs/dev-deployment-plan.md` — §1 migration step now points at the runner.

Explicit non-claims: nothing was deployed; SigV4 acceptance by AWS, live
Aurora parameter coercion, cold-resume timing and secret rotation are
**unverified until the §6 dev smoke steps run**. No commits, pushes or AWS
mutations were made.

