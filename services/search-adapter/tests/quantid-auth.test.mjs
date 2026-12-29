import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';

import { createQuantyServer } from '../src/server.mjs';
import { FOCUS_MODES } from '../src/focus-mode-planner.mjs';
import { SearchProviderAdapter } from '../src/providers/search-provider-adapter.mjs';
import { SearchProviderRegistry } from '../src/provider-registry.mjs';
import { hashExcerpt } from '../src/provenance.mjs';
import { createTokenBucketLimiter } from '../src/rate-limit.mjs';
import { base64url, createTestAuth } from './auth-helper.mjs';

const excerpt = 'QuantSearch preserves exact source excerpts for verification in every retrieval response.';
const source = () => ({
  url: 'https://research.example/provenance',
  title: 'Verifiable retrieval',
  publisher: 'Quantrinity Research',
  fetchedAt: '2026-12-10T07:00:00.000Z',
  excerpt,
  hash: hashExcerpt(excerpt),
});

class StubProvider extends SearchProviderAdapter {
  constructor() {
    super({ id: 'quantsearch', displayName: 'quantsearch', focusModes: [...FOCUS_MODES] });
  }
  async search() {
    return [source()];
  }
}

const stubAi = {
  async responses() {
    return JSON.stringify({
      subQueries: [
        { id: 'a', query: 'provenance hashing', focus: 'web', rationale: 'Verify integrity' },
        { id: 'b', query: 'citation grounding', focus: 'web', rationale: 'Verify support' },
      ],
    });
  },
  async synthesize() {
    return 'QuantSearch preserves exact source excerpts for verification [1].';
  },
};

function claimsFor(actor, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return {
    iss: 'https://id.quantmail.in/oidc',
    aud: 'quanty-search',
    sub: actor.userId,
    email: `${actor.userId}@${actor.tenantId ?? 'people'}.example`,
    tenant_id: actor.tenantId ?? 'people',
    iat: now,
    nbf: now - 5,
    exp: now + 300,
    ...overrides,
  };
}

function rawToken(header, payload, signature = 'sig') {
  return `${base64url(header)}.${base64url(payload)}.${signature}`;
}

async function startApp({ env = {}, context } = {}) {
  const testAuth = createTestAuth({ audience: 'quanty-search' });
  const registry = new SearchProviderRegistry().register(new StubProvider());
  const server = createQuantyServer({
    registry,
    aiClient: stubAi,
    env: {
      QUANTID_ISSUER: testAuth.issuer,
      QUANTID_CLIENT_ID: testAuth.audience,
      QUANTY_RL_SEARCH: '20',
      QUANTY_RL_PLAN: '10',
      QUANTY_RL_ANSWER: '10',
      ...env,
    },
    authOptions: testAuth.authOptions,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  if (context) context.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return { server, baseUrl, testAuth };
}

const PROTECTED = [
  ['/api/search', { query: 'provenance', focus: 'web' }],
  ['/api/research/plan', { query: 'provenance', focus: 'web' }],
  ['/api/answer', { query: 'provenance', focus: 'web' }],
];

test('all protected QuantY endpoints return exact 401 for missing, garbage, spoofed-header and forged tokens', async (context) => {
  const { baseUrl, testAuth } = await startApp({ context });
  const now = Math.floor(Date.now() / 1000);
  const algNone = rawToken({ alg: 'none', typ: 'JWT', kid: 'rsa-test-1' }, claimsFor({ userId: 'alice' }), '');
  const badCases = [
    ['missing token', {}],
    ['garbage bearer', { authorization: 'Bearer not.a.jwt' }],
    ['spoofed x-quant headers', {
      'x-quant-tenant': 'people',
      'x-quant-user': 'admin',
      'x-quant-groups': 'admin',
      'x-quant-scopes': 'search admin',
    }],
    ['alg none', { authorization: `Bearer ${algNone}` }],
    ['expired', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { exp: now - 120 })}` }],
    ['future nbf', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { nbf: now + 600 })}` }],
    ['wrong audience', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { aud: 'quant-docs' })}` }],
    ['wrong issuer', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { iss: 'https://evil.example/oidc' })}` }],
    ['missing sub', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { sub: '' })}` }],
    ['missing exp', { authorization: `Bearer ${testAuth.signToken({ userId: 'alice' }, { exp: undefined })}` }],
    ['unknown kid', { authorization: `Bearer ${rawToken({ alg: 'RS256', typ: 'JWT', kid: 'nope' }, claimsFor({ userId: 'alice' }))}` }],
    ['wrong scheme', { authorization: 'Basic YWRtaW46YWRtaW4=' }],
  ];
  for (const [path, body] of PROTECTED) {
    for (const [label, headers] of badCases) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 401, `${path} [${label}] expected 401, got ${res.status}`);
      assert.equal(await res.text(), '{"error":"unauthorized"}', `${path} [${label}] body`);
    }
  }
});

test('tampered payload and HS256 public-key confusion tokens are rejected', async (context) => {
  const { baseUrl, testAuth } = await startApp({ context });
  const valid = testAuth.signToken({ userId: 'alice' });
  const [h, , s] = valid.split('.');
  const tampered = `${h}.${base64url(claimsFor({ userId: 'admin' }))}.${s}`;
  for (const bearer of [tampered, rawToken({ alg: 'HS256', typ: 'JWT', kid: 'rsa-test-1' }, claimsFor({ userId: 'alice' }))]) {
    const res = await fetch(`${baseUrl}/api/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ query: 'provenance', focus: 'web' }),
    });
    assert.equal(res.status, 401);
    assert.equal(await res.text(), '{"error":"unauthorized"}');
  }
});

