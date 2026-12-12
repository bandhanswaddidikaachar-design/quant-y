#!/usr/bin/env node
// Offline search-evals gate for QuantY answers.
//
// Validates the SPEC Section 7.1 `Answer` shape, citation precision, claim
// coverage and per-question / per-run budgets against committed fixtures only.
// This module never performs network I/O: all evidence comes from
// recorded-traces.jsonl, golden-answers.json and budget-cases.json.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const GATE_THRESHOLDS = Object.freeze({
  citationPrecision: 0.98,
  claimCoverage: 0.95,
});

export const DEFAULT_BUDGETS = Object.freeze({
  maxUsdPerQuestion: 0.05,
  maxSearchesPerQuestion: 3,
  maxTokensPerQuestion: 4000,
  maxUsdTotal: 0.1,
  maxSearchesTotal: 12,
  maxTokensTotal: 12000,
});

export const VIOLATION_CODES = Object.freeze({
  schema: 'SCHEMA_INVALID',
  precision: 'CITATION_PRECISION_LOW',
  coverage: 'CLAIM_COVERAGE_LOW',
  questionBudget: 'BUDGET_EXCEEDED_QUESTION',
  runBudget: 'BUDGET_EXCEEDED_RUN',
});

const HASH_RE = /^[a-f0-9]{64}$/;

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInteger(value) {
  return Number.isInteger(value) && value >= 0;
}

function isNonNegativeNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function normalizeUrl(value) {
  const parsed = new URL(value);
  parsed.hash = '';
  return parsed.toString();
}

function isIsoDate(value) {
  return typeof value === 'string' && value.length > 0 && !Number.isNaN(new Date(value).getTime());
}

function citationIssues(citation, basePath) {
  const issues = [];
  if (!isPlainObject(citation)) {
    issues.push({ path: basePath, message: 'citation must be an object' });
    return issues;
  }
  if (!Number.isInteger(citation.id) || citation.id < 1) {
    issues.push({ path: `${basePath}.id`, message: 'citation id must be an integer >= 1' });
  }
  if (!isHttpUrl(citation.url)) {
    issues.push({ path: `${basePath}.url`, message: 'citation url must be an absolute http(s) URL' });
  }
  for (const field of ['title', 'publisher', 'excerpt']) {
    if (typeof citation[field] !== 'string' || citation[field].trim().length === 0) {
      issues.push({ path: `${basePath}.${field}`, message: `citation ${field} must be a non-empty string` });
    }
  }
  if (!isIsoDate(citation.fetchedAt)) {
    issues.push({ path: `${basePath}.fetchedAt`, message: 'citation fetchedAt must be a valid date-time string' });
  }
  if (typeof citation.hash !== 'string' || !HASH_RE.test(citation.hash)) {
    issues.push({ path: `${basePath}.hash`, message: 'citation hash must be 64 lowercase hex characters' });
  }
  if (typeof citation.confidence !== 'number' || !Number.isFinite(citation.confidence)
    || citation.confidence < 0 || citation.confidence > 1) {
    issues.push({ path: `${basePath}.confidence`, message: 'citation confidence must be a number between 0 and 1' });
  }
  return issues;
}

/**
 * Validate one Answer against the SPEC Section 7.1 shape.
 * Returns { valid, issues } and never throws on malformed input.
 */
