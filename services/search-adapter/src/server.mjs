import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { QuantiAiClient } from './ai-client.mjs';
import { AntiHallucinationCitationValidator } from './citation-guard.mjs';
import { DeepResearchPlanner } from './deep-research.mjs';
import { planFocusQuery } from './focus-mode-planner.mjs';
import { SearchProviderRegistry } from './provider-registry.mjs';
import { QuantSearchProvider, LicensedWebSearchProvider } from './providers/http-providers.mjs';
import { OpenAlexProvider } from './providers/openalex-provider.mjs';
import { normalizeProvenanceList } from './provenance.mjs';
import { createQuantIdAuth, isAuthError } from './quantid-auth.mjs';
import { createTokenBucketLimiter } from './rate-limit.mjs';

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../apps/web');
const MIME = new Map([['.html', 'text/html; charset=utf-8'], ['.css', 'text/css; charset=utf-8'], ['.mjs', 'text/javascript; charset=utf-8'], ['.svg', 'image/svg+xml']]);

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function createDefaultRegistry(env = process.env, fetchImpl = globalThis.fetch) {
  return new SearchProviderRegistry()
    .register(new QuantSearchProvider({ baseUrl: env.QUANTSEARCH_URL, token: env.QUANTSEARCH_TOKEN, fetchImpl }))
    .register(new LicensedWebSearchProvider({ baseUrl: env.LICENSED_SEARCH_URL, token: env.LICENSED_SEARCH_TOKEN, fetchImpl }))
    .register(new OpenAlexProvider({ fetchImpl }));
}

async function jsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 65_536) throw new Error('Request body exceeds 64 KiB');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new Error('Request body must be valid JSON');
  }
}

function sendJson(response, status, payload) {
  const body = JSON.stringify(payload);
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), 'cache-control': 'no-store' });
  response.end(body);
}

