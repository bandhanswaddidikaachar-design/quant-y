import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { QuantiAiClient } from '../src/ai-client.mjs';
import { AntiHallucinationCitationValidator, parseInlineCitations, UngroundedCitationError } from '../src/citation-guard.mjs';
import { DeepResearchPlanner } from '../src/deep-research.mjs';
import { FOCUS_MODES, planFocusQuery } from '../src/focus-mode-planner.mjs';
import { SearchProviderAdapter } from '../src/providers/search-provider-adapter.mjs';
import { QuantSearchProvider } from '../src/providers/http-providers.mjs';
import { SearchProviderRegistry } from '../src/provider-registry.mjs';
import { hashExcerpt, normalizeProvenance, normalizeProvenanceList } from '../src/provenance.mjs';
import { createQuantyServer } from '../src/server.mjs';
import { createTestAuth } from './auth-helper.mjs';

const excerpt = 'QuantSearch preserves exact source excerpts for verification in every retrieval response.';
const source = (overrides = {}) => ({
  url: 'https://research.example/provenance',
  title: 'Verifiable retrieval',
  publisher: 'Quantrinity Research',
  fetchedAt: '2026-12-10T07:00:00.000Z',
  excerpt,
  hash: hashExcerpt(excerpt),
  ...overrides,
});

class StubProvider extends SearchProviderAdapter {
  constructor(id, results, error = null) {
    super({ id, displayName: id, focusModes: [...FOCUS_MODES] });
    this.results = results;
    this.error = error;
    this.calls = 0;
  }
  async search() {
    this.calls += 1;
    if (this.error) throw this.error;
    return this.results;
  }
}

test('SearchProviderAdapter enforces its interface', async () => {
  assert.throws(() => new SearchProviderAdapter({ id: 'bad', displayName: 'Bad' }), /interface/);
  class EmptyProvider extends SearchProviderAdapter {
    constructor() { super({ id: 'empty', displayName: 'Empty', focusModes: ['academic'] }); }
  }
  const provider = new EmptyProvider();
  assert.equal(provider.supports('academic'), true);
  await assert.rejects(() => provider.search(), /not implemented/);
});

test('provider registry routes to the planned primary backend', async () => {
  const primary = new StubProvider('quantsearch', [source()]);
  const fallback = new StubProvider('licensed-web', [source({ url: 'https://fallback.example' })]);
  const registry = new SearchProviderRegistry().register(primary).register(fallback);
  const result = await registry.search(planFocusQuery({ query: 'citation provenance' }));
  assert.equal(result.provider, 'quantsearch');
  assert.equal(primary.calls, 1);
  assert.equal(fallback.calls, 0);
  assert.equal(result.sources[0].id, 1);
  assert.equal(result.sources[0].hash, hashExcerpt(excerpt));
});

test('provider registry fails over only to a configured planned backend', async () => {
  const primary = new StubProvider('quantsearch', [], new Error('unavailable'));
  const fallback = new StubProvider('licensed-web', [source()]);
  const registry = new SearchProviderRegistry().register(primary).register(fallback);
  const result = await registry.search(planFocusQuery({ query: 'latest research', focus: 'news' }));
  assert.equal(result.provider, 'licensed-web');
  assert.deepEqual(result.attempts.map((attempt) => attempt.status), ['error', 'ok']);
});

test('provider registry returns no sources rather than fabricating a result', async () => {
  const registry = new SearchProviderRegistry().register(new StubProvider('quantsearch', []));
  const result = await registry.search(planFocusQuery({ query: 'official filing', focus: 'finance' }));
  assert.deepEqual(result.sources, []);
  assert.equal(result.provider, null);
});

test('all seven focus modes produce bounded provider and ranking plans', () => {
  assert.equal(FOCUS_MODES.length, 7);
  for (const focus of FOCUS_MODES) {
    const plan = planFocusQuery({ query: 'verify this evidence', focus });
    assert.equal(plan.focus, focus);
    assert.ok(plan.providers.includes('quantsearch'));
    assert.ok(plan.ranking.length > 0);
  }
  assert.deepEqual(planFocusQuery({ query: 'papers', focus: 'academic' }).providers, ['quantsearch', 'openalex']);
  assert.equal(planFocusQuery({ query: 'recent', focus: 'news' }).filters.publishedWithin, 'P7D');
  assert.throws(() => planFocusQuery({ query: 'invalid', focus: 'unknown' }), /Unsupported focus/);
});