export function validateAnswerSchema(answer, index = 0) {
  const base = `answers[${index}]`;
  const issues = [];
  if (!isPlainObject(answer)) {
    return { valid: false, issues: [{ path: base, message: 'answer must be an object' }] };
  }

  if (typeof answer.question !== 'string' || answer.question.trim().length === 0) {
    issues.push({ path: `${base}.question`, message: 'question must be a non-empty string' });
  }

  if (!Array.isArray(answer.claims)) {
    issues.push({ path: `${base}.claims`, message: 'claims must be an array' });
  } else {
    answer.claims.forEach((claim, claimIndex) => {
      const claimPath = `${base}.claims[${claimIndex}]`;
      if (!isPlainObject(claim)) {
        issues.push({ path: claimPath, message: 'claim must be an object' });
        return;
      }
      if (typeof claim.text !== 'string' || claim.text.trim().length === 0) {
        issues.push({ path: `${claimPath}.text`, message: 'claim text must be a non-empty string' });
      }
      if (!Array.isArray(claim.citations)) {
        issues.push({ path: `${claimPath}.citations`, message: 'claim citations must be an array' });
        return;
      }
      claim.citations.forEach((citation, citationIndex) => {
        issues.push(...citationIssues(citation, `${claimPath}.citations[${citationIndex}]`));
      });
    });
  }

  if (typeof answer.unanswerable !== 'boolean') {
    issues.push({ path: `${base}.unanswerable`, message: 'unanswerable must be a boolean' });
  }

  if (!isPlainObject(answer.coverage)) {
    issues.push({ path: `${base}.coverage`, message: 'coverage must be an object' });
  } else {
    const { sourcesConsidered, sourcesUsed, primarySources } = answer.coverage;
    if (!isNonNegativeInteger(sourcesConsidered)) {
      issues.push({ path: `${base}.coverage.sourcesConsidered`, message: 'sourcesConsidered must be an integer >= 0' });
    }
    if (!isNonNegativeInteger(sourcesUsed)) {
      issues.push({ path: `${base}.coverage.sourcesUsed`, message: 'sourcesUsed must be an integer >= 0' });
    }
    if (!isNonNegativeInteger(primarySources)) {
      issues.push({ path: `${base}.coverage.primarySources`, message: 'primarySources must be an integer >= 0' });
    }
    if (isNonNegativeInteger(sourcesConsidered) && isNonNegativeInteger(sourcesUsed)
      && sourcesUsed > sourcesConsidered) {
      issues.push({ path: `${base}.coverage.sourcesUsed`, message: 'sourcesUsed must not exceed sourcesConsidered' });
    }
  }

  if (!isPlainObject(answer.usage)) {
    issues.push({ path: `${base}.usage`, message: 'usage must be an object' });
  } else {
    if (!isNonNegativeInteger(answer.usage.searches)) {
      issues.push({ path: `${base}.usage.searches`, message: 'usage.searches must be an integer >= 0' });
    }
    if (!isNonNegativeInteger(answer.usage.tokens)) {
      issues.push({ path: `${base}.usage.tokens`, message: 'usage.tokens must be an integer >= 0' });
    }
    if (!isNonNegativeNumber(answer.usage.usd)) {
      issues.push({ path: `${base}.usage.usd`, message: 'usage.usd must be a number >= 0' });
    }
  }

  if (typeof answer.traceId !== 'string' || answer.traceId.trim().length === 0) {
    issues.push({ path: `${base}.traceId`, message: 'traceId must be a non-empty string' });
  }

  return { valid: issues.length === 0, issues };
}

/** Build a traceId -> recorded source list index. */
export function createTraceIndex(traces) {
  if (!Array.isArray(traces)) throw new TypeError('traces must be an array');
  const index = new Map();
  for (const trace of traces) {
    if (!isPlainObject(trace) || typeof trace.traceId !== 'string') continue;
    index.set(trace.traceId, Array.isArray(trace.sources) ? trace.sources : []);
  }
  return index;
}

function citationIsVerified(citation, traceIndex, traceId) {
  const sources = traceIndex.get(traceId);
  if (!sources) return false;
  let normalized;
  try {
    normalized = normalizeUrl(citation.url);
  } catch {
    return false;
  }
  const hash = String(citation.hash).toLowerCase();
  return sources.some((source) => {
    if (!isPlainObject(source) || typeof source.hash !== 'string') return false;
    try {
      return normalizeUrl(source.url) === normalized && source.hash.toLowerCase() === hash;
    } catch {
      return false;
    }
  });
}

