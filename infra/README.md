# infra/ — K-Assist AWS CDK application (skeleton, not yet deployed)

Minimal CDK TypeScript app per SDD §29, prepared locally. **No application resources have been provisioned from this code yet** — deploy is a manual, approval-gated step (below), owned by T-AWS-01.

**Verified 2026-12-18 (T-AWS-01):** account `180294193666`, Region `ap-south-1`, CLI profile `kassist` (SSO AdministratorAccess assumed role `kassist-admin`); CDK bootstrap `CREATE_COMPLETE` — assets bucket `cdk-hnb659fds-assets-180294193666-ap-south-1` (all public-access blocks on), ECR `cdk-hnb659fds-container-assets-…`, deploy/file/image/cfn-exec/lookup roles present, SSM `/cdk-bootstrap/hnb659fds/version` = `34`. Local `cdk list`/`synth --context stage=dev` pass (CLI 2.1151.0, lib 2.279.0); root `npm test` still 13/13 + migration checker. **Awaiting explicit approval before `cdk deploy`.**

## Structure

```
infra/
  package.json          # deps: aws-cdk-lib, constructs; dev: aws-cdk, typescript, ts-node, @types/node
  package-lock.json     # reproducible installs
  tsconfig.json / cdk.json
  bin/app.ts            # env-agnostic app: stage from context (default dev), stacks tagged Project/Stage/ManagedBy
  lib/
    data-stack.ts       # KassistData-{stage}: KMS + Aurora Serverless v2 (Data API) + docs/access-logs buckets + presign/validator Lambdas (T-AWS-04/05)
    identity-stack.ts   # KassistIdentity-{stage}: Cognito Business pool only (phone OTP via EUM SMS direct; DLT values are deploy parameters; no Admin pool/login)
    compute-stack.ts    # KassistCompute-{stage}: API GW (Business authorizer) + WAF + Lambda chassis layer (T-AWS-06)
    events-stack.ts     # KassistEvents-{stage}: EventBridge bus/rules, SQS catalogue+DLQs (FIFO order-events), Scheduler sweeps, SNS hints, outbox publisher/dispatcher (T-AWS-08)
    ai-stack.ts         # KassistAi-{stage}: Transcribe/Textract/Location/Bedrock Lambdas + ports in lib/ai/ (T-AWS-09/10/14/17)
    workflows-stack.ts  # KassistWorkflows-{stage}: RegisterOcrWorkflow + OrderOrchestration (T-AWS-11)
    observability-stack.ts # KassistObservability-{stage}: DLQ alarms/dashboard, X-Ray, Budgets 50/80/100 (T-AWS-15/16)
  test/
    identity/data/compute/events/ai/workflows/observability/iam-audit-stack.test.ts  # synthesized-template tests
    presign/publisher/ai-logic.test.mjs       # presign + outbox/dispatcher + AI pure-logic unit tests
```

All SDD §29 stacks are now in code (Identity, Data, Compute, Events, AI, Workflows, Observability) except Amplify ops-console hosting (T-AWS-07, blocked by OD-28 — the console app ships unauthenticated for local/demo use only and must not be deployed publicly). Keeping the app env-agnostic means `cdk synth` needs no account and creates nothing billable.

## Local validation (already run, all green)

```bash
npm --prefix infra install --ignore-scripts   # on a normal machine; sandbox used --cache infra/.npm-cache
npm --prefix infra run typecheck              # tsc --noEmit -> exit 0
npm --prefix infra test                       # synth tests (8/8 + 6/6 + 5/5 + 6/6 + 5/5 + 4/4 + 3/3 + 3/3) + presign/publisher/ai-logic unit tests (5/5 + 4/4 + 6/6) = 55/55
npm --prefix infra run synth                  # -> 7 templates in cdk.out (git-ignored, deleted after check)
npm test                                      # root suite: 34/34 + migration checker
```

## Manual AWS actions — status

Done (verified T-AWS-01): account/profile/Region confirmed; CDK bootstrap complete (step 4 above, SSM version 34). Remaining, approval-gated:

1. Verify gated-service availability in `ap-south-1` (T-AWS-02): Transcribe `ta-IN` modes, Bedrock models, Location Service — record rulings before enabling those ports. Core skeleton services (Cognito/S3/KMS/EventBridge/SQS) are standard in-region.
2. Deploy the skeleton only after reviewing synth diff (expected idle cost ≈ $1/mo for the customer-managed KMS key; everything else pay-per-use at zero usage — confirm in Cost Explorer; budgets/alarms land in T-AWS-16):
   `npm --prefix infra exec cdk -- deploy --all --context stage=dev`
3. Set GitHub `dev` environment vars (`AWS_ROLE_ARN`, `AWS_REGION`) if not already set, so the existing OIDC CI job can assume the deploy role. (Not modified in T-AWS-01 verification.)

Rule (unchanged): no hand-made console resources — everything AWS-side must come from this CDK app so environments stay reproducible (FR-AWS-012, TC-AWS-01).
