# Cognito Client Configuration — K-Assist (T-AWS-03)

Source of truth: `infra/lib/identity-stack.ts` (`KassistIdentity-{stage}`). Values below are populated from stack outputs after deploy; **nothing is deployed yet** — this file is the contract the mobile/admin apps will consume (app-side wiring is T-020/T-014 follow-ups, owned by the application session).

## Pools

| Pool | ID output | Sign-in | MFA | Self sign-up | Deletion protection |
|---|---|---|---|---|---|
| Business (`kassist-business`) | `BusinessUserPoolId` | Phone number (`UsernameAttributes=["phone_number"]`) | Optional (SMS via EUM SMS direct) | Yes | On |

There is exactly one pool. **The Admin pool and Admin login were removed** (T-AWS-03 revision): no `kassist-admin` pool, client, group, or outputs exist. The ops console (`apps/admin`) is an unauthenticated local demo shell.

Business SMS delivery uses **AWS End User Messaging SMS direct** (`SmsConfiguration.EumsSms` on the pool, set via the CDK L1 `CfnUserPool` escape hatch because the L2 `UserPool` only models the legacy SNS path). There is no SNS caller role. Cognito assumes the dedicated `kassist-business-eums-sms-<stage>` role (trust: `cognito-idp.amazonaws.com` with `sts:ExternalId` + `aws:SourceAccount` + exact pool `aws:SourceArn`; permission: `sms-voice:SendTextMessage` scoped to the single registered origination identity).

Shop verification is automatic and separate from Cognito: mobile OTP → shop name/category/location → GSTIN found in the test `gstin_registry` (migration 0002) **or** photo+name+location → `Verified`; otherwise flagged `Requires Review` with reasons (`POST /shops/verification`, `services/api/src/verification.mjs`).

Pool: `RemovalPolicy.RETAIN` (stack deletion does not delete the pool).

## Clients

| Client | ID output | Auth flows | Access/ID token | Refresh token |
|---|---|---|---|---|
| `kassist-business-mobile` | `BusinessMobileClientId` | Choice-based (`USER_AUTH`, SIGNIN_WITH_OTP preference) + SRP fallback | 60 min | 30 days |

No client secrets (public clients). OTP/session handling is Cognito-managed; app stores tokens in secure storage (T-013 adapter).

## Attributes & groups (hints, not authorisation)

- Custom attributes on Business pool: `custom:account_type` (`Retailer|Supplier`), `custom:primary_shop_id` — advisory only. Every API call re-resolves shop scope from Aurora `shop_memberships` (SDD D-AUTH-01); a forged/missing claim never grants access.
- Groups: Business pool `retailers` (precedence 10), `suppliers` (20), `staff` (30). Groups map coarsely to API Gateway authorizers (T-AWS-06); fine-grained gates stay in Lambda `authorize()`.
- `cognito_sub` ↔ Aurora `users.cognito_sub` (unique) is the durable identity link; mobile numbers may change via Cognito update + Aurora sync in onboarding flows (T-021).

## Deploy-time settings: India DLT + EUM SMS values you must supply (T-AWS-03 revision)

The template intentionally contains **no** Entity ID, Template ID, or Sender ID ARN — those values exist only after registration and must never be invented or committed as defaults. They are supplied at deploy as CloudFormation parameters (all `String`, no defaults):

| Parameter | Value to supply | Where it comes from |
|---|---|---|
| `EumsOriginationIdentityArn` | ARN of the registered India Sender ID origination identity in this stack's Region, in the form `arn:<partition>:sms-voice:<region>:<account>:sender-id/<senderId>/IN` | AWS End User Messaging SMS Sender ID registration (below), `ap-south-1` |
| `EumsInEntityId` | Principal entity (PE) ID for this organisation | TRAI DLT portal registration (below) |
| `EumsInTemplateId` | Template ID for the OTP message template | TRAI DLT portal registration (below) |

Deploy shape (placeholders only — substitute the real registered values locally, never commit them):

```bash
cdk deploy KassistIdentity-<stage> \
  --parameters EumsOriginationIdentityArn=<sender-id-arn> \
               EumsInEntityId=<dlt-entity-id> \
               EumsInTemplateId=<dlt-template-id>
```

### Registration information to provide (operator task, before first deploy)

1. **TRAI DLT portal registration** for the operating organisation: entity registration plus use-case/template/header registration and the telemarketer chain. Inputs the portal/onboarding chain asks for include the organisation's PAN, TAN, GSTIN, CIN (or equivalent tax/company identifiers), an authorisation letter, and approved telemarketer chain IDs as shown on your DLT platform. Outputs you keep: **Entity/PE ID**, **Template ID(s)**, approved **Sender ID header** (transactional headers are alphabetic, 3–6 chars, case-sensitive), and chain IDs.
2. **AWS End User Messaging SMS Sender ID registration** in `ap-south-1` (India local routes exist only in AP-SOUTH-1/AP-SOUTH-2): register the approved Sender ID with the PEID and chain IDs from step 1 (transactional via the EUM SMS console registrations flow; promotional via an AWS Support case). Output you keep: the **Sender ID origination identity ARN** for `EumsOriginationIdentityArn`. Support associates the Entity/Template IDs with the account from the information in the case — complete every field, including ones marked optional.
3. **Message-body alignment**: Cognito's verification/OTP/MFA message bodies must match the DLT-registered template **exactly** (case-sensitive, punctuation included; variable values ≤30 chars) or Indian carriers reject the SMS. Set `userVerification.smsMessage` / `mfaMessage` in `identity-stack.ts` to the registered wording before deploy if it differs from the CDK defaults, and confirm how Cognito's distinct verification vs MFA bodies map to your registered template(s) with a real test send.
4. **Sandbox exit + spending (account settings, separate from this stack)**: new accounts/Regions start in the EUM SMS sandbox ($1/month SMS spend, ≤10 verified destination numbers, Cognito cannot message real users). Production needs a Service Quotas support case per Region to exit the sandbox and raise the spending threshold to the pilot envelope, plus Budgets alarms (T-AWS-16). Do not raise the threshold before the alarm is in place. An EUM SMS configuration set (Protect/fraud + event destinations) is optional future work — it is not created by this stack (`ConfigurationSetName` is not set).

### Ops console and app config

There are no Admin users to seed and no Admin login. Record the Business pool/client IDs from stack outputs (`BusinessUserPoolId`, `BusinessMobileClientId`, plus the additive `BusinessUserPoolArn` / `BusinessEumsSmsRoleArn`) into the consuming apps' env config. The ops console (`apps/admin`) is a local demo shell with no sign-in; do not expose it publicly without reinstating authorization.
