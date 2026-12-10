import { SearchProviderAdapter } from './search-provider-adapter.mjs';

function abstractText(invertedIndex) {
  if (!invertedIndex || typeof invertedIndex !== 'object') return '';
  const words = [];
  for (const [word, positions] of Object.entries(invertedIndex)) {
    if (!Array.isArray(positions)) continue;
    for (const position of positions) words[position] = word;
  }
  return words.filter(Boolean).join(' ');
}

export class OpenAlexProvider extends SearchProviderAdapter {
  constructor({ fetchImpl = globalThis.fetch, baseUrl = 'https://api.openalex.org' } = {}) {
    super({ id: 'openalex', displayName: 'OpenAlex', focusModes: ['academic'] });
    this.fetchImpl = fetchImpl;
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  async search(plan) {
    const url = new URL(`${this.baseUrl}/works`);
    url.searchParams.set('search', plan.query);
    url.searchParams.set('per-page', String(plan.limit));
    url.searchParams.set('select', 'id,doi,title,display_name,publication_date,primary_location,authorships,abstract_inverted_index');
    const response = await this.fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`OpenAlex retrieval failed with HTTP ${response.status}`);
    const payload = await response.json();
    const fetchedAt = new Date().toISOString();
    return (payload.results ?? []).flatMap((work) => {
      const excerpt = abstractText(work.abstract_inverted_index);
      const sourceUrl = work.primary_location?.landing_page_url ?? work.doi ?? work.id;
      if (!sourceUrl || !excerpt) return [];
      return [{
        url: sourceUrl,
        title: work.title ?? work.display_name,
        publisher: work.primary_location?.source?.display_name ?? 'OpenAlex',
        fetchedAt,
        publishedAt: work.publication_date ? `${work.publication_date}T00:00:00.000Z` : undefined,
        excerpt,
      }];
    });
  }
}
