// T-020 client wiring: api.js Cognito OTP session handling, exercised in a
// vm sandbox with a stubbed Cognito Identity API + stubbed app API. Covers
// both the existing-user OTP challenge and the new-user sign-up challenge,
// token storage, refresh-on-401 retry, logout, demo mode, and the
// config-missing guard. No network, no AWS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const root = new URL('../../../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const API_SRC = read('apps/mobile/public/api.js');

const LIVE_CFG = {
  apiBaseUrl: 'https://api.example.test',
  region: 'ap-south-1',
  cognito: { businessPoolId: 'ap-south-1_pool123', businessClientId: 'client123' },
};

function jsonRes(status, data) {
  return { ok: status >= 200 && status < 300, status, statusText: status === 200 ? 'OK' : 'Error', json: async () => data };
}

// Cognito stub keyed by X-Amz-Target op; records every call for assertions.
// opts.newUser: first USER_AUTH InitiateAuth answers UserNotFound once.
function cognitoStub(opts = {}) {
  const calls = [];
  let userNotFoundLeft = opts.newUser ? 1 : 0;
  const fetchImpl = async (url, init = {}) => {
    const target = (init.headers || {})['X-Amz-Target'] || '';
    const op = target.split('.').pop();
    const body = init.body ? JSON.parse(init.body) : {};
    calls.push({ url: String(url), op, body, headers: init.headers || {} });
    if (String(url).includes('cognito-idp')) {
      if (op === 'InitiateAuth' && body.AuthFlow === 'USER_AUTH') {
        if (userNotFoundLeft > 0) {
          userNotFoundLeft -= 1;
          return jsonRes(400, { __type: 'UserNotFoundException', message: 'User does not exist.' });
        }
        return jsonRes(200, {
          ChallengeName: opts.newUser ? 'SIGN_UP_CONFIRMATION_CODE' : 'SIGNIN_CONFIRMATION_CODE',
          Session: 'sess-1',
          ChallengeParameters: { USERNAME: body.AuthParameters.USERNAME },
        });
      }
      if (op === 'InitiateAuth' && body.AuthFlow === 'USER_PASSWORD_AUTH') {
        if (body.AuthParameters.PASSWORD !== 'Demo1234') return jsonRes(400, { __type: 'NotAuthorizedException', message: 'Incorrect username or password.' });
        return jsonRes(200, { AuthenticationResult: { AccessToken: 'at-demo', IdToken: 'it-demo', RefreshToken: 'rt-demo', ExpiresIn: 3600, TokenType: 'Bearer' } });
      }
      if (op === 'SignUp') return jsonRes(200, { UserConfirmed: false, UserSub: 'sub-new' });
      if (op === 'RespondToAuthChallenge') {
        const code = body.ChallengeResponses.SIGNIN_CONFIRMATION_CODE
          || body.ChallengeResponses.SIGN_UP_CONFIRMATION_CODE
          || body.ChallengeResponses.SIGNUP_CONFIRMATION_CODE;
        if (code !== '654321') return jsonRes(400, { __type: 'CodeMismatchException', message: 'Invalid verification code provided.' });
        return jsonRes(200, {
          AuthenticationResult: { AccessToken: 'at-1', IdToken: 'it-1', RefreshToken: 'rt-1', ExpiresIn: 3600, TokenType: 'Bearer' },
        });
      }
      if (op === 'InitiateAuth' && body.AuthFlow === 'REFRESH_TOKEN_AUTH') {
        if (opts.refreshMode === 'network') throw new TypeError('Failed to fetch');
        if (opts.refreshMode === 'definitive') return jsonRes(400, { __type: 'NotAuthorizedException', message: 'Invalid Refresh Token' });
        return jsonRes(200, { AuthenticationResult: { AccessToken: 'at-2', IdToken: 'it-2', ExpiresIn: 3600, TokenType: 'Bearer' } });
      }
      if (op === 'GlobalSignOut') return jsonRes(200, {});
      return jsonRes(400, { __type: 'InvalidParameterException', message: `stub: unhandled ${op}` });
    }
    // App API stub: first call 401s (expired token), retry after refresh 200s.
    const authz = (init.headers || {}).Authorization || '';
    if (!authz) return jsonRes(401, { error: { code: 'UNAUTHORIZED', message: 'no token' } });
    if (authz === 'Bearer it-1') return jsonRes(401, { error: { code: 'UNAUTHORIZED', message: 'expired' } });
    return jsonRes(200, { userId: 'u-1', role: 'Retailer', shopIds: ['shop-1'] });
  };
  return { calls, fetchImpl };
}

function loadApi({ config = LIVE_CFG, fetchImpl } = {}) {
  const store = new Map();
  const sandbox = {
    console,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: fetchImpl || (async () => jsonRes(500, {})),
    crypto: globalThis.crypto,
  };
  sandbox.window = { KASSIST_CONFIG: config, crypto: globalThis.crypto };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(API_SRC, sandbox, { filename: 'api.js' });
  return { API: sandbox.window.KASSIST_API, store };
}

