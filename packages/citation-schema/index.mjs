// Shared JSON contract documentation; runtime validation lives in provenance.mjs.
export const CITATION_PROVENANCE_SCHEMA = Object.freeze({
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://quantrinity.in/schemas/quanty/citation-provenance.json',
  type: 'object',
  additionalProperties: false,
  required: ['id', 'url', 'title', 'publisher', 'fetchedAt', 'excerpt', 'hash'],
  properties: {
    id: { type: 'integer', minimum: 1 },
    url: { type: 'string', format: 'uri', pattern: '^https?://' },
    title: { type: 'string', minLength: 1 },
    publisher: { type: 'string', minLength: 1 },
    fetchedAt: { type: 'string', format: 'date-time' },
    excerpt: { type: 'string', minLength: 1 },
    hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    publishedAt: { type: 'string', format: 'date-time' },
    chunkId: { type: 'string' },
    byteOffsetStart: { type: 'integer', minimum: 0 },
    byteOffsetEnd: { type: 'integer', minimum: 0 },
  },
});
