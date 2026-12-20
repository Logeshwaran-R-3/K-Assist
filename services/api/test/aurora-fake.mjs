// Test double for the Aurora Data API client (services/api/src/aurora-client.mjs
// contract: execute/beginTransaction/commitTransaction/rollbackTransaction/
// withTransaction). Executes the repositories' real SQL against an in-memory
// SQLite database whose schema is mechanically transformed from the actual
// PG migrations (db/migrations/*.up.sql): types map uuid/timestamptz/jsonb ->
// TEXT, boolean -> INTEGER (converted back on read), now() -> CURRENT_TIMESTAMP,
// ::text casts stripped, ALTER-ADD-FK + extension/REVOKE statements dropped.
// This exercises SQL generation, mapping, transactions, FKs and reload
// semantics; it is NOT a substitute for a staging Aurora smoke (T-AWS-14).
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const BOOL_COLS = new Set([
  'is_primary', 'negative_stock_flag', 'threshold_is_default', 'provisional',
  'location_consent', 'extra_qty_flag',
]);

// PostgreSQL allows table constraints intermixed with column definitions;
// SQLite requires columns first. Reorder trailing constraint lines within
// each CREATE TABLE body (0001 style: one column per line).
function reorderTableConstraints(sql) {
  return sql.replace(/CREATE TABLE (\w+) \(([\s\S]*?)\n\);/g, (_m, name, body) => {
    const lines = body.split('\n');
    const cols = [];
    const cons = [];
    for (const line of lines) {
      const t = line.trim();
      if (/^(UNIQUE|PRIMARY KEY|CONSTRAINT|FOREIGN KEY)\b/.test(t)) cons.push(line);
      else cols.push(line);
    }
    const items = [...cols, ...cons]
      .map((l) => l.replace(/,\s*$/, ''))
      .filter((l) => l.trim().length > 0);
    const joined = items.map((l, i) => (i < items.length - 1 ? `${l},` : l)).join('\n');
    return `CREATE TABLE ${name} (\n${joined}\n);`;
  });
}

export function pgDdlToSqlite(sql) {
  let s = sql;
  s = s.replace(/CREATE EXTENSION[^\n;]*;?/gi, '');
  s = s.replace(/^\s*REVOKE[^\n;]*;?/gim, '');
  s = s.replace(/ALTER TABLE \w+ ADD CONSTRAINT \w+ FOREIGN KEY[\s\S]*?;/gi, '');
  s = s.replace(/ALTER TABLE products DROP CONSTRAINT[^;]*;/gi, '');
  s = s.replace(/ALTER TABLE products ADD CONSTRAINT products_status_check[\s\S]*?;/gi, '');
  s = s.replace(/\btext\[\]/gi, 'TEXT');
  s = s.replace(/\bdouble precision\b/gi, 'REAL');
  s = s.replace(/\btimestamptz\b/gi, 'TEXT');
  s = s.replace(/\bjsonb\b/gi, 'TEXT');
  s = s.replace(/\bboolean\b/gi, 'INTEGER');
  s = s.replace(/\bbigint\b/gi, 'INTEGER');
  s = s.replace(/\bnumeric\b/gi, 'REAL');
  s = s.replace(/\buuid\b/gi, 'TEXT');
  s = s.replace(/gen_random_uuid\(\)/gi, "'00000000-0000-0000-0000-000000000000'");
  s = s.replace(/\bnow\(\)/gi, 'CURRENT_TIMESTAMP');
  s = s.replace(/\bDEFAULT false\b/gi, 'DEFAULT 0');
  s = s.replace(/\bDEFAULT true\b/gi, 'DEFAULT 1');
  s = s.replace(/::[a-zA-Z_][a-zA-Z0-9_]*/g, '');
  s = s.replace(/CHECK \([^)]*~[^)]*\)/g, ''); // PG regex-match operator has no SQLite equivalent
  s = s.replace(/ALTER TABLE (\w+)((?:\s+ADD COLUMN[\s\S]*?)+);/g, (_m, table, rest) => (
    rest.split(/,\s*(?=ADD COLUMN)/).map((a) => a.trim()).filter(Boolean)
      .map((a) => `ALTER TABLE ${table} ${a};`).join('\n')
  )); // SQLite: one ADD COLUMN per ALTER
  s = reorderTableConstraints(s);
  return s;
}

function sqlValue(p) {
  const v = p.value ?? p; // aurora-client param() nests the typed value under .value
  if (v.isNull) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.longValue !== undefined) return Number(v.longValue);
  if (v.doubleValue !== undefined) return Number(v.doubleValue);
  if (v.booleanValue !== undefined) return v.booleanValue ? 1 : 0;
  return null;
}

function cell(v, col) {
  if (v === null || v === undefined) return { isNull: true };
  if (typeof v === 'bigint') return { longValue: Number(v) };
  if (BOOL_COLS.has(col) && typeof v === 'number') return { booleanValue: !!v };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { longValue: v } : { doubleValue: v };
  return { stringValue: String(v) };
}

export function createFakeAuroraClient(ddlSql) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(pgDdlToSqlite(ddlSql));
  let txCounter = 0;
  const activeTx = new Set();

  function translate(sql, params) {
    const byName = new Map((params ?? []).map((p) => [p.name, sqlValue(p)]));
    const values = [];
    const cleaned = sql.replace(/::[a-zA-Z_][a-zA-Z0-9_]*/g, '').replace(/\bnow\(\)/gi, 'CURRENT_TIMESTAMP');
    const out = cleaned.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_m, name) => {
      values.push(byName.get(name) ?? null);
      return '?';
    });
    return { out, values };
  }

  const client = {
    db, // exposed for seeding/assertions
    async execute(sql, params = []) {
      const { out, values } = translate(sql, params);
      const stmt = db.prepare(out);
      if (/^\s*(SELECT|WITH)\b/i.test(out)) {
        const rows = stmt.all(...values);
        if (!rows.length) return { records: [], columnMetadata: [] };
        const cols = Object.keys(rows[0]);
        return {
          columnMetadata: cols.map((name) => ({ name })),
          records: rows.map((r) => cols.map((c) => cell(r[c], c))),
        };
      }
      const res = stmt.run(...values);
      return { records: [], columnMetadata: [], updatedRecordCount: Number(res.changes ?? 0) };
    },
    async beginTransaction() {
      db.exec('BEGIN IMMEDIATE');
      const transactionId = `fake-tx-${++txCounter}`;
      activeTx.add(transactionId);
      return { transactionId };
    },
    async commitTransaction(transactionId) {
      db.exec('COMMIT');
      activeTx.delete(transactionId);
    },
    async rollbackTransaction(transactionId) {
      db.exec('ROLLBACK');
      activeTx.delete(transactionId);
    },
    async withTransaction(fn) {
      const { transactionId } = await client.beginTransaction();
      try {
        const result = await fn(transactionId);
        await client.commitTransaction(transactionId);
        return result;
      } catch (err) {
        await client.rollbackTransaction(transactionId);
        throw err;
      }
    },
  };
  return client;
}

export function loadMigrationsSql(root = new URL('../../../', import.meta.url)) {
  const read = (p) => readFileSync(new URL(p, root), 'utf8');
  return [
    read('db/migrations/0001_init.up.sql'),
    read('db/migrations/0002_gstin_registry.up.sql'),
    read('db/migrations/0003_aurora_persistence.up.sql'),
    read('db/migrations/0004_push_tokens.up.sql'),
  ].join('\n');
}
