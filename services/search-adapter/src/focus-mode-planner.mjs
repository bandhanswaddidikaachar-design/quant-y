export const FOCUS_MODES = Object.freeze(['web', 'academic', 'news', 'finance', 'social', 'video', 'docs']);
export const MODEL_TIERS = Object.freeze(['crust', 'mantle', 'core']);

const MODE_POLICY = Object.freeze({
  web: { providers: ['quantsearch', 'licensed-web'], filters: { corpus: 'web' }, ranking: 'hybrid-authority-freshness' },
  academic: { providers: ['quantsearch', 'openalex'], filters: { corpus: 'scholarly', peerReviewedPreferred: true }, ranking: 'citation-doi-recency' },
  news: { providers: ['quantsearch', 'licensed-web'], filters: { corpus: 'news', publishedWithin: 'P7D', corroborate: true }, ranking: 'recency-corroboration' },
  finance: { providers: ['quantsearch'], filters: { corpus: 'finance', officialDisclosuresPreferred: true, pointInTime: true }, ranking: 'period-alignment-authority' },
  social: { providers: ['quantsearch'], filters: { corpus: 'social', publicOnly: true, engagementDebiased: true }, ranking: 'relevance-author-provenance' },
  video: { providers: ['quantsearch'], filters: { corpus: 'video', transcriptRequired: true, exactOffsets: true }, ranking: 'transcript-hybrid-recency' },
  docs: { providers: ['quantsearch'], filters: { corpus: 'docs', preserveCode: true, versionAware: true }, ranking: 'symbol-version-hybrid' },
});

export function planFocusQuery({ query, focus = 'web', tier = 'mantle', deepResearch = false, limit = 8 } = {}) {
  if (typeof query !== 'string' || query.trim().length < 2) throw new TypeError('A query of at least two characters is required');
  if (!FOCUS_MODES.includes(focus)) throw new RangeError(`Unsupported focus mode: ${focus}`);
  if (!MODEL_TIERS.includes(tier)) throw new RangeError(`Unsupported model tier: ${tier}`);
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new RangeError('Search limit must be an integer from 1 to 20');
  const policy = MODE_POLICY[focus];
  return Object.freeze({
    query: query.trim(),
    focus,
    tier: deepResearch ? 'core' : tier,
    deepResearch: Boolean(deepResearch),
    limit,
    providers: Object.freeze([...policy.providers]),
    filters: Object.freeze({ ...policy.filters }),
    ranking: policy.ranking,
  });
}
