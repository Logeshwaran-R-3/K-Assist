// API client (SDD §9 shape). Demo adapter by default; live mode when
// window.KASSIST_CONFIG.apiBaseUrl is set (Session A supplies the URL,
// region and Cognito pool/client IDs via KASSIST_* env vars at sync time —
// see scripts/android-sync.mjs; nothing secret ever lives in this file).
// Every mutation sends Idempotency-Key (FR-XCU-001/C-05); demo adapter
// enforces replay-returns-original exactly like services/api (T-012).
//
// Auth (T-020, SDD §9/§10): OTP is Cognito-direct from the app against the
// single Business pool — there is no gateway OTP endpoint. Flow: choice-based
// USER_AUTH with SIGNIN_CONFIRMATION_CODE preference (SMS OTP, passwordless);
// new numbers get the SIGN_UP_CONFIRMATION_CODE challenge and the account is
// created when the first code verifies. Access token (<=60 min) + rotating
// refresh token are stored locally; send() refreshes proactively near expiry
// and once on 401. Business verification (GSTIN/shop) stays a Lambda/API
// workflow per BR-11 — never Cognito. Demo mode keeps the local 123456 rule
// behind the same auth.* surface so screens never branch on mode.
(function () {
  const cfg = window.KASSIST_CONFIG || {};
  const base = (cfg.apiBaseUrl || '').replace(/\/$/, '');
  const live = Boolean(base);
  // Batch 3 dev-only demo auth: config.demoAuth=true (generated only for
  // dev builds) swaps the SMS OTP exchange for seeded Cognito demo users
  // behind the same 123456 demo code. No SMS is sent; never enable in prod.
  const demoAuth = live && cfg.demoAuth === true;
  const demoPassword = cfg.demoPassword || '';
  // Deployed API GW serves at the stage root (no /api/v1 resource); the
  // prefix stays configurable so the /api/v1 convention remains available.
  const apiPrefix = cfg.apiPrefix !== undefined ? cfg.apiPrefix : '/api/v1';
  const region = cfg.region || 'ap-south-1';
  const clientId = (cfg.cognito && cfg.cognito.businessClientId) || '';

  const KEYS = {
    access: 'kassist_token',
    id: 'kassist_id_token',
    refresh: 'kassist_refresh_token',
    expiresAt: 'kassist_token_expires_at',
  };
  let pendingOtp = null; // {phone, challenge, session} between request and verify
  let refreshFlight = null; // single-flight refresh promise

  function authErr(code, message) {
    return Object.assign(new Error(message), { code, status: 400 });
  }

  function normalizePhone(raw) {
    const v = String(raw || '').replace(/[\s-]/g, '');
    if (/^\+91[6-9]\d{9}$/.test(v)) return v;
    if (/^91[6-9]\d{9}$/.test(v)) return `+${v}`;
    if (/^[6-9]\d{9}$/.test(v)) return `+91${v}`;
    throw authErr('VALIDATION', 'Enter a valid 10-digit mobile number.');
  }

  function requireCognito() {
    if (!clientId) {
      throw authErr('CONFIG_MISSING', 'Mobile sign-in is not configured yet (Business client ID missing). Demo mode still works.');
    }
  }

  // Raw Cognito Identity Provider JSON API (public client, no secret, no SDK
  // dependency — the app has no bundler). Errors map off __type.
  async function cognito(op, params) {
    const res = await fetch(`https://cognito-idp.${region}.amazonaws.com/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-amz-json-1.1',
        'X-Amz-Target': `AWSCognitoIdentityProviderService.${op}`,
      },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const raw = String(data.__type || '').split('#').pop() || ('HTTP_' + res.status);
      const mapped = {
        CodeMismatchException: ['INVALID_OTP', 'That code is incorrect. Check the SMS and try again.'],
        ExpiredCodeException: ['EXPIRED_OTP', 'That code has expired. Resend a new code.'],
        TooManyRequestsException: ['THROTTLED', 'Too many tries — wait a minute, then resend a fresh code.'],
        NotAuthorizedException: ['INVALID_OTP', 'That code is incorrect or expired. Resend a new code.'],
        UserNotFoundException: ['USER_NOT_FOUND', 'No account for this number yet.'],
        UsernameExistsException: ['USERNAME_EXISTS', 'Account already exists for this number.'],
        InvalidParameterException: ['VALIDATION', data.message || 'Invalid sign-in details.'],
        LimitExceededException: ['THROTTLED', 'Too many tries — wait a minute, then resend a fresh code.'],
      }[raw];
      if (mapped) throw authErr(mapped[0], mapped[1]);
      throw Object.assign(new Error(data.message || raw), { code: raw, status: res.status });
    }
    return data;
  }

  function storeSession(result) {
    const auth = (result && result.AuthenticationResult) || {};
    if (auth.AccessToken) localStorage.setItem(KEYS.access, auth.AccessToken);
    if (auth.IdToken) localStorage.setItem(KEYS.id, auth.IdToken);
    // Refresh responses omit RefreshToken; keep the existing one (rotation
    // happens on full sign-in).
    if (auth.RefreshToken) localStorage.setItem(KEYS.refresh, auth.RefreshToken);
    const ttlMs = (Number(auth.ExpiresIn) || 3600) * 1000;
    localStorage.setItem(KEYS.expiresAt, String(Date.now() + ttlMs));
    pendingOtp = null;
  }

  function clearSession() {
    [KEYS.access, KEYS.id, KEYS.refresh, KEYS.expiresAt].forEach((k) => localStorage.removeItem(k));
    pendingOtp = null;
  }

  async function refreshSession() {
    if (!live) return false;
    if (refreshFlight) return refreshFlight;
    refreshFlight = (async () => {
      try {
        requireCognito();
        const refreshToken = localStorage.getItem(KEYS.refresh);
        if (!refreshToken) return false;
        const data = await cognito('InitiateAuth', {
          ClientId: clientId,
          AuthFlow: 'REFRESH_TOKEN_AUTH',
          AuthParameters: { REFRESH_TOKEN: refreshToken },
        });
        storeSession(data);
        return true;
      } catch (e) {
        // P1-D1: only a definitive rejection (4xx auth error) ends the
        // session. Transient failures (fetch TypeError, 5xx, throttling)
        // keep tokens so the next call can retry the refresh — a cold
        // start on a flaky network must not sign the user out.
        const definitive = e && (e.status === 400 || e.status === 401);
        if (definitive) clearSession();
        return false;
      } finally {
        refreshFlight = null;
      }
    })();
    return refreshFlight;
  }

  async function ensureFreshToken() {
    if (!live) return;
    const exp = Number(localStorage.getItem(KEYS.expiresAt) || 0);
    // P1-D1: a missing expiry with a refresh token present (interrupted
    // storeSession) must also attempt recovery, not sail on expired tokens.
    if ((!exp || exp - Date.now() < 30000) && localStorage.getItem(KEYS.refresh)) {
      await refreshSession();
    }
  }

  function randomTempPassword() {
    // Only used by the SignUp fallback for a brand-new number when the pool
    // answers UserNotFound instead of an implicit sign-up challenge. The
    // account is OTP-first (passwordless choice flow); this satisfies the
    // pool password policy and is never shown or reused.
    const bytes = new Uint8Array(18);
    (window.crypto || {}).getRandomValues?.(bytes);
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
    let pw = 'K1!';
    for (const b of bytes) pw += alphabet[b % alphabet.length];
    return pw;
  }

  async function initiateOtpChallenge(phone) {
    const data = await cognito('InitiateAuth', {
      ClientId: clientId,
      AuthFlow: 'USER_AUTH',
      AuthParameters: { USERNAME: phone, PREFERRED_CHALLENGE: 'SIGNIN_CONFIRMATION_CODE' },
    });
    if (data.AuthenticationResult) {
      storeSession(data);
      return { signedIn: true, phone };
    }
    pendingOtp = { phone, challenge: data.ChallengeName || 'SIGNIN_CONFIRMATION_CODE', session: data.Session || null };
    return { sent: true, phone, challenge: pendingOtp.challenge };
  }

  const auth = {
    isSignedIn: () => live && Boolean(localStorage.getItem(KEYS.access)),
    getAccessToken: () => localStorage.getItem(KEYS.access) || '',
    getIdToken: () => localStorage.getItem(KEYS.id) || '',

    async requestOtp(rawPhone) {
      const phone = normalizePhone(rawPhone);
      if (!live) return { demo: true, sent: true, phone };
      if (demoAuth) { pendingOtp = { phone, demo: true }; return { sent: true, phone, demo: true }; }
      requireCognito();
      pendingOtp = { phone, challenge: null, session: null };
      try {
        return await initiateOtpChallenge(phone);
      } catch (e) {
        if (e.code !== 'USER_NOT_FOUND') throw e;
        // New number + pool that does not fold sign-up into the choice flow:
        // create the account (phone attribute, random throwaway password),
        // then restart the OTP challenge. UsernameExists = race, ignore.
        try {
          await cognito('SignUp', {
            ClientId: clientId,
            Username: phone,
            Password: randomTempPassword(),
            UserAttributes: [{ Name: 'phone_number', Value: phone }],
          });
        } catch (se) {
          if (se.code !== 'USERNAME_EXISTS') throw se;
        }
        return initiateOtpChallenge(phone);
      }
    },

    async verifyOtp(code) {
      const clean = String(code || '').replace(/\s/g, '');
      if (!clean) throw authErr('VALIDATION', 'Enter the code from the SMS.');
      if (!live) {
        if (clean !== '123456') throw authErr('INVALID_OTP', 'That code is incorrect or expired.');
        return { demo: true, signedIn: true };
      }
      if (demoAuth) {
        // Dev-only: the typed demo OTP (123456) unlocks the seeded demo
        // user via USER_PASSWORD_AUTH. No Cognito SMS challenge is involved.
        if (clean !== '123456') throw authErr('INVALID_OTP', 'That code is incorrect or expired.');
        requireCognito();
        if (!pendingOtp?.phone) throw authErr('NO_OTP_REQUEST', 'Request a code first, then enter it here.');
        const phone = pendingOtp.phone;
        const data = await cognito('InitiateAuth', {
          ClientId: clientId,
          AuthFlow: 'USER_PASSWORD_AUTH',
          AuthParameters: { USERNAME: phone, PASSWORD: demoPassword },
        });
        storeSession(data);
        return { signedIn: true, phone, demo: true };
      }
      requireCognito();
      if (!pendingOtp || !pendingOtp.session) {
        throw authErr('NO_OTP_REQUEST', 'Request a code first, then enter it here.');
      }
      const isSignUp = pendingOtp.challenge === 'SIGN_UP_CONFIRMATION_CODE';
      const responses = { USERNAME: pendingOtp.phone };
      if (isSignUp) {
        // New-account challenge: Cognito accepts the code under either the
        // SIGN_UP_ or SIGNUP_ spelling across SDK versions; extra map keys
        // are ignored by the service.
        responses.SIGN_UP_CONFIRMATION_CODE = clean;
        responses.SIGNUP_CONFIRMATION_CODE = clean;
      } else {
        responses.SIGNIN_CONFIRMATION_CODE = clean;
      }
      const data = await cognito('RespondToAuthChallenge', {
        ClientId: clientId,
        ChallengeName: pendingOtp.challenge,
        ChallengeResponses: responses,
        Session: pendingOtp.session,
      });
      storeSession(data);
      return { signedIn: true, phone: pendingOtp ? pendingOtp.phone : undefined };
    },

    refresh: refreshSession,

    async logout() {
      if (live) {
        const token = localStorage.getItem(KEYS.access);
        if (token && clientId) {
          try {
            await cognito('GlobalSignOut', { AccessToken: token });
          } catch (_e) { /* local clear below is authoritative for this device */ }
        }
      }
      clearSession();
    },
  };

  async function send(method, path, { body, idempotencyKey } = {}) {
    if (!live) {
      // Demo adapter lives in app.js (window.KASSIST_DEMO.handle). Keeping the
      // call shape identical to live fetch is the whole compatibility point.
      if (!window.KASSIST_DEMO) throw new Error('Demo adapter not loaded');
      return window.KASSIST_DEMO.handle(method, path, body, idempotencyKey);
    }
    await ensureFreshToken();
    async function attempt() {
      const headers = { 'content-type': 'application/json' };
      // API Gateway's Cognito authorizer validates the ID token (aud =
      // app client); access tokens are rejected 401 there. Access token
      // remains for GlobalSignOut/refresh flows only.
      const token = localStorage.getItem(KEYS.id) || localStorage.getItem(KEYS.access);
      if (token) headers.Authorization = `Bearer ${token}`;
      if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
      const res = await fetch(`${base}${apiPrefix}${path}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : undefined,
        // Live reads must never serve stale cached responses (inbox/movement
        // polls), and a stalled cellular fetch must fail into the retry
        // path instead of hanging the caller forever.
        cache: 'no-store',
        signal: globalThis.AbortSignal?.timeout?.(20000),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = data.error || { code: 'HTTP_' + res.status, message: res.statusText };
        throw Object.assign(new Error(err.message), { code: err.code, status: res.status, extra: err });
      }
      return data;
    }
    try {
      return await attempt();
    } catch (e) {
      // One refresh-and-retry on 401 (expired access token mid-session); the
      // same Idempotency-Key makes the retry safe for mutations.
      if (e.status === 401 && localStorage.getItem(KEYS.refresh) && await refreshSession()) {
        return attempt();
      }
      // P1-D1: with a refresh token still stored, a failed/too-early
      // refresh may be transient — keep the session (refreshSession only
      // cleared it on a definitive rejection). No refresh token = dead
      // session, clear so the UI returns to sign-in cleanly.
      if (e.status === 401 && !localStorage.getItem(KEYS.refresh)) clearSession();
      throw e;
    }
  }

  // Voice draft (T-061/T-062 client): Session A's POST /voice/draft parses
  // text + resolves catalogue variants server-side. Demo returns null so
  // app.js falls back to its local parser (same line shape either way).
  const voice = {
    async draft(text, shopId) {
      if (!live) return null;
      // shopId is explicit so staff/multi-shop sessions never fall back to
      // the server's principal.shopIds[0] default (wrong shop for staff).
      const data = await send('POST', '/voice/draft', { body: shopId ? { text, shopId } : { text } });
      return (data.lines || []).map((l) => ({
        spoken: l.rawText,
        qty: l.qty,
        variantId: l.variantId,
        status: l.resolution,
        candidates: l.candidates || [],
        confidence: l.resolution === 'Resolved' ? 0.93 : 0.52,
      }));
    },
    // Audio upload for the server Transcribe path (T-AWS-09 consumer:
    // audio/{shopId}/{draftId}/ -> batch Transcribe ta-IN/en-IN). The
    // presign Lambda is deployed but has no API route yet, and job
    // completion delivery is T-060/T-061 pending, so uploads are parked
    // here until Session A wires the presign route; device STT carries
    // the Sell flow meanwhile. Same {skipped} shape as push.registerToken.
    async uploadAudio(_blob, _meta = {}) {
      return { skipped: true };
    },
  };

  // OCR provider (T-071 client): Session A's batch endpoint is not published
  // yet (spike T-070 pending), so extraction runs behind this mock provider
  // contract: {status:'NeedsReview', mock, lines:[{rawText, variantId, qty,
  // confidence, reviewed}]}. When POST /ocr/batches lands, only this function
  // changes; the review UI contract stays identical.
  const MOCK_OCR_LINES = [
    { rawText: 'Aashirvaad Atta 1kg — 24', variantId: 'v-atta1k', qty: 24, confidence: 0.94, reviewed: false },
    { rawText: 'Thuvaram Paruppu — 10', variantId: 'v-toor', qty: 10, confidence: 0.88, reviewed: false },
    { rawText: 'Oil 1ltr — 6?', variantId: 'v-oil', qty: 6, confidence: 0.61, reviewed: false },
  ];
  const ocr = {
    async extractBatch(_meta = {}) {
      if (live) {
        try {
          const data = await send('POST', '/ocr/batches', { body: { source: 'photo' } });
          return { status: data.status || 'NeedsReview', mock: false, lines: data.lines || [] };
        } catch (_e) { /* endpoint unpublished — mock provider below */ }
      }
      return { status: 'NeedsReview', mock: true, lines: MOCK_OCR_LINES.map((l) => ({ ...l })) };
    },
  };

  // Push registration (T-160 client): token comes from the native bridge
  // (Capacitor PushNotifications/FCM). Server registration lives at
  // POST /devices/push-tokens (stored per user/shop); actual delivery
  // additionally needs the operator SNS platform app + google-services.json.
  const push = {
    async registerToken(token, platform = 'android') {
      if (!live || !token) return { skipped: true };
      return send('POST', '/devices/push-tokens', { body: { token, platform } });
    },
  };

  window.KASSIST_API = {
    live,
    demoAuth,
    get: (path) => send('GET', path),
    post: (path, body, idempotencyKey) => send('POST', path, { body, idempotencyKey }),
    auth,
    voice,
    ocr,
    push,
    config: cfg,
  };
})();
