# QuantY search-evals upstream pin

Upstream project: `perplexityai/search_evals`
Upstream URL: https://github.com/perplexityai/search_evals
Pinned revision: `ff5ae2ed94b9`
Upstream license: MIT (the upstream repository ships its own `LICENSE`; this pin is
compatible with the QuantY MIT boundary).

## What is vendored here

Nothing is vendored and nothing is downloaded at build or CI time. `quant-y` stays a
zero-dependency Node 24 ESM repository. This directory only records the pin, the
license facts, the replay system definition and a requirements lock so the upstream
harness can be reproduced deliberately on a workstation. The committed JS fixtures in
`test/fixtures/search-evals/` are Quantrinity-authored recorded traces, not upstream
data.

## Dataset licensing

Upstream search-evals can reference third-party question/answer datasets. Their
licenses are listed in the upstream `THIRD_PARTY_DATASETS.md` and are separate from
the MIT harness license. QuantY CI never auto-downloads those datasets. Any deliberate
dataset fetch is a manual, owner-run step with its own license review; the offline gate
in `tools/search-evals/gate.mjs` and `npm run check` only read committed fixtures.

## Toolchain notes

- Python: 3.11 or 3.12 (`requires-python >=3.11,<3.13` upstream). Python 3.13 and the
  free-threaded build are not validated for this pin.
- uv: 0.5.x or newer. The upstream workflow uses `uv sync --frozen` then
  `uv run python -m search_evals list`.
- The upstream harness is a Python package; it is never added to `package.json` and is
  never installed by `npm ci`.

## Exact upstream command

```sh
uv run python -m search_evals list
```

Run it from a checkout of the pinned revision, for example:

```sh
git clone https://github.com/perplexityai/search_evals
cd search_evals
git checkout ff5ae2ed94b9
uv run python -m search_evals list
```

## System targets

Replay (default, offline): `http://127.0.0.1:8787/v1`
Production QuantY inference boundary: `https://ai.quantrinity.in/v1`

Neither target carries vendor model credentials. QuantY routes inference through its
own boundary; see `systems.toml` for the machine-readable definition.

## Live-mode opt-in rule

Live evaluation is opt-in only:

- The environment variable `SEARCH_EVALS_LIVE=1` must be set explicitly by the owner.
- Live runs are owner-funded and never run on shared CI runners.
- Live mode is never part of `npm run check`, `npm run test` or the default CI job.
- Without `SEARCH_EVALS_LIVE=1` the harness must use the local replay stub and the
  committed recorded traces.
