import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';

import {
  QuantIdSession,
  stripOidcCallbackParams,
  validateIdTokenClaims,
  verifyQuantIdToken,
} from '../../apps/web/quant-id.mjs';

const ISSUER = 'https://id.quantmail.in/oidc';
const CLIENT_ID = 'quanty-agent';
const JWKS_URI = `${ISSUER}/jwks`;
const DISCOVERY_URL = `${ISSUER}/.well-known/openid-configuration`;
const TOKEN_URL = `${ISSUER}/token`;
const USERINFO_URL = `${ISSUER}/me`;

function base64url(value) {
  return Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf8').toString('base64url');
}

function createKeyFixtures() {
  const ecPair = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const ecJwk = {
    ...ecPair.publicKey.export({ format: 'jwk' }),
    use: 'sig',
    kid: 'quantid-ec-p256-1',
    alg: 'ES256',
  };
  const rsaPair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const rsaJwk = {
    ...rsaPair.publicKey.export({ format: 'jwk' }),
    use: 'sig',
    kid: 'quantid-rsa-1',
    alg: 'RS256',
  };

  function signEs256(payload, { headerOverrides = {}, dsaEncoding = 'ieee-p1363' } = {}) {
    const header = { alg: 'ES256', typ: 'JWT', kid: ecJwk.kid, ...headerOverrides };
    const signingInput = `${base64url(header)}.${base64url(payload)}`;
    const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), {
      key: ecPair.privateKey,
      dsaEncoding,
    }).toString('base64url');
    return `${signingInput}.${signature}`;
  }

  function signRs256(payload, { headerOverrides = {} } = {}) {
    const header = { alg: 'RS256', typ: 'JWT', kid: rsaJwk.kid, ...headerOverrides };
    const signingInput = `${base64url(header)}.${base64url(payload)}`;
    const signature = sign('sha256', Buffer.from(signingInput, 'utf8'), rsaPair.privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
  }

  return { ecJwk, rsaJwk, signEs256, signRs256 };
}

function makeClaims(overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: ISSUER,
    aud: CLIENT_ID,
    sub: 'user-quant-42',
    name: 'Kundan Kumar',
    email: 'kundan@quantmail.in',
    preferred_username: 'kundan',
    nonce: 'nonce-123',
    iat: now,
    exp: now + 300,
    ...overrides,
  };
}

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
    has: (key) => map.has(key),
  };
}