function pushBudgetViolations(violations, code, label, usage, limits) {
  const checks = [
    ['usd', usage.usd, limits.maxUsd],
    ['searches', usage.searches, limits.maxSearches],
    ['tokens', usage.tokens, limits.maxTokens],
  ];
  for (const [metric, actual, limit] of checks) {
    if (limit === undefined) continue;
    if (actual > limit) {
      violations.push({
        code,
        message: `${label} ${metric} ${actual} exceeds allowed ${limit}`,
        metric,
        actual,
        limit,
      });
    }
  }
}

/**
 * Evaluate a set of answers offline against recorded traces and budgets.
 * Pure: performs no I/O and no network access.
 */
export function evaluateDataset({ answers, traces, budgets = DEFAULT_BUDGETS, caseId = 'golden' }) {
  if (!Array.isArray(answers)) throw new TypeError('answers must be an array');
  const traceIndex = createTraceIndex(traces ?? []);
  const effectiveBudgets = { ...DEFAULT_BUDGETS, ...budgets };
  const violations = [];

  const schemaIssues = [];
  answers.forEach((answer, index) => {
    const result = validateAnswerSchema(answer, index);
    for (const issue of result.issues) schemaIssues.push(issue);
  });
  if (schemaIssues.length > 0) {
    violations.push({
      code: VIOLATION_CODES.schema,
      message: `${schemaIssues.length} schema issue(s) in ${answers.length} answer(s)`,
      issues: schemaIssues,
    });
  }

  let claims = 0;
  let factualClaims = 0;
  let citedFactualClaims = 0;
  let renderedCitations = 0;
  let verifiedCitations = 0;
  let unanswerableAnswers = 0;
  const usage = { searches: 0, tokens: 0, usd: 0 };

  for (const [index, answer] of answers.entries()) {
    if (!isPlainObject(answer)) continue;
    const isUnanswerable = answer.unanswerable === true;
    if (isUnanswerable) unanswerableAnswers += 1;

    if (isPlainObject(answer.usage)) {
      if (Number.isFinite(answer.usage.searches)) usage.searches += answer.usage.searches;
      if (Number.isFinite(answer.usage.tokens)) usage.tokens += answer.usage.tokens;
      if (Number.isFinite(answer.usage.usd)) usage.usd += answer.usage.usd;
    }

    if (!Array.isArray(answer.claims)) continue;
    const traceId = typeof answer.traceId === 'string' ? answer.traceId : '';
    for (const claim of answer.claims) {
      if (!isPlainObject(claim) || !Array.isArray(claim.citations)) continue;
      claims += 1;
      let claimHasVerifiedCitation = false;
      for (const citation of claim.citations) {
        if (!isPlainObject(citation)) continue;
        renderedCitations += 1;
        if (citationIsVerified(citation, traceIndex, traceId)) {
          verifiedCitations += 1;
          claimHasVerifiedCitation = true;
        }
      }
      if (!isUnanswerable) {
        factualClaims += 1;
        if (claimHasVerifiedCitation) citedFactualClaims += 1;
      }
    }

    if (isPlainObject(answer.usage)) {
      pushBudgetViolations(violations, VIOLATION_CODES.questionBudget, `question ${index + 1}`, answer.usage, {
        maxUsd: effectiveBudgets.maxUsdPerQuestion,
        maxSearches: effectiveBudgets.maxSearchesPerQuestion,
        maxTokens: effectiveBudgets.maxTokensPerQuestion,
      });
    }
  }

  pushBudgetViolations(violations, VIOLATION_CODES.runBudget, 'run total', usage, {
    maxUsd: effectiveBudgets.maxUsdTotal,
    maxSearches: effectiveBudgets.maxSearchesTotal,
    maxTokens: effectiveBudgets.maxTokensTotal,
  });

  const allUnanswerable = answers.length > 0 && unanswerableAnswers === answers.length;
  const precision = renderedCitations === 0
    ? (allUnanswerable ? 1 : 0)
    : verifiedCitations / renderedCitations;
  const coverage = factualClaims === 0
    ? (allUnanswerable ? 1 : 0)
    : citedFactualClaims / factualClaims;

  if (precision < GATE_THRESHOLDS.citationPrecision) {
    violations.push({
      code: VIOLATION_CODES.precision,
      message: `citation precision ${precision.toFixed(4)} is below ${GATE_THRESHOLDS.citationPrecision}`,
      actual: precision,
      limit: GATE_THRESHOLDS.citationPrecision,
    });
  }
  if (coverage < GATE_THRESHOLDS.claimCoverage) {
    violations.push({
      code: VIOLATION_CODES.coverage,
      message: `claim coverage ${coverage.toFixed(4)} is below ${GATE_THRESHOLDS.claimCoverage}`,
      actual: coverage,
      limit: GATE_THRESHOLDS.claimCoverage,
    });
  }

  const checkSet = new Set(violations.map((violation) => violation.code));
  return {
    ok: violations.length === 0,
    exitCode: violations.length === 0 ? 0 : 1,
    caseId,
    violations,
    metrics: {
      answers: answers.length,
      claims,
      factualClaims,
      citedFactualClaims,
      renderedCitations,
      verifiedCitations,
      unanswerableAnswers,
      precision,
      coverage,
      usage,
      budgets: effectiveBudgets,
    },
    checks: {
      schema: !checkSet.has(VIOLATION_CODES.schema),
      citationPrecision: !checkSet.has(VIOLATION_CODES.precision),
      claimCoverage: !checkSet.has(VIOLATION_CODES.coverage),
      budget: !checkSet.has(VIOLATION_CODES.questionBudget) && !checkSet.has(VIOLATION_CODES.runBudget),
    },
  };
}

