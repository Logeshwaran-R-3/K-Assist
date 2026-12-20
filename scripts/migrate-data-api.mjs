// K-Assist migration runner over the Aurora Data API (Batch 2 prep).
//
// Why Data API: the dev cluster sits in an isolated VPC (no NAT) whose
// security group admits no CI-runner psql. The Data API (HTTPS, enabled on
// the cluster) is the only operator path that needs no bastion/VPN cost.
// Each migration file runs in ONE Data API transaction (PostgreSQL DDL is
// transactional), and its version row commits with the DDL — a failed file
// leaves the schema untouched and the version unrecorded.
//
// Usage:
//   node scripts/migrate-data-api.mjs --dry-run     # no AWS; prints splits
//   node scripts/migrate-data-api.mjs               # apply pending .up.sql
//   node scripts/migrate-data-api.mjs --down 0003_aurora_persistence
// Env (never commit filled values):
//   AURORA_SECRET_ARN, AURORA_RESOURCE_ARN, AURORA_DB_NAME (default kassist),
//   AURORA_REGION or AWS_REGION (default ap-south-1) — same contract as
//   services/api/src/aurora-client.mjs.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auroraConfigFromEnv, createAuroraClient } from '../services/api/src/aurora-client.mjs';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'db', 'migrations');
const MIGRATIONS = ['0001_init', '0002_gstin_registry', '0003_aurora_persistence', '0004_push_tokens'];

// Quote/comment-aware statement splitter: the migration files contain
// semicolons only at statement ends, but config-seed JSON literals make a
// naive split unsafe to rely on, so scan character by character.
export function splitStatements(sql) {
  const statements = [];
  let current = '';
  let inString = false;
  let inLineComment = false;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';
    if (inLineComment) {
      if (ch === '\n') { inLineComment = false; current += ch; }
      continue;
    }
    if (inString) {
      current += ch;
      if (ch === "'") {
        if (next === "'") { current += next; i += 1; } // '' escape stays in string
        else inString = false;
      }
      continue;
    }
    if (ch === '-' && next === '-') { inLineComment = true; continue; }
    if (ch === "'") { inString = true; current += ch; continue; }
    if (ch === ';') {
      const stmt = current.trim();
      if (stmt) statements.push(stmt);
      current = '';
      continue;
    }
    current += ch;
  }
  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function migrationFile(version, direction) {
  return join(MIGRATIONS_DIR, `${version}.${direction}.sql`);
}

async function applyFile(client, version, direction) {
  const sql = readFileSync(migrationFile(version, direction), 'utf8');
  const statements = splitStatements(sql);
  await client.withTransaction(async (txId) => {
    for (const stmt of statements) {
      await client.execute(stmt, [], { transactionId: txId });
    }
    if (direction === 'up') {
      await client.execute(
        'INSERT INTO schema_migrations (version) VALUES (:version)',
        [{ name: 'version', value: { stringValue: version } }],
        { transactionId: txId },
      );
    } else {
      await client.execute(
        'DELETE FROM schema_migrations WHERE version = :version',
        [{ name: 'version', value: { stringValue: version } }],
        { transactionId: txId },
      );
    }
  });
  return statements.length;
}

async function main(argv) {
  const dryRun = argv.includes('--dry-run');
  const downIndex = argv.indexOf('--down');
  const downVersion = downIndex >= 0 ? argv[downIndex + 1] : null;

  const plan = downVersion
    ? [{ version: downVersion, direction: 'down' }]
    : MIGRATIONS.map((version) => ({ version, direction: 'up' }));

  const loaded = plan.map((step) => ({
    ...step,
    count: splitStatements(readFileSync(migrationFile(step.version, step.direction), 'utf8')).length,
  }));

  if (dryRun) {
    for (const step of loaded) console.log(`${step.direction} ${step.version}: ${step.count} statements`);
    console.log('dry-run: no AWS calls made');
    return 0;
  }

  let client;
  try {
    client = createAuroraClient(auroraConfigFromEnv());
  } catch (e) {
    console.error(`migration config missing: ${e.message}`);
    console.error('Set AURORA_SECRET_ARN + AURORA_RESOURCE_ARN from the KassistData-dev stack outputs (never commit them).');
    return 2;
  }

  await client.execute(
    'CREATE TABLE IF NOT EXISTS schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    [],
  );
  const appliedRes = await client.execute('SELECT version FROM schema_migrations ORDER BY version ASC', []);
  // Data API rows arrive as typed field arrays; tolerate both raw shapes.
  const applied = new Set((appliedRes?.records ?? appliedRes ?? []).map((r) => {
    const v = Array.isArray(r) ? r[0] : r.version;
    return v?.stringValue ?? v;
  }));

  for (const step of loaded) {
    if (step.direction === 'up' && applied.has(step.version)) {
      console.log(`skip ${step.version} (already applied)`);
      continue;
    }
    if (step.direction === 'down' && !applied.has(step.version)) {
      console.log(`skip down ${step.version} (not applied)`);
      continue;
    }
    const n = await applyFile(client, step.version, step.direction);
    console.log(`${step.direction} ${step.version}: ${n} statements committed`);
  }
  return 0;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main(process.argv.slice(2))
    .then((code) => process.exit(code))
    .catch((e) => { console.error(`migrations failed: ${e.message}`); process.exit(1); });
}
