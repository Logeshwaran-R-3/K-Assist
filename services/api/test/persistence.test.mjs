import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAuroraClient, auroraConfigFromEnv, param, signRdsDataRequest, castUuidParamsInValues } from '../src/aurora-client.mjs';
import { createMemoryRepositories, createAuroraRepositories } from '../src/repositories.mjs';
import { createStaffStore } from '../src/staff.mjs';

const CFG = { secretArn: 'arn:aws:secretsmanager:ap-south-1:1:secret:x', resourceArn: 'arn:aws:rds:ap-south-1:1:cluster:y', database: 'kassist', region: 'ap-south-1' };

test('aurora config refuses to fabricate operator values', () => {
  assert.throws(() => auroraConfigFromEnv({}), (e) => e.code === 'CONFIG');
  assert.throws(() => auroraConfigFromEnv({ AURORA_SECRET_ARN: 's' }), (e) => e.code === 'CONFIG');
  const cfg = auroraConfigFromEnv({ AURORA_SECRET_ARN: 's', AURORA_RESOURCE_ARN: 'r', AWS_REGION: 'ap-south-1' });
  assert.equal(cfg.database, 'kassist');
});

test('aurora client sends named parameters only (no interpolation) and maps transactions', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    if (url.endsWith('/BeginTransaction')) return { ok: true, json: async () => ({ transactionId: 'tx-1' }) };
    if (url.endsWith('/Execute')) {
      return {
        ok: true,
        json: async () => ({
          columnMetadata: [{ name: 'id' }, { name: 'mobile_e164' }],
          records: [[{ stringValue: 'u-1' }, { stringValue: '+919876500001' }]],
        }),
      };
    }
    return { ok: true, json: async () => ({}) };
  };
  const client = createAuroraClient(CFG, { fetchImpl });
  const repos = createAuroraRepositories(client);
  const found = await repos.memberships.findByShopMobile('shop-1', '+919876500001');
  assert.equal(found.mobile, '+919876500001');
  const exec = calls.find((c) => c.url.endsWith('/Execute'));
  assert.match(exec.body.sql, /:mobile/);
  assert.equal(exec.body.sql.includes('+919876500001'), false); // value never in SQL text
  assert.deepEqual(exec.body.parameters, [param('shopId', 'shop-1'), param('mobile', '+919876500001')]);

  const txResult = await client.withTransaction(async (txId) => {
    assert.equal(txId, 'tx-1');
    return client.execute('UPDATE shop_memberships SET status = :s', [param('s', 'Revoked')], { transactionId: txId });
  });
  assert.ok(txResult);
  assert.ok(calls.some((c) => c.url.endsWith('/CommitTransaction')));
});

test('aurora inventory.listMovements accepts the {shopId, variantId} contract (Batch 3 live regression)', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(JSON.parse(init.body));
    return { ok: true, json: async () => ({ columnMetadata: [], records: [] }) };
  };
  const repos = createAuroraRepositories(createAuroraClient(CFG, { fetchImpl }));
  await repos.inventory.listMovements({ shopId: 'shop-1', variantId: 'v-1' });
  const exec = calls.find((c) => /inventory_movements/.test(c.sql));
  assert.ok(exec, 'expected an inventory_movements query');
  assert.deepEqual(exec.parameters, [param('shopId', 'shop-1'), param('variantId', 'v-1')]);
});

test('uuid params cast to ::uuid in VALUES/SET only, WHERE untouched (Batch 3 live regression)', () => {
  const U = '550e8400-e29b-41d4-a716-446655440000';
  const params = [param('id', U), param('shopId', U), param('sub', U), param('name', 'x')];
  assert.equal(
    castUuidParamsInValues('INSERT INTO t (id, shop_id, name) VALUES (:id, :shopId, :name)', params),
    'INSERT INTO t (id, shop_id, name) VALUES (:id::uuid, :shopId::uuid, :name)',
  );
  assert.equal(
    castUuidParamsInValues('UPDATE t SET shop_id = :shopId WHERE id::text = :id', params),
    'UPDATE t SET shop_id = :shopId::uuid WHERE id::text = :id',
  );
  assert.equal(
    castUuidParamsInValues('SELECT id FROM users WHERE cognito_sub = :sub OR id::text = :sub', [param('sub', U)]),
    'SELECT id FROM users WHERE cognito_sub = :sub OR id::text = :sub',
  );
  assert.equal(
    castUuidParamsInValues('INSERT INTO t (id) VALUES (:id::uuid)', params),
    'INSERT INTO t (id) VALUES (:id::uuid)',
  );
  assert.equal(
    castUuidParamsInValues('INSERT INTO t (payload, note) VALUES (:payload, :note)', [param('payload', '{"a":1}'), param('note', '{not json')]),
    'INSERT INTO t (payload, note) VALUES (:payload::jsonb, :note)',
  );
  assert.equal(
    castUuidParamsInValues('INSERT INTO t (created_at) VALUES (:at)', [param('at', '2026-12-18T10:00:00.000Z')]),
    'INSERT INTO t (created_at) VALUES (:at::timestamptz)',
  );
});