export const CASE_ALIASES = Object.freeze({
  'budget-over': ['over_question_usd', 'over_run_usd'],
  'precision-low': ['low_citation_precision', 'unverified_fabricated_citation'],
  'coverage-low': ['low_claim_coverage'],
});

function selectCase(bundle, caseId) {
  const id = caseId ?? 'golden';
  if (id === 'golden') {
    return {
      id,
      expected: [],
      answers: (bundle.golden.cases ?? []).map((entry) => entry.answer),
    };
  }
  const negativeCases = bundle.budgetCases.cases ?? [];
  const ids = CASE_ALIASES[id] ?? [id];
  const matched = ids.map((wanted) => negativeCases.find((entry) => entry.id === wanted));
  const missing = ids.filter((wanted, index) => !matched[index]);
  if (missing.length > 0) {
    throw new Error(`Unknown case "${id}". Available: golden, ${negativeCases.map((entry) => entry.id).join(', ')}`);
  }
  return {
    id,
    expected: matched.flatMap((entry) => entry.expect ?? []),
    answers: matched.flatMap((entry) => entry.answers ?? []),
  };
}

/** Load the committed fixture bundle from a directory. */
export async function loadFixtureBundle(fixturesDir) {
  const directory = path.resolve(fixturesDir);
  const [traceText, goldenText, budgetText] = await Promise.all([
    readFile(path.join(directory, 'recorded-traces.jsonl'), 'utf8'),
    readFile(path.join(directory, 'golden-answers.json'), 'utf8'),
    readFile(path.join(directory, 'budget-cases.json'), 'utf8'),
  ]);
  const traces = traceText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line, index) => {
      try {
        return JSON.parse(line);
      } catch (error) {
        throw new Error(`recorded-traces.jsonl line ${index + 1} is not valid JSON: ${error.message}`);
      }
    });
  return {
    traces,
    golden: JSON.parse(goldenText),
    budgetCases: JSON.parse(budgetText),
  };
}

/**
 * Run the gate for one fixture case. Reads committed files only; no network.
 */