test('Deep Research planning selects Core and preserves the objective', () => {
  const plan = planFocusQuery({ query: 'Compare provenance systems', deepResearch: true, tier: 'crust' });
  assert.equal(plan.tier, 'core');
  assert.equal(plan.deepResearch, true);
});

test('provenance engine emits the complete hash-verified source contract', () => {
  const citation = normalizeProvenance(source());
  assert.deepEqual(Object.keys(citation), ['id', 'url', 'title', 'publisher', 'fetchedAt', 'excerpt', 'hash']);
  assert.equal(citation.id, 1);
  assert.match(citation.hash, /^[a-f0-9]{64}$/);
  assert.equal(citation.hash, hashExcerpt(citation.excerpt));
});

test('provenance engine rejects altered excerpts and invalid URLs', () => {
  assert.throws(() => normalizeProvenance(source({ excerpt: `${excerpt} Altered.` })), /hash mismatch/);
  assert.throws(() => normalizeProvenance(source({ url: 'file:///etc/passwd', hash: undefined })), /HTTP/);
  assert.throws(() => normalizeProvenance(source({ fetchedAt: 'not-a-date', hash: undefined })), /valid date/);
});

test('provenance list deduplicates evidence and renumbers citations deterministically', () => {
  const citations = normalizeProvenanceList([source(), source(), source({ id: 9, url: 'https://second.example', title: 'Second' })]);
  assert.equal(citations.length, 2);
  assert.deepEqual(citations.map((citation) => citation.id), [1, 2]);
});

test('citation parser handles single and grouped inline markers', () => {
  const markers = parseInlineCitations('First claim [1]. Second claim [2, 4].');
  assert.deepEqual(markers.map((marker) => marker.ids), [[1], [2, 4]]);
});

test('valid grounded citation verification passes', () => {
  const answer = 'QuantSearch preserves exact source excerpts for verification [1].';
  const report = new AntiHallucinationCitationValidator().assert(answer, [normalizeProvenance(source())]);
  assert.equal(report.valid, true);
  assert.equal(report.citations[0].id, 1);
});

test('valid verbatim quotation and numeric evidence pass strict checks', () => {
  const numericExcerpt = 'QuantSearch preserves exact source excerpts across 42 retrieval shards.';
  const citation = normalizeProvenance(source({ excerpt: numericExcerpt, hash: hashExcerpt(numericExcerpt) }));
  const answer = 'QuantSearch preserves exact source excerpts across 42 retrieval shards [1].';
  assert.equal(new AntiHallucinationCitationValidator().validate(answer, [citation]).valid, true);
});

test('out-of-range citations fail closed and are stripped by the sanitizer', () => {
  const guard = new AntiHallucinationCitationValidator();
  const answer = 'QuantSearch preserves exact source excerpts for verification [99].';
  assert.throws(() => guard.assert(answer, [normalizeProvenance(source())]), UngroundedCitationError);
  const result = guard.sanitize(answer, [normalizeProvenance(source())]);
  assert.equal(result.valid, false);
  assert.equal(result.faults[0].reason, 'out-of-range');
  assert.equal(result.text.includes('[99]'), false);
});

test('in-range but ungrounded citations fail closed', () => {
  const guard = new AntiHallucinationCitationValidator();
  const answer = 'An unrelated celestial claim about distant galaxies [1].';
  const result = guard.validate(answer, [normalizeProvenance(source())]);
  assert.equal(result.valid, false);
  assert.equal(result.faults[0].reason, 'insufficient-evidence-overlap');
  assert.throws(() => guard.assert(answer, [normalizeProvenance(source())]), /Citation validation failed/);
});

test('unsupported numeric claims fail even with lexical overlap', () => {
  const guard = new AntiHallucinationCitationValidator();
  const answer = 'QuantSearch preserves exact source excerpts across 9000 shards [1].';
  const result = guard.validate(answer, [normalizeProvenance(source())]);
  assert.equal(result.valid, false);
  assert.equal(result.faults[0].reason, 'unverified-numeric-claim');
});

