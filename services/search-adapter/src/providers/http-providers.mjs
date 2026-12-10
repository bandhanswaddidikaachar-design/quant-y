import { SearchProviderAdapter } from './search-provider-adapter.mjs';

export class HttpSearchProvider extends SearchProviderAdapter {
  constructor({ id, displayName, focusModes, baseUrl, token, fetchImpl = globalThis.fetch }) {
    super({ id, displayName, focusModes });
    this.baseUrl = baseUrl ? new URL(baseUrl).toString().replace(/\/$/, '') : null;
    this.token = token;
    this.fetchImpl = fetchImpl;
    if (typeof this.fetchImpl !== 'function') throw new TypeError('A fetch implementation is required');
  }

  get enabled() {
    return Boolean(this.baseUrl);
  }

  async search(plan, context = {}) {
    if (!this.enabled) throw new Error(`${this.id} is not configured`);
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    if (context.requestId) headers['x-request-id'] = context.requestId;
    const response = await this.fetchImpl(`${this.baseUrl}/v1/search`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        query: plan.query,
        focus: plan.focus,
        filters: plan.filters,
        ranking: plan.ranking,
        limit: plan.limit,
        tenant: context.tenant ?? null,
      }),
      signal: AbortSignal.timeout(context.timeoutMs ?? 10_000),
    });
    if (!response.ok) throw new Error(`${this.id} retrieval failed with HTTP ${response.status}`);
    const payload = await response.json();
    if (!Array.isArray(payload.sources)) throw new TypeError(`${this.id} response must contain sources[]`);
    return payload.sources;
  }
}

export class QuantSearchProvider extends HttpSearchProvider {
  constructor(options = {}) {
    super({
      id: 'quantsearch',
      displayName: 'QuantSearch',
      focusModes: ['web', 'academic', 'news', 'finance', 'social', 'video', 'docs'],
      baseUrl: options.baseUrl ?? 'http://127.0.0.1:4010',
      token: options.token,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
    });
  }
}

export class LicensedWebSearchProvider extends HttpSearchProvider {
  constructor(options = {}) {
    super({
      id: 'licensed-web',
      displayName: 'Licensed web retrieval',
      focusModes: ['web', 'news'],
      baseUrl: options.baseUrl,
      token: options.token,
      fetchImpl: options.fetchImpl ?? globalThis.fetch,
    });
  }
}