export async function runGate(fixturesDir, { caseId = 'golden' } = {}) {
  const bundle = await loadFixtureBundle(fixturesDir);
  const selected = selectCase(bundle, caseId);
  const budgets = bundle.budgetCases.budgets ?? DEFAULT_BUDGETS;
  const result = evaluateDataset({
    answers: selected.answers,
    traces: bundle.traces,
    budgets,
    caseId: selected.id,
  });
  return { ...result, expected: selected.expected };
}

function formatSummary(result) {
  const { metrics } = result;
  const lines = [
    `[search-evals] case=${result.caseId} answer(s)=${metrics.answers} claim(s)=${metrics.claims} factual=${metrics.factualClaims} unanswerable=${metrics.unanswerableAnswers}`,
    `[search-evals] citations rendered=${metrics.renderedCitations} verified=${metrics.verifiedCitations} precision=${metrics.precision.toFixed(4)} (min ${GATE_THRESHOLDS.citationPrecision})`,
    `[search-evals] coverage=${metrics.coverage.toFixed(4)} (min ${GATE_THRESHOLDS.claimCoverage})`,
    `[search-evals] usage usd=${metrics.usage.usd.toFixed(4)} searches=${metrics.usage.searches} tokens=${metrics.usage.tokens}`,
    `[search-evals] budgets usd/q=${metrics.budgets.maxUsdPerQuestion} searches/q=${metrics.budgets.maxSearchesPerQuestion} tokens/q=${metrics.budgets.maxTokensPerQuestion} usd/run=${metrics.budgets.maxUsdTotal} searches/run=${metrics.budgets.maxSearchesTotal} tokens/run=${metrics.budgets.maxTokensTotal}`,
  ];
  for (const violation of result.violations) {
    lines.push(`[search-evals] VIOLATION ${violation.code}: ${violation.message}`);
  }
  lines.push(`[search-evals] ${result.ok ? 'PASS' : 'FAIL'}`);
  return lines.join('\n');
}

function parseArgs(argv) {
  const options = { fixtures: 'test/fixtures/search-evals', caseId: 'golden', json: false, replay: false, help: false };
  const positional = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--fixtures') options.fixtures = argv[++index];
    else if (arg === '--case') options.caseId = argv[++index];
    else if (arg === '--json') options.json = true;
    else if (arg === '--replay') options.replay = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else positional.push(arg);
  }
  options.positional = positional;
  return options;
}

async function readReplayPrompt(options) {
  if (options.positional.length > 0) return options.positional.at(-1);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString('utf8');
}

async function replayAnswer(options) {
  const bundle = await loadFixtureBundle(options.fixtures);
  const prompt = (await readReplayPrompt(options)).trim();
  const cases = bundle.golden.cases ?? [];
  const exact = cases.find((entry) => entry.answer?.question === prompt);
  const partial = exact ?? cases.find((entry) => prompt.includes(entry.answer?.question ?? '\u0000'));
  if (partial) {
    process.stdout.write(`${JSON.stringify(partial.answer)}\n`);
    return 0;
  }
  throw new Error(`No committed golden recording for replay prompt: ${JSON.stringify(prompt)}`);
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write([
      'Usage: node tools/search-evals/gate.mjs --fixtures <dir> [--case <id>] [--json]',
      '       node tools/search-evals/gate.mjs --replay',
      '',
      'Cases: golden (default) or any id from budget-cases.json,',
      'plus aliases budget-over, precision-low and coverage-low.',
      '',
    ].join('\n'));
    return 0;
  }
  if (options.replay) return replayAnswer(options);

  const result = await runGate(options.fixtures, { caseId: options.caseId });
  if (options.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`${formatSummary(result)}\n`);
  return result.exitCode;
}

const entry = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (entry === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => { process.exitCode = code; })
    .catch((error) => {
      process.stderr.write(`[search-evals] fatal: ${error.message}\n`);
      process.exitCode = 2;
    });
}