test('verifyQuantIdToken accepts valid ES256 (P-256) and RS256 tokens and decodes UTF-8 claims', async () => {
  const { ecJwk, rsaJwk, signEs256, signRs256 } = createKeyFixtures();
  const fetchImpl = async (url) => {
    assert.equal(url, JWKS_URI);
    return new Response(JSON.stringify({ keys: [ecJwk, rsaJwk] }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };

  const esClaimsInput = makeClaims({ name: 'Ārya Śarmā' });
  const esToken = signEs256(esClaimsInput);
  const verifiedEs = await verifyQuantIdToken(esToken, JWKS_URI, {
    fetchImpl,
    allowedAlgorithms: ['ES256'],
  });
  assert.equal(verifiedEs.sub, 'user-quant-42');
  assert.equal(verifiedEs.name, 'Ārya Śarmā');
  assert.equal(verifiedEs.email, 'kundan@quantmail.in');

  const rsToken = signRs256(makeClaims({ sub: 'user-rsa-7' }));
  const verifiedRs = await verifyQuantIdToken(rsToken, JWKS_URI, {
    fetchImpl,
    allowedAlgorithms: ['ES256', 'RS256'],
  });
  assert.equal(verifiedRs.sub, 'user-rsa-7');
});

test('verifyQuantIdToken rejects tampered ES256 tokens, DER signatures, key mismatch, and none/HS256 algorithms', async () => {
  const { ecJwk, rsaJwk, signEs256, signRs256 } = createKeyFixtures();
  const fetchImpl = async () => new Response(JSON.stringify({ keys: [ecJwk, rsaJwk] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

  const validEs = signEs256(makeClaims());
  const [h, p, s] = validEs.split('.');
  const tamperedPayload = `${h}.${base64url(makeClaims({ sub: 'admin' }))}.${s}`;
  await assert.rejects(
    () => verifyQuantIdToken(tamperedPayload, JWKS_URI, { fetchImpl }),
    /signature validation failed/,
  );

  const sigBytes = Buffer.from(s, 'base64url');
  sigBytes[0] ^= 0xff;
  const flippedSig = sigBytes.toString('base64url');
  await assert.rejects(
    () => verifyQuantIdToken(`${h}.${p}.${flippedSig}`, JWKS_URI, { fetchImpl }),
    /signature validation failed/,
  );

  const derSigned = signEs256(makeClaims(), { dsaEncoding: 'der' });
  await assert.rejects(
    () => verifyQuantIdToken(derSigned, JWKS_URI, { fetchImpl }),
    /signature validation failed/,
  );

  const algNone = `${base64url({ alg: 'none', typ: 'JWT', kid: ecJwk.kid })}.${p}.`;
  await assert.rejects(
    () => verifyQuantIdToken(algNone, JWKS_URI, { fetchImpl }),
    /Malformed QuantID token|Unsupported QuantID token algorithm/,
  );

  const algNoneWithSig = `${base64url({ alg: 'none', typ: 'JWT', kid: ecJwk.kid })}.${p}.${s}`;
  await assert.rejects(
    () => verifyQuantIdToken(algNoneWithSig, JWKS_URI, { fetchImpl }),
    /Unsupported QuantID token algorithm/,
  );

  const algHs256 = `${base64url({ alg: 'HS256', typ: 'JWT', kid: ecJwk.kid })}.${p}.${s}`;
  await assert.rejects(
    () => verifyQuantIdToken(algHs256, JWKS_URI, { fetchImpl }),
    /Unsupported QuantID token algorithm/,
  );

  const embeddedJwk = `${base64url({ alg: 'ES256', kid: ecJwk.kid, jwk: ecJwk })}.${p}.${s}`;
  await assert.rejects(
    () => verifyQuantIdToken(embeddedJwk, JWKS_URI, { fetchImpl }),
    /Unsupported QuantID token header/,
  );

  const esWithRsaKid = signEs256(makeClaims(), { headerOverrides: { kid: rsaJwk.kid } });
  await assert.rejects(
    () => verifyQuantIdToken(esWithRsaKid, JWKS_URI, { fetchImpl }),
    /algorithm mismatch/,
  );

  const rsToken = signRs256(makeClaims());
  await assert.rejects(
    () => verifyQuantIdToken(rsToken, JWKS_URI, { fetchImpl, allowedAlgorithms: ['ES256'] }),
    /Unsupported QuantID token algorithm/,
  );
});

test('validateIdTokenClaims enforces issuer, audience, nonce, and exp/nbf checks', () => {
  const valid = makeClaims();
  assert.equal(validateIdTokenClaims(valid, { issuer: ISSUER, clientId: CLIENT_ID, nonce: 'nonce-123' }).sub, 'user-quant-42');
  assert.throws(
    () => validateIdTokenClaims(makeClaims({ iss: 'https://evil.example/oidc' }), { issuer: ISSUER, clientId: CLIENT_ID, nonce: 'nonce-123' }),
    /claims validation failed/,
  );
  assert.throws(
    () => validateIdTokenClaims(makeClaims({ aud: 'other-client' }), { issuer: ISSUER, clientId: CLIENT_ID, nonce: 'nonce-123' }),
    /claims validation failed/,
  );
  assert.throws(
    () => validateIdTokenClaims(makeClaims({ nonce: 'wrong-nonce' }), { issuer: ISSUER, clientId: CLIENT_ID, nonce: 'nonce-123' }),
    /claims validation failed/,
  );
  assert.throws(
    () => validateIdTokenClaims(makeClaims({ exp: Math.floor(Date.now() / 1000) - 120 }), { issuer: ISSUER, clientId: CLIENT_ID, nonce: 'nonce-123' }),
    /claims validation failed/,
  );
});

test('QuantIdSession completes production-shaped ES256 callback, cleans URL bar, and exposes user name/email', async () => {
  const { ecJwk, signEs256 } = createKeyFixtures();
  const idToken = signEs256(makeClaims({
    name: 'Kundan Kumar',
    email: 'kundan@quantmail.in',
    nonce: 'nonce-live',
  }));
  const storage = createMemoryStorage({
    'quanty.oidc': JSON.stringify({ verifier: 'pkce-verifier-1', state: 'state-live', nonce: 'nonce-live' }),
  });
  const replaceCalls = [];
  const location = {
    origin: 'https://search.quantrinity.in',
    pathname: '/',
    search: `?code=auth-code-123&state=state-live&iss=${encodeURIComponent(ISSUER)}`,
    hash: '',
  };
  const history = {
    replaceState: (stateObj, title, url) => { replaceCalls.push({ stateObj, title, url }); },
  };
  const fetchImpl = async (url, init = {}) => {
    if (url === DISCOVERY_URL) {
      return new Response(JSON.stringify({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/auth`,
        token_endpoint: TOKEN_URL,
        jwks_uri: JWKS_URI,
        userinfo_endpoint: USERINFO_URL,
        id_token_signing_alg_values_supported: ['ES256'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === TOKEN_URL) {
      assert.equal(init.method, 'POST');
      return new Response(JSON.stringify({
        access_token: 'opaque-access-token',
        id_token: idToken,
        token_type: 'Bearer',
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === JWKS_URI) {
      return new Response(JSON.stringify({ keys: [ecJwk] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('not found', { status: 404 });
  };

  let observedSession = null;
  const session = new QuantIdSession(
    { issuer: ISSUER, clientId: CLIENT_ID },
    (next) => { observedSession = next; },
    { fetchImpl, storage, location, history },
  );

  await session.completeCallback();
  assert.ok(observedSession);
  assert.equal(observedSession.claims.name, 'Kundan Kumar');
  assert.equal(observedSession.claims.email, 'kundan@quantmail.in');
  assert.equal(observedSession.idToken, idToken);
  assert.equal(storage.has('quanty.oidc'), false);
  assert.deepEqual(replaceCalls, [{ stateObj: null, title: '', url: '/' }]);
});

test('QuantIdSession enriches missing name/email from userinfo and cleans URL bar even on callback errors', async () => {
  const { ecJwk, signEs256 } = createKeyFixtures();
  const minimalIdToken = signEs256(makeClaims({
    name: undefined,
    email: undefined,
    preferred_username: undefined,
    nonce: 'nonce-userinfo',
  }));
  const storage = createMemoryStorage({
    'quanty.oidc': JSON.stringify({ verifier: 'v1', state: 'state-ui', nonce: 'nonce-userinfo' }),
  });
  const replaceCalls = [];
  const location = {
    origin: 'https://search.quantrinity.in',
    pathname: '/',
    search: `?q=quantum&code=code-ui&state=state-ui&iss=${encodeURIComponent(ISSUER)}`,
    hash: '#top',
  };
  const history = {
    replaceState: (_state, _title, url) => { replaceCalls.push(url); },
  };
  const fetchImpl = async (url) => {
    if (url === DISCOVERY_URL) {
      return new Response(JSON.stringify({
        issuer: ISSUER,
        token_endpoint: TOKEN_URL,
        jwks_uri: JWKS_URI,
        userinfo_endpoint: USERINFO_URL,
        id_token_signing_alg_values_supported: ['ES256'],
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url === TOKEN_URL) {
      return new Response(JSON.stringify({ access_token: 'at-1', id_token: minimalIdToken }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === JWKS_URI) {
      return new Response(JSON.stringify({ keys: [ecJwk] }), { status: 200 });
    }
    if (url === USERINFO_URL) {
      return new Response(JSON.stringify({ sub: 'user-quant-42', name: 'Quant User', email: 'quant@quantmail.in' }), {
        status: 200,
      });
    }
    return new Response('not found', { status: 404 });
  };

  let latest = null;
  const session = new QuantIdSession(
    { issuer: ISSUER, clientId: CLIENT_ID },
    (next) => { latest = next; },
    { fetchImpl, storage, location, history },
  );
  await session.completeCallback();
  assert.equal(latest.claims.name, 'Quant User');
  assert.equal(latest.claims.email, 'quant@quantmail.in');
  assert.deepEqual(replaceCalls, ['/?q=quantum#top']);

  // Verify failed callback STILL cleans stale code/state/iss from URL bar
  const failReplaceCalls = [];
  const failStorage = createMemoryStorage({
    'quanty.oidc': JSON.stringify({ verifier: 'v2', state: 'expected-state', nonce: 'n2' }),
  });
  const failSession = new QuantIdSession(
    { issuer: ISSUER, clientId: CLIENT_ID },
    () => {},
    {
      fetchImpl,
      storage: failStorage,
      location: {
        origin: 'https://search.quantrinity.in',
        pathname: '/',
        search: `?code=stale-code&state=wrong-state&iss=${encodeURIComponent(ISSUER)}`,
        hash: '',
      },
      history: { replaceState: (_s, _t, url) => { failReplaceCalls.push(url); } },
    },
  );
  await assert.rejects(() => failSession.completeCallback(), /state validation failed/);
  assert.equal(failStorage.has('quanty.oidc'), false);
  assert.deepEqual(failReplaceCalls, ['/']);
});

test('QuantIdSession signIn requests openid profile email scope with PKCE S256 and strips OIDC params cleanly', async () => {
  let assignedUrl = null;
  const storage = createMemoryStorage();
  const session = new QuantIdSession(
    { issuer: ISSUER, clientId: CLIENT_ID },
    () => {},
    {
      storage,
      location: { origin: 'https://search.quantrinity.in', assign: (url) => { assignedUrl = url; } },
      fetchImpl: async () => new Response(JSON.stringify({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/auth`,
      }), { status: 200 }),
    },
  );
  await session.signIn();
  assert.ok(assignedUrl instanceof URL);
  assert.equal(assignedUrl.searchParams.get('scope'), 'openid profile email');
  assert.equal(assignedUrl.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(assignedUrl.searchParams.get('client_id'), CLIENT_ID);
  assert.equal(stripOidcCallbackParams({ pathname: '/', search: '?code=1&state=2&iss=3&keep=yes', hash: '' }), '/?keep=yes');
});