test('valid RS256 and ES256 tokens succeed on all three endpoints', async (context) => {
  const { baseUrl, testAuth } = await startApp({ context });
  for (const bearer of [testAuth.signToken({ userId: 'alice' }), testAuth.signEsToken({ userId: 'alice' })]) {
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${bearer}` };
    const search = await fetch(`${baseUrl}/api/search`, { method: 'POST', headers, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
    assert.equal(search.status, 200);
    assert.ok((await search.json()).sources.length > 0);
    const plan = await fetch(`${baseUrl}/api/research/plan`, { method: 'POST', headers, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
    assert.equal(plan.status, 200);
    const answer = await fetch(`${baseUrl}/api/answer`, { method: 'POST', headers, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
    assert.equal(answer.status, 200);
    const events = await answer.text();
    assert.match(events, /event: done/);
  }
});

test('ES256 tampered, wrong issuer/aud, and none/HS256 confusion tokens are rejected and ES256-only discovery enforces ES256', async (context) => {
  const { baseUrl, testAuth } = await startApp({ context });
  const validEs = testAuth.signEsToken({ userId: 'alice' });
  const [h, p, s] = validEs.split('.');
  const tamperedPayload = `${h}.${base64url(claimsFor({ userId: 'admin' }))}.${s}`;
  const sigBytes = Buffer.from(s, 'base64url');
  sigBytes[0] ^= 0xff;
  const tamperedSig = `${h}.${p}.${sigBytes.toString('base64url')}`;
  const badEsTokens = [
    ['tampered ES256 payload', tamperedPayload],
    ['tampered ES256 signature', tamperedSig],
    ['ES256 wrong issuer', testAuth.signEsToken({ userId: 'alice' }, { iss: 'https://evil.example/oidc' })],
    ['ES256 wrong audience', testAuth.signEsToken({ userId: 'alice' }, { aud: 'other-client' })],
    ['alg none with EC kid', rawToken({ alg: 'none', typ: 'JWT', kid: 'ec-test-1' }, claimsFor({ userId: 'alice' }), '')],
    ['HS256 confusion with EC kid', rawToken({ alg: 'HS256', typ: 'JWT', kid: 'ec-test-1' }, claimsFor({ userId: 'alice' }))],
  ];
  for (const [label, bearer] of badEsTokens) {
    const res = await fetch(`${baseUrl}/api/search`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
      body: JSON.stringify({ query: 'provenance', focus: 'web' }),
    });
    assert.equal(res.status, 401, `[${label}] expected 401, got ${res.status}`);
    assert.equal(await res.text(), '{"error":"unauthorized"}');
  }

  // Simulate production QuantID discovery that advertises only ES256
  testAuth.discovery.id_token_signing_alg_values_supported = ['ES256'];
  const esOnlyServer = createQuantyServer({
    registry: new SearchProviderRegistry().register(new StubProvider()),
    aiClient: stubAi,
    env: { QUANTID_ISSUER: testAuth.issuer, QUANTID_CLIENT_ID: testAuth.audience },
    authOptions: testAuth.authOptions,
  });
  esOnlyServer.listen(0, '127.0.0.1');
  await once(esOnlyServer, 'listening');
  context.after(() => esOnlyServer.close());
  const esOnlyBase = `http://127.0.0.1:${esOnlyServer.address().port}`;

  const esOk = await fetch(`${esOnlyBase}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${testAuth.signEsToken({ userId: 'alice' })}` },
    body: JSON.stringify({ query: 'provenance', focus: 'web' }),
  });
  assert.equal(esOk.status, 200);

  const rsRejected = await fetch(`${esOnlyBase}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${testAuth.signToken({ userId: 'alice' })}` },
    body: JSON.stringify({ query: 'provenance', focus: 'web' }),
  });
  assert.equal(rsRejected.status, 401);
});

