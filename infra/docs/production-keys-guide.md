# Production keys guide — Cognito IDs + Android signing key

Everything below is already created/verified except the signing keystore,
which only you should generate (its passwords are yours to keep).

## 1. Production Cognito pool + client (created)

Created via CDK stack `KassistIdentity-dev`
(`--context demoAuth=true --context prodPool=true`, see
`infra/lib/identity-stack.ts`). Demo-auth settings, **no SMS configuration**:
phone sign-in alias, MFA off, password policy min-length 8, client
`kassist-business-prod-mobile` allows `USER_PASSWORD_AUTH` + SRP, no client
secret. The dev pool (`ap-south-1_t4u7zlpJt`) is untouched — dev builds and
the dev API authorizer still use it.

| Key | Value |
|---|---|
| Production pool ID | `ap-south-1_FjsyRkUDm` |
| Production mobile client ID | `23548narruoojs8hj8cp5e307m` |
| Region | `ap-south-1` |

Demo users seeded in the new pool (same phones/password as dev, status
`FORCE_CHANGE_PASSWORD` — the app answers the challenge at sign-in, verified
for all three: ID token `aud` = new client):

- `+919000000001` (retailer), `+919000000002` (supplier), `+919000000003` (staff)

### Where to find these IDs yourself (3 ways)

Console (fastest):
1. AWS Console → Cognito → User pools → open **kassist-business-prod**.
2. Pool ID is shown directly under the pool name (`ap-south-1_FjsyRkUDm`).
3. Tab **App clients** → **kassist-business-prod-mobile** → Client ID
   (`23548narruoojs8hj8cp5e307m`).

CLI:
```powershell
aws cognito-idp list-user-pools --profile kassist --max-results 20 --region ap-south-1
aws cognito-idp list-user-pool-clients --profile kassist --user-pool-id ap-south-1_FjsyRkUDm
```

CDK outputs (source of truth):
```powershell
aws cloudformation describe-stacks --profile kassist --region ap-south-1 `
  --stack-name KassistIdentity-dev --query "Stacks[0].Outputs[?OutputKey=='ProdUserPoolId' || OutputKey=='ProdMobileClientId']"
```

### Where the IDs go

- **GitHub Environment `production`** (repo → Settings → Environments →
  production → **Variables**): `PROD_COGNITO_POOL_ID`,
  `PROD_COGNITO_CLIENT_ID`, `PROD_API_BASE_URL`, `PROD_API_PREFIX`
  (empty), `PROD_AWS_REGION` (the signed-release workflow job declares
  `environment: production` and reads these; values in §3).
  (Not the existing `dev` environment — that one is scoped to the
  aws-auth-test job in `ci.yml`.)
- **Local release builds**: env vars `KASSIST_COGNITO_BUSINESS_POOL_ID` /
  `KASSIST_COGNITO_CLIENT_ID` before `node scripts/android-sync.mjs`.
- Also recorded in gitignored `infra/.env.local` as `PROD_COGNITO_POOL_ID` /
  `PROD_COGNITO_CLIENT_ID` / `PROD_API_BASE_URL` / `PROD_API_URL`.

Important: the new pool is **not** wired to the dev API Gateway authorizer —
a signed build using it can sign in, but dev API calls will 401. Use the
production backend in §3 (`KassistCompute-prod`, authorizer bound to this
pool) — verified end-to-end 2026-12-18. Real SMS OTP remains the existing
EUM path once TRAI DLT + Sender ID values are supplied at deploy time
(stack parameters, never fabricated).

Seeding note: the API derives the caller's role from the
`custom:account_type` claim and primary shop from `custom:primary_shop_id`
(`services/api/src/lambda.mjs`), not from Cognito groups. New demo users
need both attributes set (`admin-update-user-attributes`), or inventory
reads return 403.

## 2. Android signing keystore (you create this)

Run in your own terminal (PowerShell). Pick strong passwords and save them
in a password manager — losing this keystore/passwords means you can never
update the published app again.

```powershell
New-Item -ItemType Directory D:\Keys -Force
& 'D:\Android Studio\jbr\bin\keytool.exe' -genkeypair `
  -keystore D:\Keys\kassist-release.jks `
  -alias kassist -keyalg RSA -keysize 2048 -validity 10000 `
  -storepass '<CHOOSE_A_STORE_PASSWORD>' `
  -keypass '<CHOOSE_A_KEY_PASSWORD>' `
  -dname 'CN=K-Assist, O=K-Assist, C=IN'
```

