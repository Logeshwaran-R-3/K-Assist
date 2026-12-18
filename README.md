# K-Assist — Festive Retail Operations & Nearby Supplier Procurement Platform

Integrated retailer operations + nearby-supplier procurement for Tamil Nadu kirana/grocery retailers (festive-season focus). Design: [SRS.md](SRS.md) · [SYSTEM_DESIGN.md](SYSTEM_DESIGN.md) · [IMPLEMENTATION_TASKS.md](IMPLEMENTATION_TASKS.md) · [AWS_UTILIZATION_MATRIX.md](AWS_UTILIZATION_MATRIX.md).

## Status: Task 1 — Project foundation (T-010…T-014)

| Task | Deliverable in this repo |
|---|---|
| T-010 Monorepo + CI | npm-workspaces layout (`apps/`, `services/`), `.github/workflows/ci.yml` (tests + live-Postgres migration + secret scan), `.env.example`, this runbook |
| T-011 DB migrations | `db/migrations/0001_init.up.sql` / `.down.sql` — all SDD §8 tables, indexes, seed `admin_config` (OD-12 windows, OD-13 cancel reasons), append-only ledger grants |
| T-012 API skeleton | `services/api` — error envelope, `authorize()` gate, idempotency store, audit + outbox writers, request-id logging; contract tests |
| T-013 Mobile shell | `apps/mobile` — Tamil/English i18n packs, language switch, offline draft store + sync queue (framework binding: OD-01 decision pending) |
| T-014 Admin console shell | `apps/admin` — login/role gate, queue list/detail pattern |

## Run locally (Node ≥ 20, no dependencies to install)

```bash
npm test            # API contract + mobile + admin tests, then migration-content checker
npm run check:migrations
```

Local skeleton uses in-memory stores behind interfaces (Aurora/Cognito/S3 arrive with T-AWS-03/04/05). Migrations target Aurora Serverless v2 PostgreSQL; CI applies them to a real Postgres 16 service.

## Environment promotion

`dev → staging → prod` via CDK stacks (T-AWS-01, pending AWS account setup). Lambda code promotes by alias; DB migrations are expand-contract SQL jobs — never manual console edits. Secrets live only in AWS Secrets Manager / local `.env` (git-ignored); see `.env.example`.

## Roadmap

Next: §2 Authentication/onboarding (T-020…, on Cognito via T-AWS-03) and T-AWS-01…06 backbone. See `IMPLEMENTATION_TASKS.md` §19 for the AWS critical path.