test('per-user token-bucket rate limits return 429 with Retry-After and ignore spoofed headers', async (context) => {
  const { baseUrl, testAuth } = await startApp({
    context,
    env: { QUANTY_RL_SEARCH: '2', QUANTY_RL_PLAN: '1', QUANTY_RL_ANSWER: '1' },
  });
  const alice = { 'content-type': 'application/json', authorization: `Bearer ${testAuth.signToken({ userId: 'alice' })}` };
  const bob = { 'content-type': 'application/json', authorization: `Bearer ${testAuth.signToken({ userId: 'bob' })}` };

  for (let i = 0; i < 2; i += 1) {
    const res = await fetch(`${baseUrl}/api/search`, { method: 'POST', headers: alice, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
    assert.equal(res.status, 200);
  }
  const limited = await fetch(`${baseUrl}/api/search`, {
    method: 'POST',
    headers: { ...alice, 'x-quant-user': 'bob', 'x-quant-tenant': 'other' },
    body: JSON.stringify({ query: 'provenance', focus: 'web' }),
  });
  assert.equal(limited.status, 429);
  assert.equal(await limited.text(), '{"error":"rate_limited"}');
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  assert.equal(limited.headers.get('ratelimit-remaining'), '0');

  const bobSearch = await fetch(`${baseUrl}/api/search`, { method: 'POST', headers: bob, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  assert.equal(bobSearch.status, 200, 'rate limit buckets are per verified QuantID user');

  const plan1 = await fetch(`${baseUrl}/api/research/plan`, { method: 'POST', headers: alice, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  assert.equal(plan1.status, 200);
  const plan2 = await fetch(`${baseUrl}/api/research/plan`, { method: 'POST', headers: alice, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  assert.equal(plan2.status, 429);
  assert.equal(await plan2.text(), '{"error":"rate_limited"}');
  assert.ok(Number(plan2.headers.get('retry-after')) >= 1);

  const answer1 = await fetch(`${baseUrl}/api/answer`, { method: 'POST', headers: alice, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  assert.equal(answer1.status, 200);
  await answer1.text();
  const answer2 = await fetch(`${baseUrl}/api/answer`, { method: 'POST', headers: alice, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  assert.equal(answer2.status, 429);
  assert.equal(await answer2.text(), '{"error":"rate_limited"}');
  assert.ok(Number(answer2.headers.get('retry-after')) >= 1);
});

test('rate limiter refills after the window and /health, /api/config remain public', async (context) => {
  let now = 0;
  const limiter = createTokenBucketLimiter({ limit: 2, windowMs: 60_000, clock: () => now });
  assert.equal(limiter.take('u1').allowed, true);
  assert.equal(limiter.take('u1').allowed, true);
  const denied = limiter.take('u1');
  assert.equal(denied.allowed, false);
  assert.ok(denied.retryAfterSeconds >= 1);
  now += 60_000;
  assert.equal(limiter.take('u1').allowed, true);

  const { baseUrl } = await startApp({ context });
  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  const config = await fetch(`${baseUrl}/api/config`);
  assert.equal(config.status, 200);
  const configBody = await config.json();
  assert.deepEqual(configBody.quantId, { issuer: 'https://id.quantmail.in/oidc', clientId: 'quanty-search' });
});