test('grouped citations retain only grounded in-range ids when sanitized', () => {
  const guard = new AntiHallucinationCitationValidator();
  const result = guard.sanitize('QuantSearch preserves exact source excerpts for verification [1, 99].', [normalizeProvenance(source())]);
  assert.equal(result.text, 'QuantSearch preserves exact source excerpts for verification [1].');
  assert.equal(result.faults.length, 1);
});

test('QuantSearch provider sends focus policy to its retrieval boundary', async () => {
  let request;
  const provider = new QuantSearchProvider({
    baseUrl: 'http://quantsearch.internal',
    fetchImpl: async (url, options) => {
      request = { url, options };
      return new Response(JSON.stringify({ sources: [source()] }), { status: 200 });
    },
  });
  const plan = planFocusQuery({ query: 'API versioning', focus: 'docs' });
  const results = await provider.search(plan, { requestId: 'req-test' });
  assert.equal(request.url, 'http://quantsearch.internal/v1/search');
  assert.equal(JSON.parse(request.options.body).filters.versionAware, true);
  assert.equal(request.options.headers['x-request-id'], 'req-test');
  assert.equal(results.length, 1);
});

test('Deep Research decomposer validates a real Quanti AI JSON contract', async () => {
  const ai = new QuantiAiClient({
    token: 'test-token',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'http://127.0.0.1:8080/v1/chat/completions');
      const reqBody = JSON.parse(options.body);
      assert.equal(reqBody.model, 'quant-core');
      assert.equal(options.headers['x-bf-vk'], 'test-token');
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ subQueries: [
        { id: 'a', query: 'provenance hashing', focus: 'docs', rationale: 'Verify integrity' },
        { id: 'b', query: 'citation grounding', focus: 'academic', rationale: 'Verify support' },
      ] }) } }] }), { status: 200 });
    },
  });
  const plan = await new DeepResearchPlanner(ai).decompose({ query: 'Explain verifiable answers', focus: 'docs' });
  assert.deepEqual(plan.subQueries.map((step) => step.id), ['Q1', 'Q2']);
  assert.equal(plan.tier, 'core');
  assert.deepEqual(plan.phases, ['plan', 'search', 'cross-check', 'synthesize']);
});

test('Deep Research decomposer rejects malformed model plans', async () => {
  const planner = new DeepResearchPlanner({ responses: async () => '{"subQueries":[]}' });
  await assert.rejects(() => planner.decompose({ query: 'Research citation integrity' }), /bounds/);
});

test('HTTP API serves verified provenance and guarded SSE answers', async (context) => {
  const registry = new SearchProviderRegistry().register(new StubProvider('quantsearch', [source()]));
  const ai = { synthesize: async () => 'QuantSearch preserves exact source excerpts for verification [1].' };
  const testAuth = createTestAuth({ audience: 'quanty-search' });
  const server = createQuantyServer({
    registry,
    aiClient: ai,
    env: { QUANTID_ISSUER: testAuth.issuer, QUANTID_CLIENT_ID: testAuth.audience },
    authOptions: testAuth.authOptions,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  context.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const authorization = `Bearer ${testAuth.signToken({ userId: 'alice' })}`;
  const searchResponse = await fetch(`${base}/api/search`, { method: 'POST', headers: { 'content-type': 'application/json', authorization }, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  const search = await searchResponse.json();
  assert.equal(searchResponse.status, 200);
  assert.deepEqual(Object.keys(search.sources[0]), ['id', 'url', 'title', 'publisher', 'fetchedAt', 'excerpt', 'hash']);
  const answerResponse = await fetch(`${base}/api/answer`, { method: 'POST', headers: { 'content-type': 'application/json', authorization }, body: JSON.stringify({ query: 'provenance', focus: 'web' }) });
  const events = await answerResponse.text();
  assert.match(events, /event: sources/);
  assert.match(events, /event: delta/);
  assert.match(events, /event: done/);
  assert.doesNotMatch(events, /citation_fault/);
});
