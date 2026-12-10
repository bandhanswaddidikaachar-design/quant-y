import { createHash, timingSafeEqual } from 'node:crypto';

const REQUIRED_FIELDS = ['url', 'title', 'publisher', 'fetchedAt', 'excerpt'];

function requiredString(value, field) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`Citation provenance requires a non-empty ${field}`);
  }
  return value;
}

export function hashExcerpt(excerpt) {
  return createHash('sha256').update(requiredString(excerpt, 'excerpt'), 'utf8').digest('hex');
}

export function normalizeProvenance(source, index = 0) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new TypeError('Citation provenance must be an object');
  }
  for (const field of REQUIRED_FIELDS) requiredString(source[field], field);

  const id = source.id ?? index + 1;
  if (!Number.isInteger(id) || id < 1) throw new TypeError('Citation id must be a positive integer');

  const url = new URL(source.url);
  if (!['https:', 'http:'].includes(url.protocol)) throw new TypeError('Citation URL must use HTTP(S)');
  url.hash = '';

  const fetchedAt = new Date(source.fetchedAt);
  if (Number.isNaN(fetchedAt.getTime())) throw new TypeError('Citation fetchedAt must be a valid date');
  const actualHash = hashExcerpt(source.excerpt);
  if (source.hash !== undefined) {
    const supplied = String(source.hash).toLowerCase();
    const validFormat = /^[a-f0-9]{64}$/.test(supplied);
    if (!validFormat || !timingSafeEqual(Buffer.from(supplied), Buffer.from(actualHash))) {
      throw new Error('Citation excerpt hash mismatch');
    }
  }

  const result = {
    id,
    url: url.toString(),
    title: source.title.trim(),
    publisher: source.publisher.trim(),
    fetchedAt: fetchedAt.toISOString(),
    excerpt: source.excerpt,
    hash: actualHash,
  };

  if (source.publishedAt !== undefined) {
    const publishedAt = new Date(source.publishedAt);
    if (Number.isNaN(publishedAt.getTime())) throw new TypeError('Citation publishedAt must be a valid date');
    result.publishedAt = publishedAt.toISOString();
  }
  for (const field of ['chunkId', 'byteOffsetStart', 'byteOffsetEnd', 'pageNumber']) {
    if (source[field] !== undefined) result[field] = source[field];
  }
  return Object.freeze(result);
}

export function normalizeProvenanceList(sources) {
  if (!Array.isArray(sources)) throw new TypeError('Search providers must return a source array');
  const ids = new Set();
  const seen = new Set();
  const normalized = [];
  for (const [index, source] of sources.entries()) {
    const citation = normalizeProvenance(source, index);
    if (ids.has(citation.id)) throw new Error(`Duplicate citation id ${citation.id}`);
    ids.add(citation.id);
    const identity = `${citation.url}\0${citation.hash}`;
    if (!seen.has(identity)) {
      seen.add(identity);
      normalized.push(citation);
    }
  }
  return normalized.map((source, index) => Object.freeze({ ...source, id: index + 1 }));
}