test('aurora client: HTTP-200 error envelope is a failure, never silent success (Batch 2 regression)', async () => {
  const fetchImpl = async () => ({
    ok: true,
    json: async () => ({ Output: { __type: 'com.amazon.coral.service#UnknownOperationException' }, Version: '1.0' }),
  });
  const client = createAuroraClient(CFG, { fetchImpl });
  await assert.rejects(client.execute('select 1'), (e) => e.code === 'AURORA_UNAVAILABLE' && /UnknownOperationException/.test(e.message));
});

test('aurora client: auto-pause "resuming" failures retry with backoff (Batch 3 live regression)', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    if (calls < 3) return { ok: false, status: 400, json: async () => ({ message: 'The Aurora DB instance is resuming after being auto-paused. Please wait a few seconds and try again.' }) };
    return { ok: true, json: async () => ({ records: [[{ longValue: 1 }]] }) };
  };
  const client = createAuroraClient(CFG, { fetchImpl, resumeRetryDelaysMs: [0, 0] });
  const res = await client.execute('select 1');
  assert.equal(calls, 3);
  assert.equal(res.records[0][0].longValue, 1);
});

test('SigV4 signer: deterministic vector (regression pin; AWS acceptance is a dev-smoke check)', () => {
  const headers = signRdsDataRequest({
    url: 'https://rds-data.ap-south-1.amazonaws.com/ExecuteStatement',
    body: '{"secretArn":"s"}',
    region: 'ap-south-1',
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    date: new Date('2026-01-02T03:04:05Z'),
  });
  assert.equal(headers['x-amz-date'], '20260102T030405Z');
  assert.equal(headers['x-amz-content-sha256'], '8c97973347d7e6d47c777ea268961c513c886eeb139356fe1f822b0b1ccacdcd');
  assert.equal(
    headers.authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260102/ap-south-1/rds-data/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=1e4fbd91b808d78458d51cc8aafcffacabdb3f61ab2a7447509af34ed1ab6219',
  );
});

test('aurora client signs only when credentials are configured (fakes stay unsigned)', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(init.headers); return { ok: true, json: async () => ({ transactionId: 'tx' }) }; };
  const unsigned = createAuroraClient(CFG, { fetchImpl, credentials: null });
  await unsigned.beginTransaction().catch(() => {});
  const signed = createAuroraClient(CFG, {
    fetchImpl,
    credentials: { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' },
    now: () => new Date('2026-01-02T03:04:05Z'),
  });
  await signed.beginTransaction();
  assert.ok(seen[1].authorization?.startsWith('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20260102/ap-south-1/rds-data/aws4_request'));
  assert.ok(seen[1]['x-amz-date']);
});

test('aurora client surfaces outages as 503 AURORA_UNAVAILABLE (zero partial-write contract)', async () => {
  const client = createAuroraClient(CFG, { fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
  await assert.rejects(client.execute('SELECT 1'), (e) => e.status === 503 && e.code === 'AURORA_UNAVAILABLE');
});

test('memory repositories expose the same contract (insert/list/active round-trip)', async () => {
  const repos = createMemoryRepositories(createStaffStore());
  const record = await repos.memberships.insert({
    id: repos.memberships.nextId(), shopId: 'shop-1', userId: 'u-1', mobile: '9000000001',
    name: 'Kumar', perms: ['stockView'], status: 'Active', invitedBy: 'o-1', createdAt: '2026-12-18T10:00:00.000Z', updatedAt: '2026-12-18T10:00:00.000Z',
  });
  assert.equal((await repos.memberships.getById(record.id)).mobile, '9000000001');
  assert.equal((await repos.memberships.listActiveByUser('u-1')).length, 1);
  assert.equal((await repos.memberships.findByShopMobile('shop-1', '9000000001')).id, record.id);
  await repos.shelf.put({ shopId: 'shop-1', variantId: 'v1', location: 'Rack 3', rack: 'Rack 3', shelf: null, updatedBy: 'o-1', updatedAt: '2026-12-18T10:00:00.000Z' });
  assert.equal(await repos.shelf.getLocation('shop-1', 'v1'), 'Rack 3');
  assert.equal(repos.shelf.history.length, 1);
});
