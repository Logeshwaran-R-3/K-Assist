# infra/ — AWS CDK (pending T-AWS-01)

CDK stacks (`lib/{data,identity,compute,events,ai,observability,amplify-admin}.ts` per SDD §29) are provisioned under **T-AWS-01…06** once an AWS account/Region (OD-22) is available — this machine has no AWS CLI/CDK installed yet. Until then: local skeleton runs zero-dependency (see root `README.md`), migrations are DB-agnostic Postgres SQL in `../db/migrations/`, and CI applies them to Postgres 16.

Do not add hand-made console resources; everything must land here as CDK so environments stay reproducible (FR-AWS-012, TC-AWS-01).