test('auth: demoAuth mode (Batch 3) signs seeded users in with demo OTP 123456 via USER_PASSWORD_AUTH, no SMS challenge', async () => {
  const { calls, fetchImpl } = cognitoStub();
  const { API, store } = loadApi({ config: { ...LIVE_CFG, apiPrefix: '', demoAuth: true, demoPassword: 'Demo1234' }, fetchImpl });
  assert.equal(API.demoAuth, true);
  const req = await API.auth.requestOtp('9000000001');
  assert.equal(req.demo, true);
  assert.equal(calls.length, 0, 'demo requestOtp must not call Cognito (no SMS)');
  await assert.rejects(() => API.auth.verifyOtp('000000'), (e) => e.code === 'INVALID_OTP');
  const out = await API.auth.verifyOtp('123456');
  assert.equal(out.signedIn, true);
  assert.equal(out.demo, true);
  assert.equal(store.get('kassist_id_token'), 'it-demo');
  const init = calls.find((c) => c.op === 'InitiateAuth');
  assert.equal(init.body.AuthFlow, 'USER_PASSWORD_AUTH');
  assert.equal(init.body.AuthParameters.USERNAME, '+919000000001');
  // Stage-root prefix: app calls go to {base}{path} with no /api/v1 segment.
  await API.get('/me');
  const appCall = calls.find((c) => c.url.includes('api.example.test'));
  assert.equal(appCall.url, 'https://api.example.test/me');
});