function sendEvent(response, event, data) {
  response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

async function serveStatic(response, pathname) {
  const relative = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
  const file = path.resolve(WEB_ROOT, relative);
  if (!file.startsWith(`${WEB_ROOT}${path.sep}`) || !(await stat(file).catch(() => null))?.isFile()) return false;
  const body = await readFile(file);
  response.writeHead(200, {
    'content-type': MIME.get(path.extname(file)) ?? 'application/octet-stream',
    'content-length': body.length,
    'cache-control': 'no-cache',
    'content-security-policy': "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self'; img-src 'self' data:; connect-src 'self' https:; frame-ancestors 'none'; base-uri 'none'",
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
  });
  response.end(body);
  return true;
}

export function createRequestHandler({ registry, aiClient, env = process.env, auth, authOptions, rateLimiters } = {}) {
  const providers = registry ?? createDefaultRegistry(env);
  const ai = aiClient ?? new QuantiAiClient({ token: env.BIFROST_VIRTUAL_KEY || env.QUANTI_AI_TOKEN, baseUrl: env.BIFROST_BASE_URL || 'http://127.0.0.1:8080/v1' });
  const planner = new DeepResearchPlanner(ai);
  const citationGuard = new AntiHallucinationCitationValidator();
  const authenticator = auth ?? createQuantIdAuth(env, authOptions || {});
  const windowMs = positiveInt(env.QUANTY_RL_WINDOW_SEC, 60) * 1000;
  const limiters = rateLimiters ?? {
    search: createTokenBucketLimiter({ limit: positiveInt(env.QUANTY_RL_SEARCH, 20), windowMs }),
    plan: createTokenBucketLimiter({ limit: positiveInt(env.QUANTY_RL_PLAN, 10), windowMs }),
    answer: createTokenBucketLimiter({ limit: positiveInt(env.QUANTY_RL_ANSWER, 10), windowMs }),
  };

  async function authorize(request, response, routeKey) {
    let actor;
    try {
      actor = await authenticator.authenticate(request);
    } catch (error) {
      if (isAuthError(error)) {
        sendJson(response, 401, { error: 'unauthorized' });
        return null;
      }
      throw error;
    }
    const decision = limiters[routeKey].take(actor.userId);
    if (!decision.allowed) {
      const body = JSON.stringify({ error: 'rate_limited' });
      response.writeHead(429, {
        'content-type': 'application/json; charset=utf-8',
        'content-length': Buffer.byteLength(body),
        'cache-control': 'no-store',
        'retry-after': String(decision.retryAfterSeconds),
        'ratelimit-limit': String(limiters[routeKey].limit),
        'ratelimit-remaining': '0',
        'ratelimit-reset': String(decision.retryAfterSeconds),
      });
      response.end(body);
      return null;
    }
    return actor;
  }

  return async function handle(request, response) {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname === '/health') return sendJson(response, 200, { status: 'ok', service: 'quanty-search-adapter' });
      if (request.method === 'GET' && url.pathname === '/api/config') return sendJson(response, 200, {
        quantId: env.QUANTID_ISSUER && env.QUANTID_CLIENT_ID ? { issuer: env.QUANTID_ISSUER, clientId: env.QUANTID_CLIENT_ID } : null,
      });
      if (request.method === 'POST' && url.pathname === '/api/research/plan') {
        if (!(await authorize(request, response, 'plan'))) return;
        const body = await jsonBody(request);
        const plan = planFocusQuery({ ...body, deepResearch: true });
        return sendJson(response, 200, await planner.decompose(plan));
      }
      if (request.method === 'POST' && url.pathname === '/api/search') {
        if (!(await authorize(request, response, 'search'))) return;
        const body = await jsonBody(request);
        const plan = planFocusQuery(body);
        const result = await providers.search(plan, { requestId: randomUUID() });
        return sendJson(response, 200, { plan, ...result });
      }
      if (request.method === 'POST' && url.pathname === '/api/answer') {
        if (!(await authorize(request, response, 'answer'))) return;
        const body = await jsonBody(request);
        response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        response.flushHeaders();
        try {
          const plan = planFocusQuery(body);
          let sources = [];
          let researchPlan = null;
          if (plan.deepResearch) {
            sendEvent(response, 'step', { phase: 'plan', status: 'running' });
            researchPlan = await planner.decompose(plan);
            sendEvent(response, 'step', { phase: 'plan', status: 'complete', plan: researchPlan });
            for (const step of researchPlan.subQueries) {
              sendEvent(response, 'step', { phase: 'search', status: 'running', id: step.id, query: step.query });
              const result = await providers.search(planFocusQuery({ ...plan, query: step.query, deepResearch: false }), { requestId: randomUUID() });
              sources.push(...result.sources);
              sendEvent(response, 'step', { phase: 'search', status: 'complete', id: step.id, sourceCount: result.sources.length });
            }
          } else {
            sendEvent(response, 'step', { phase: 'search', status: 'running', query: plan.query });
            const result = await providers.search(plan, { requestId: randomUUID() });
            sources = result.sources;
            sendEvent(response, 'step', { phase: 'search', status: 'complete', sourceCount: sources.length });
          }
          sendEvent(response, 'step', { phase: 'cross-check', status: 'running' });
          sources = normalizeProvenanceList(sources);
          if (sources.length === 0) {
            sendEvent(response, 'error', { code: 'NO_VERIFIED_SOURCES', message: 'No provenance-verified sources were retrieved. No answer was generated.' });
            return response.end();
          }
          sendEvent(response, 'sources', { sources });
          sendEvent(response, 'step', { phase: 'cross-check', status: 'complete', sourceCount: sources.length });
          sendEvent(response, 'step', { phase: 'synthesize', status: 'running' });
          const modelText = await ai.synthesize({ query: plan.query, sources, tier: plan.tier, nonce: randomUUID(), researchPlan });
          const guarded = citationGuard.sanitize(modelText, sources);
          if (!guarded.valid) sendEvent(response, 'citation_fault', { faults: guarded.faults.map(({ citation, id, reason }) => ({ citation, id, reason })) });
          sendEvent(response, 'delta', { text: guarded.text });
          sendEvent(response, 'citation_bind', { citations: guarded.citations.map(({ id }) => id) });
          sendEvent(response, 'step', { phase: 'synthesize', status: 'complete' });
          sendEvent(response, 'done', { citationFaultCount: guarded.faults.length });
          return response.end();
        } catch (error) {
          sendEvent(response, 'error', { code: 'ANSWER_FAILED', message: error.message });
          return response.end();
        }
      }
      if (request.method === 'GET' && await serveStatic(response, url.pathname)) return;
      return sendJson(response, 404, { error: 'Not found' });
    } catch (error) {
      return sendJson(response, 400, { error: error.message });
    }
  };
}

export function createQuantyServer(options) {
  return http.createServer(createRequestHandler(options));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number.parseInt(process.env.PORT ?? '4350', 10);
  const server = createQuantyServer();
  server.listen(port, '127.0.0.1', () => console.log(`Quanty listening on http://127.0.0.1:${port}`));
}