Then encode it for GitHub (output is long — run locally, do not paste the
raw keystore anywhere; the `.jks` file itself must **never** be committed —
`*.jks`/`*.keystore`/`keystore.properties` are gitignored):

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('D:\Keys\kassist-release.jks'))
```

### Where the keystore values go

GitHub repo → Settings → Environments → **production** → **Secrets** tab
(create the `production` environment first if it does not exist; optionally
enable "Required reviewers" there so a human approves before the signing
key is ever used):

| Secret | Value |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | output of the base64 command above |
| `ANDROID_KEYSTORE_PASSWORD` | store password you chose |
| `ANDROID_KEY_ALIAS` | `kassist` |
| `ANDROID_KEY_PASSWORD` | key password you chose |

Local signed build instead: set env `KASSIST_KEYSTORE_PATH=D:\Keys\kassist-release.jks`,
`KASSIST_KEYSTORE_PASSWORD`, `KASSIST_KEY_ALIAS`, `KASSIST_KEY_PASSWORD`, then
`node scripts/release-check.mjs` (must pass) and build with Gradle
`bundleRelease`/`assembleRelease` (see `.github/workflows/release.yml` for
the exact sequence; signing is env-driven in
`apps/mobile/android/app/build.gradle`).

## 3. Production backend (for PROD_API_BASE_URL)

Deployed already:
- `KassistData-prod` (stage=prod): Aurora Serverless v2 (min 0.5 ACU,
  max 16, deletion protection on), KMS key `2de33f7b-…`, S3 docs/access-logs
  buckets, DB secret. Migrations 0001–0004 applied cleanly.
- Deferred: `KassistEvents-prod` — the events stack has hardcoded physical
  names (`kassist-domain`, `kassist-notify-queue`, …) that collide with the
  dev stack; stage-parameterizing it safely is a separate task. The API
  connection does not depend on it (dispatch endpoint works synchronously).

Production Compute — deployed 2026-12-18 (authorizer bound to the
production pool above via `--context existingBusinessPoolArn=...`):

| Key | Value |
|---|---|
| `PROD_API_BASE_URL` / `PROD_API_URL` | `https://0ridh27fo9.execute-api.ap-south-1.amazonaws.com/prod/` |
| `PROD_API_PREFIX` | *(empty — stage-root routing, same as dev)* |

Verified against the live stack: prod-pool sign-in → `GET /orders` 200 →
`POST /shops/verification` 201 (GSTIN_DB, shop
`4998a996-c2a3-4828-840e-c84be3b592cf`) → `GET .../variants` 200 →
`GET .../inventory/latest` 200. (GitHub `production` Environment
**Variables** still need these values entered by hand — see §1.)

To redeploy from `infra/`:

```powershell
$env:AWS_PROFILE='kassist'; $env:CDK_DEFAULT_ACCOUNT='180294193666'; $env:CDK_DEFAULT_REGION='ap-south-1'
npx cdk deploy KassistCompute-prod --context stage=prod --context demoAuth=true `
  --context existingBusinessPoolArn='arn:aws:cognito-idp:ap-south-1:180294193666:userpool/ap-south-1_FjsyRkUDm' `
  --require-approval never
```

Note the demo-auth risk: anyone with a demo phone +
password can authenticate to this backend until the real EUM SMS pool
replaces it — acceptable only while it holds demo data.

## 4. Checklist before the first signed dispatch

1. Keystore created + backed up somewhere safe (not only this PC).
2. Four `ANDROID_*` secrets + `PROD_*` variables set in GitHub.
3. Bump `versionCode`/`versionName` in `apps/mobile/android/app/build.gradle`.
4. Actions → "Release (signed Android)" → Run workflow.
5. Verify the uploaded AAB/APK artifact, then install-test before publishing.
