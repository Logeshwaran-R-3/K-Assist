// Aurora Serverless v2 Data API client (T-AWS-04 connection strategy:
// HTTPS Data API for dev Lambdas, no VPC/NAT). Values are always sent as
// named parameters — SQL text never interpolates user data.
// Configuration comes from the environment only (secret/resource ARNs
// are operator-supplied at deploy time; nothing is defaulted or faked).
import { createHash, createHmac } from 'node:crypto';
import { ApiError } from './authz.mjs';

export function auroraConfigFromEnv(env = process.env) {
  const secretArn = env.AURORA_SECRET_ARN;
  const resourceArn = env.AURORA_RESOURCE_ARN;
  if (!secretArn || !resourceArn) {
    throw new ApiError(503, 'CONFIG', 'Aurora Data API is not configured: AURORA_SECRET_ARN and AURORA_RESOURCE_ARN are required');
  }
  return {
    secretArn,
    resourceArn,
    database: env.AURORA_DB_NAME || 'kassist',
    region: env.AURORA_REGION || env.AWS_REGION || 'ap-south-1',
  };
}

// Typed Data API parameter: p('id', uuid) / p('n', 42) / p('x', null)
export function param(name, value) {
  if (value === null || value === undefined) return { name, value: { isNull: true } };
  if (typeof value === 'boolean') return { name, value: { booleanValue: value } };
  if (typeof value === 'number') return Number.isInteger(value) ? { name, value: { longValue: value } } : { name, value: { doubleValue: value } };
  return { name, value: { stringValue: String(value) } };
}

// SigV4 signing for the rds-data endpoint (Batch 2): the Data API requires
// IAM-signed requests; an unsigned fetch gets 403 from AWS even with a
// correct Lambda execution role. Zero-dependency signer (node:crypto):
// credentials come from config.credentials or the standard AWS_* env chain
// (in Lambda these are the execution-role credentials). Without credentials
// the request stays unsigned — local tests/fakes only, never production.
function sha256Hex(s) { return createHash('sha256').update(s, 'utf8').digest('hex'); }
function hmac(key, s) { return createHmac('sha256', key).update(s, 'utf8').digest(); }

export function signRdsDataRequest({ url, body, region, credentials, date = new Date() }) {
  const u = new URL(url);
  const amzdate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const datestamp = amzdate.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const headers = {
    host: u.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzdate,
  };
  if (credentials.sessionToken) headers['x-amz-security-token'] = credentials.sessionToken;
  const signedNames = Object.keys(headers).sort();
  const canonicalHeaders = signedNames.map((n) => `${n}:${headers[n]}\n`).join('');
  const canonicalRequest = ['POST', u.pathname, '', canonicalHeaders, signedNames.join(';'), payloadHash].join('\n');
  const scope = `${datestamp}/${region}/rds-data/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzdate, scope, sha256Hex(canonicalRequest)].join('\n');
  const kSigning = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, datestamp), region), 'rds-data'), 'aws4_request');
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex');
  return {
    'content-type': 'application/json',
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzdate,
    ...(credentials.sessionToken ? { 'x-amz-security-token': credentials.sessionToken } : {}),
    authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${signedNames.join(';')}, Signature=${signature}`,
  };
}

function envCredentials(env = process.env) {
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return null;
  return {
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    sessionToken: env.AWS_SESSION_TOKEN || undefined,
  };
}

export function createAuroraClient(config, { fetchImpl = globalThis.fetch, credentials, now } = {}) {
  if (typeof fetchImpl !== 'function') throw new ApiError(503, 'CONFIG', 'fetch is not available for the Aurora Data API client');
  const base = `https://rds-data.${config.region}.amazonaws.com`;
  // Live Data API paths (verified against the dev cluster in Batch 2): the
  // REST path is /Execute, not /ExecuteStatement — the latter returns HTTP
  // 200 with an UnknownOperationException envelope, which must never be
  // mistaken for success (see error-envelope check below).
  const operationPaths = { ExecuteStatement: 'Execute', BeginTransaction: 'BeginTransaction', CommitTransaction: 'CommitTransaction', RollbackTransaction: 'RollbackTransaction' };
  async function call(operation, body) {
    let res;
    const url = `${base}/${operationPaths[operation] ?? operation}`;
    const payloadStr = JSON.stringify(body);
    const creds = credentials ?? envCredentials();
    const headers = creds
      ? signRdsDataRequest({ url, body: payloadStr, region: config.region, credentials: creds, date: now ? now() : new Date() })
      : { 'content-type': 'application/json' };
    try {
      res = await fetchImpl(url, { method: 'POST', headers, body: payloadStr });
    } catch (e) {
      throw new ApiError(503, 'AURORA_UNAVAILABLE', `Aurora Data API unreachable: ${e.message}`);
    }
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new ApiError(503, 'AURORA_UNAVAILABLE', `Aurora Data API ${operation} failed (${res.status}): ${payload.message ?? payload.error ?? 'unknown'}`);
    }
    // Error envelopes can arrive with HTTP 200 (e.g. UnknownOperationException
    // from a wrong path): treat any Output.__type / message payload as failure.
    const envelopeType = payload?.Output?.__type;
    if (envelopeType || payload?.message) {
      throw new ApiError(503, 'AURORA_UNAVAILABLE', `Aurora Data API ${operation} failed: ${envelopeType ?? payload.message}`);
    }
    return payload;
  }
  const client = {
    config,
    async execute(sql, params = [], { transactionId } = {}) {
      return call('ExecuteStatement', {
        secretArn: config.secretArn,
        resourceArn: config.resourceArn,
        database: config.database,
        sql,
        parameters: params,
        includeResultMetadata: true,
        ...(transactionId ? { transactionId } : {}),
      });
    },
    async beginTransaction() {
      const res = await call('BeginTransaction', {
        secretArn: config.secretArn, resourceArn: config.resourceArn, database: config.database,
      });
      return res.transactionId;
    },
    async commitTransaction(transactionId) {
      return call('CommitTransaction', {
        secretArn: config.secretArn, resourceArn: config.resourceArn, database: config.database, transactionId,
      });
    },
    async rollbackTransaction(transactionId) {
      return call('RollbackTransaction', {
        secretArn: config.secretArn, resourceArn: config.resourceArn, database: config.database, transactionId,
      });
    },
    // Runs fn(tx) inside a Data API transaction; rolls back on throw.
    async withTransaction(fn) {
      const transactionId = await client.beginTransaction();
      try {
        const result = await fn(transactionId);
        await client.commitTransaction(transactionId);
        return result;
      } catch (e) {
        await client.rollbackTransaction(transactionId).catch(() => {});
        throw e;
      }
    },
  };
  return client;
}

// Reads one Data API result row into a plain object keyed by column
// metadata names. Values arrive typed ({stringValue}|{longValue}|...).
export function rowToObject(result, rowIndex = 0) {
  const columns = (result.columnMetadata ?? []).map((c) => c.name);
  const fields = result.records?.[rowIndex] ?? [];
  const out = {};
  columns.forEach((name, i) => {
    const f = fields[i] ?? {};
    out[name] = f.stringValue ?? f.longValue ?? f.doubleValue ?? f.booleanValue ?? null;
  });
  return out;
}
export function rowsToObjects(result) {
  return (result.records ?? []).map((_, i) => rowToObject(result, i));
}