test('auth: requestOtp normalizes Indian mobile and starts USER_AUTH OTP challenge', async () => {
  const { calls, fetchImpl } = cognitoStub();
  const { API } = loadApi({ fetchImpl });
  const out = await API.auth.requestOtp('98765 43210');
  assert.equal(out.sent, true);
  assert.equal(out.phone, '+919876543210');
  assert.equal(out.challenge, 'SIGNIN_CONFIRMATION_CODE');
  const init = calls.find((c) => c.op === 'InitiateAuth');
  assert.equal(init.body.AuthFlow, 'USER_AUTH');
  assert.equal(init.body.ClientId, 'client123');
  assert.equal(init.body.AuthParameters.USERNAME, '+919876543210');
  assert.equal(init.body.AuthParameters.PREFERRED_CHALLENGE, 'SIGNIN_CONFIRMATION_CODE');
  assert.match(init.url, /^https:\/\/cognito-idp\.ap-south-1\.amazonaws\.com\//);
});

test('auth: verifyOtp rejects wrong code, stores tokens on success', async () => {
  const { fetchImpl } = cognitoStub();
  const { API, store } = loadApi({ fetchImpl });
  await API.auth.requestOtp('9876543210');
  await assert.rejects(() => API.auth.verifyOtp('000000'), (e) => e.code === 'INVALID_OTP');
  const out = await API.auth.verifyOtp('654321');
  assert.equal(out.signedIn, true);
  assert.equal(store.get('kassist_token'), 'at-1');
  assert.equal(store.get('kassist_id_token'), 'it-1');
  assert.equal(store.get('kassist_refresh_token'), 'rt-1');
  assert.ok(Number(store.get('kassist_token_expires_at')) > Date.now(), 'expiry recorded');
  assert.equal(API.auth.isSignedIn(), true);
  assert.equal(API.auth.getAccessToken(), 'at-1');
});

test('auth: verifyOtp without requestOtp fails NO_OTP_REQUEST (no bypass)', async () => {
  const { fetchImpl } = cognitoStub();
  const { API } = loadApi({ fetchImpl });
  await assert.rejects(() => API.auth.verifyOtp('654321'), (e) => e.code === 'NO_OTP_REQUEST');
});

test('auth: new number falls back SignUp -> SIGN_UP challenge -> tokens', async () => {
  const { calls, fetchImpl } = cognitoStub({ newUser: true });
  const { API, store } = loadApi({ fetchImpl });
  const out = await API.auth.requestOtp('9123456780');
  assert.equal(out.challenge, 'SIGN_UP_CONFIRMATION_CODE');
  const signUp = calls.find((c) => c.op === 'SignUp');
  assert.ok(signUp, 'SignUp fallback must run');
  assert.equal(signUp.body.Username, '+919123456780');
  assert.deepEqual(signUp.body.UserAttributes, [{ Name: 'phone_number', Value: '+919123456780' }]);
  await API.auth.verifyOtp('654321');
  const respond = calls.find((c) => c.op === 'RespondToAuthChallenge');
  assert.equal(respond.body.ChallengeName, 'SIGN_UP_CONFIRMATION_CODE');
  assert.equal(respond.body.ChallengeResponses.SIGN_UP_CONFIRMATION_CODE, '654321');
  assert.equal(store.get('kassist_token'), 'at-1');
});

test('auth: send() refreshes once on 401, retries with new token, keeps refresh token', async () => {
  const { calls, fetchImpl } = cognitoStub();
  const { API, store } = loadApi({ fetchImpl });
  await API.auth.requestOtp('9876543210');
  await API.auth.verifyOtp('654321');
  const me = await API.get('/me');
  assert.equal(me.userId, 'u-1');
  const refresh = calls.find((c) => c.op === 'InitiateAuth' && c.body.AuthFlow === 'REFRESH_TOKEN_AUTH');
  assert.ok(refresh, 'refresh flow must run after 401');
  assert.equal(refresh.body.AuthParameters.REFRESH_TOKEN, 'rt-1');
  const apiCalls = calls.filter((c) => c.url.includes('api.example.test'));
  assert.equal(apiCalls.length, 2, 'original + one retry');
  assert.equal(apiCalls[0].headers.Authorization, 'Bearer it-1', 'API calls send the ID token (APIGW authorizer aud check)');
  assert.equal(apiCalls[1].headers.Authorization, 'Bearer it-2');
  assert.equal(store.get('kassist_refresh_token'), 'rt-1', 'refresh token survives refresh response');
  assert.equal(store.get('kassist_token'), 'at-2');
});

test('auth P1-D1: transient refresh failure (network) keeps the session', async () => {
  const { fetchImpl } = cognitoStub({ refreshMode: 'network' });
  const { API, store } = loadApi({ fetchImpl });
  await API.auth.requestOtp('9876543210');
  await API.auth.verifyOtp('654321');
  store.set('kassist_token_expires_at', String(Date.now() - 1000)); // expired access token
  await assert.rejects(() => API.get('/me'), (e) => e.status === 401);
  assert.equal(store.get('kassist_refresh_token'), 'rt-1', 'refresh token survives a transient failure');
  assert.equal(store.get('kassist_id_token'), 'it-1', 'session tokens are not cleared on network errors');
  assert.equal(API.auth.isSignedIn(), true);
});

test('auth P1-D1: definitive refresh rejection (400) clears the session', async () => {
  const { fetchImpl } = cognitoStub({ refreshMode: 'definitive' });
  const { API, store } = loadApi({ fetchImpl });
  await API.auth.requestOtp('9876543210');
  await API.auth.verifyOtp('654321');
  store.set('kassist_token_expires_at', String(Date.now() - 1000));
  await assert.rejects(() => API.get('/me'), (e) => e.status === 401);
  assert.equal(store.get('kassist_refresh_token'), undefined, 'definitive rejection clears stored tokens');
  assert.equal(API.auth.isSignedIn(), false);
});

test('auth: logout calls GlobalSignOut and clears stored session', async () => {
  const { calls, fetchImpl } = cognitoStub();
  const { API, store } = loadApi({ fetchImpl });
  await API.auth.requestOtp('9876543210');
  await API.auth.verifyOtp('654321');
  await API.auth.logout();
  const signOut = calls.find((c) => c.op === 'GlobalSignOut');
  assert.ok(signOut, 'GlobalSignOut must be called');
  assert.equal(signOut.body.AccessToken, 'at-1');
  assert.equal(store.has('kassist_token'), false);
  assert.equal(store.has('kassist_refresh_token'), false);
  assert.equal(API.auth.isSignedIn(), false);
});

test('auth: demo mode keeps 123456 rule behind the same surface, no network', async () => {
  let fetchCalled = false;
  const { API } = loadApi({
    config: { apiBaseUrl: '', region: 'ap-south-1', cognito: { businessPoolId: '', businessClientId: '' } },
    fetchImpl: async () => { fetchCalled = true; return jsonRes(500, {}); },
  });
  assert.equal(API.live, false);
  const sent = await API.auth.requestOtp('9876543210');
  assert.equal(sent.demo, true);
  await assert.rejects(() => API.auth.verifyOtp('000000'), (e) => e.code === 'INVALID_OTP');
  const ok = await API.auth.verifyOtp('123456');
  assert.equal(ok.demo, true);
  assert.equal(fetchCalled, false, 'demo auth must not touch the network');
});

test('auth: live base without client ID fails CONFIG_MISSING, never invents IDs', async () => {
  const { fetchImpl } = cognitoStub();
  const { API } = loadApi({
    config: { apiBaseUrl: 'https://api.example.test', region: 'ap-south-1', cognito: { businessPoolId: '', businessClientId: '' } },
    fetchImpl,
  });
  assert.equal(API.live, true);
  await assert.rejects(() => API.auth.requestOtp('9876543210'), (e) => e.code === 'CONFIG_MISSING');
});

test('app.js onboarding wires live auth + verification endpoint, demo hint live-gated', () => {
  const app = read('apps/mobile/public/app.js');
  for (const needle of ['API.auth.requestOtp', 'API.auth.verifyOtp', 'API.auth.logout', "API.post('/shops/verification'", 'data-action="sign-out"'])
    assert.ok(app.includes(needle), `app.js missing live wiring: ${needle}`);
  assert.ok(app.includes('evaluateShopVerification(d)'), 'demo verification path must remain');
  // Demo hint shows in demo mode AND dev demoAuth mode; hidden only for
  // real-SMS live mode (Batch 3).
  assert.ok(app.includes("API.live && !API.demoAuth ? '' :") && app.includes("t('demo')"), 'demo hint must be hidden only in real-SMS live mode');
});
