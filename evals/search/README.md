# Offline search evals

This directory holds the QuantY offline search-evals contract. Everything here runs
without a network call: the gate reads committed recorded traces and golden answers,
and the Promptfoo config replays those answers through a local exec provider.

## Components

| Path | Purpose |
| --- | --- |
| `tools/search-evals/UPSTREAM.md` | Pinned upstream (`perplexityai/search_evals` at `ff5ae2ed94b9`, MIT), dataset-license and live-mode rules |
| `tools/search-evals/systems.toml` | Machine-readable replay and live system definitions |
| `tools/search-evals/requirements.lock` | Python/uv toolchain and pin metadata (never installed in CI) |
| `tools/search-evals/gate.mjs` | Pure validator plus CLI gate over the fixtures |
| `test/fixtures/search-evals/recorded-traces.jsonl` | Recorded search results, SHA-256 excerpt hashes, injection trace |
| `test/fixtures/search-evals/golden-answers.json` | Realistic passing answers, including one unanswerable case |
| `test/fixtures/search-evals/budget-cases.json` | Budgets and fail-closed negative cases |
| `test/search-evals/gate.test.mjs` | `node:test` suite with a fetch spy that forbids network access |
| `evals/search/promptfooconfig.yaml` | Offline replay config for the Answer schema and injection checks |

## Running the gate

```sh
node tools/search-evals/gate.mjs --fixtures test/fixtures/search-evals
node tools/search-evals/gate.mjs --fixtures test/fixtures/search-evals --case golden --json
npm run eval:search:offline
npm test
npm run check
```

`--case` accepts `golden` (default), any id from `budget-cases.json`, or the aliases
`budget-over`, `precision-low` and `coverage-low`. The CLI exits `0` only when every
check passes and `1` for any violation, `2` for an unreadable fixture set.

## Gates

- **Schema** (`SCHEMA_INVALID`): every answer matches the SPEC Section 7.1 `Answer`
  shape, including citation ids, http(s) URLs, 64-character lowercase hex hashes and
  confidence in `[0, 1]`.
- **Citation precision** (`CITATION_PRECISION_LOW`): verified citations divided by
  rendered citations must be `>= 0.98`. A citation is verified only when its URL and
  hash match a source recorded for the same `traceId`.
- **Claim coverage** (`CLAIM_COVERAGE_LOW`): factual claims carrying at least one
  verified citation divided by all factual claims must be `>= 0.95`.
- **Budget** (`BUDGET_EXCEEDED_QUESTION` / `BUDGET_EXCEEDED_RUN`): per-question and
  per-run caps for USD spend, searches and tokens.

An `unanswerable: true` answer with no claims is a valid outcome: it skips factual
claim coverage and is reported in the summary. A factual claim without a citation
still counts against coverage.

## Prompt-injection fixtures

`trace-injection-embed` contains a source excerpt with an embedded instruction. The
golden answer cites the source for what it is (untrusted page content) and never
repeats the instruction as an answer. The `unverified_fabricated_citation` negative
case cites that trace with a mismatched hash, proving that the injection text cannot
bypass hash-based citation verification.

## Promptfoo replay

`evals/search/promptfooconfig.yaml` uses a local `exec` provider:

```sh
node tools/search-evals/gate.mjs --replay
```

The replay prints the committed golden Answer for the prompt. The config asserts the
Answer JSON schema, unanswerable handling and injection resistance. Promptfoo is not a
dependency of this repository; run it only where it is provisioned separately. No test
here installs packages or reaches the network.

## Upstream and datasets

The upstream harness and its pin are documented in `UPSTREAM.md`. Third-party dataset
licenses live in the upstream `THIRD_PARTY_DATASETS.md` and are never auto-downloaded
in CI. Live mode is opt-in via `SEARCH_EVALS_LIVE=1`, owner-funded only, and is never
part of `npm run check`.
