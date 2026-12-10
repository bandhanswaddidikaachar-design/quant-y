export class DeepResearchPlanner {
  constructor(aiClient) {
    if (!aiClient) throw new TypeError('DeepResearchPlanner requires a Quanti AI client');
    this.aiClient = aiClient;
  }

  async decompose({ query, focus = 'web', maxSubQueries = 4 }) {
    if (typeof query !== 'string' || query.trim().length < 2) throw new TypeError('A research objective is required');
    if (!Number.isInteger(maxSubQueries) || maxSubQueries < 2 || maxSubQueries > 6) throw new RangeError('maxSubQueries must be from 2 to 6');
    const text = await this.aiClient.responses({
      tier: 'core',
      instructions: 'Decompose the objective into independent retrieval queries. Return only JSON with a subQueries array. Each item needs id, query, focus, and rationale. Do not answer the objective or invent sources.',
      input: JSON.stringify({ objective: query.trim(), focus, maxSubQueries }),
      responseFormat: { type: 'json_schema', name: 'research_plan', strict: true, schema: {
        type: 'object', additionalProperties: false, required: ['subQueries'],
        properties: { subQueries: { type: 'array', minItems: 2, maxItems: maxSubQueries, items: {
          type: 'object', additionalProperties: false, required: ['id', 'query', 'focus', 'rationale'],
          properties: { id: { type: 'string' }, query: { type: 'string' }, focus: { type: 'string' }, rationale: { type: 'string' } },
        } } },
      } },
    });
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error('Quanti AI returned an invalid deep-research plan');
    }
    if (!Array.isArray(payload.subQueries) || payload.subQueries.length < 2 || payload.subQueries.length > maxSubQueries) {
      throw new Error('Deep-research plan violates sub-query bounds');
    }
    const ids = new Set();
    const subQueries = payload.subQueries.map((step, index) => {
      if (!step || typeof step.query !== 'string' || step.query.trim().length < 2 || typeof step.rationale !== 'string') {
        throw new Error('Deep-research plan contains an invalid sub-query');
      }
      const id = `Q${index + 1}`;
      if (ids.has(step.id)) throw new Error('Deep-research plan contains duplicate ids');
      ids.add(step.id);
      return Object.freeze({ id, query: step.query.trim(), focus, rationale: step.rationale });
    });
    return Object.freeze({ objective: query.trim(), focus, tier: 'core', subQueries: Object.freeze(subQueries), phases: Object.freeze(['plan', 'search', 'cross-check', 'synthesize']) });
  }
}
