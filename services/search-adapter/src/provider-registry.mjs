import { normalizeProvenanceList } from './provenance.mjs';

export class SearchProviderRegistry {
  #providers = new Map();

  register(provider) {
    if (!provider?.id || typeof provider.search !== 'function') throw new TypeError('Invalid search provider');
    if (this.#providers.has(provider.id)) throw new Error(`Provider already registered: ${provider.id}`);
    this.#providers.set(provider.id, provider);
    return this;
  }

  get(id) {
    return this.#providers.get(id);
  }

  list() {
    return [...this.#providers.values()].map(({ id, displayName, focusModes, enabled }) => ({ id, displayName, focusModes, enabled }));
  }

  async search(plan, context = {}) {
    if (!Array.isArray(plan?.providers) || plan.providers.length === 0) throw new TypeError('A focus query plan is required');
    const attempts = [];
    let attempted = false;
    for (const id of plan.providers) {
      const provider = this.#providers.get(id);
      if (!provider || !provider.enabled || !provider.supports(plan.focus)) {
        attempts.push({ provider: id, status: 'unavailable' });
        continue;
      }
      attempted = true;
      try {
        const sources = normalizeProvenanceList(await provider.search(plan, context));
        attempts.push({ provider: id, status: 'ok', count: sources.length });
        if (sources.length > 0) return { sources, provider: id, attempts };
      } catch (error) {
        attempts.push({ provider: id, status: 'error', message: error.message });
      }
    }
    if (!attempted) throw new Error(`No configured provider supports focus mode ${plan.focus}`);
    return { sources: [], provider: null, attempts };
  }
}
