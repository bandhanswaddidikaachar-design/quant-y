const CITATION_RE = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
const STOP_WORDS = new Set([
  'about', 'after', 'again', 'against', 'also', 'and', 'are', 'because', 'been', 'before', 'being', 'between',
  'both', 'but', 'can', 'could', 'did', 'does', 'each', 'for', 'from', 'had', 'has', 'have', 'how', 'into',
  'its', 'itself', 'more', 'most', 'not', 'our', 'out', 'over', 'own', 'same', 'she', 'should', 'some', 'such',
  'than', 'that', 'the', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'too',
  'under', 'until', 'very', 'was', 'were', 'what', 'when', 'where', 'which', 'while', 'who', 'will', 'with',
  'would', 'you', 'your', 'using', 'used', 'use', 'according', 'shows', 'show', 'states', 'state',
]);

export function parseInlineCitations(text) {
  if (typeof text !== 'string') throw new TypeError('Model output must be text');
  return [...text.matchAll(CITATION_RE)].map((match) => ({
    raw: match[0],
    ids: match[1].split(',').map((id) => Number.parseInt(id.trim(), 10)),
    start: match.index,
    end: match.index + match[0].length,
  }));
}

function claimBefore(text, markerStart) {
  const prefix = text.slice(0, markerStart);
  let boundary = 0;
  for (const match of prefix.matchAll(/(?:^|[.!?]\s+|\n)/g)) boundary = match.index + match[0].length;
  return prefix.slice(boundary).trim();
}

function contentTokens(text) {
  return new Set((text.toLocaleLowerCase('en').match(/[\p{L}\p{N}][\p{L}\p{N}_-]*/gu) ?? [])
    .map((token) => token.replace(/^[-_]+|[-_]+$/g, ''))
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token) && !/^\d+$/.test(token)));
}

function groundingFault(claim, source) {
  if (!claim) return 'empty-claim';
  const excerpts = source.excerpt;
  const quotes = [...claim.matchAll(/["“]([^"”]{4,})["”]/g)].map((match) => match[1]);
  if (quotes.some((quote) => !excerpts.includes(quote))) return 'unverified-quotation';

  const numbers = claim.replaceAll(',', '').match(/(?<![\p{L}\p{N}_])-?\d+(?:\.\d+)?%?/gu) ?? [];
  const normalizedExcerpt = excerpts.replaceAll(',', '');
  if (numbers.some((number) => !normalizedExcerpt.includes(number))) return 'unverified-numeric-claim';

  const claimTokens = contentTokens(claim.replace(/["“][^"”]*["”]/g, ''));
  if (claimTokens.size === 0) return 'empty-claim';
  const evidenceTokens = contentTokens(excerpts);
  const overlap = [...claimTokens].filter((token) => evidenceTokens.has(token)).length;
  if (overlap < Math.max(1, Math.ceil(claimTokens.size * 0.34))) return 'insufficient-evidence-overlap';
  return null;
}

export class UngroundedCitationError extends Error {
  constructor(faults) {
    super(`Citation validation failed: ${faults.map((fault) => `${fault.citation} (${fault.reason})`).join('; ')}`);
    this.name = 'UngroundedCitationError';
    this.faults = faults;
  }
}

export class AntiHallucinationCitationValidator {
  validate(text, sources) {
    if (!Array.isArray(sources)) throw new TypeError('Retrieved sources must be an array');
    const sourceMap = new Map(sources.map((source) => [source.id, source]));
    const markers = parseInlineCitations(text);
    const evaluations = markers.map((marker) => {
      const claim = claimBefore(text, marker.start);
      const supportedIds = [];
      const faults = [];
      for (const id of marker.ids) {
        const source = sourceMap.get(id);
        if (!source) {
          faults.push({ citation: marker.raw, id, reason: 'out-of-range', claim });
          continue;
        }
        const reason = groundingFault(claim, source);
        if (reason) faults.push({ citation: marker.raw, id, reason, claim });
        else supportedIds.push(id);
      }
      return { marker, supportedIds, faults, valid: faults.length === 0 };
    });
    const faults = evaluations.flatMap((evaluation) => evaluation.faults);
    return {
      valid: faults.length === 0,
      text,
      faults,
      citations: evaluations.flatMap((evaluation) => evaluation.supportedIds.map((id) => ({ id, source: sourceMap.get(id) }))),
      evaluations,
    };
  }

  assert(text, sources) {
    const report = this.validate(text, sources);
    if (!report.valid) throw new UngroundedCitationError(report.faults);
    return report;
  }

  sanitize(text, sources) {
    const report = this.validate(text, sources);
    let sanitized = '';
    let cursor = 0;
    for (const evaluation of report.evaluations) {
      const { marker, supportedIds } = evaluation;
      sanitized += text.slice(cursor, marker.start);
      if (supportedIds.length > 0) sanitized += `[${[...new Set(supportedIds)].join(', ')}]`;
      cursor = marker.end;
    }
    sanitized += text.slice(cursor);
    return { ...report, text: sanitized.replace(/[ \t]+\n/g, '\n').replace(/[ \t]{2,}/g, ' ') };
  }
}

export function assertGroundedAnswer(text, sources) {
  return new AntiHallucinationCitationValidator().assert(text, sources);
}
