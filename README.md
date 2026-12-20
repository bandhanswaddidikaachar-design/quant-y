# Quanty

Quanty is Quantrinity's standalone cited-answer and deep-research application.
It owns the consumer experience and a thin retrieval/orchestration adapter;
QuantSearch owns retrieval infrastructure, Quanti AI owns inference, and
QuantID owns identity.

## Status

Local onboarding foundation. No production-readiness claim is made. This
checkout has no runtime package dependencies and does not include a remote.

## Requirements

- Node.js 24
- A QuantSearch-compatible retrieval endpoint for live answers
- A Quanti AI `/v1` endpoint and server-side service token for synthesis

## Verify

```sh
npm test
npm run check
npm run build
```

The canonical adapter verification command is:

```sh
node --test services/search-adapter/tests/search-adapter.test.mjs
```

## Run locally

```sh
npm start
```

Open `http://127.0.0.1:4350`. Configuration is read from the environment:

| Variable | Purpose | Default |
| --- | --- | --- |
| `PORT` | Local HTTP port | `4350` |
| `QUANTSEARCH_URL` | QuantSearch service base URL | `http://127.0.0.1:4010` |
| `QUANTI_AI_TOKEN` | Server-only bearer token for Quanti AI | none |
| `LICENSED_SEARCH_URL` | Optional licensed retrieval fallback | none |
| `LICENSED_SEARCH_TOKEN` | Server-only fallback credential | none |
| `QUANTID_ISSUER` | QuantID OIDC issuer URL (discovery + JWKS) | `https://id.quantmail.in/oidc` |
| `QUANTID_CLIENT_ID` | Accepted JWT `aud` value(s), comma-separated (**required**; protected routes fail closed without it) | none |
| `QUANTID_ALLOWED_ALGS` | JWT algorithm allowlist intersected with IdP discovery | `ES256,RS256` |
| `QUANTID_CLOCK_TOLERANCE_SEC` | Allowed clock skew for `exp`/`nbf`/`iat` | `30` |
| `QUANTID_COOKIE_NAME` | Optional cookie fallback if the app sets a session cookie | none |
| `QUANTY_RL_SEARCH` | Per-user tokens per minute for `POST /api/search` | `20` |
| `QUANTY_RL_PLAN` | Per-user tokens per minute for `POST /api/research/plan` | `10` |
| `QUANTY_RL_ANSWER` | Per-user tokens per minute for `POST /api/answer` | `10` |
| `QUANTY_RL_WINDOW_SEC` | Rate-limit token-bucket window in seconds | `60` |
| `BIFROST_BASE_URL` | Internal Bifrost gateway base URL | `http://127.0.0.1:8080/v1` |
| `BIFROST_VIRTUAL_KEY` | Server-only Bifrost virtual key (also `QUANTI_AI_TOKEN` fallback) | none |

### API authentication & rate limiting

`POST /api/search`, `POST /api/research/plan`, and `POST /api/answer` require a valid
QuantID bearer JWT (`Authorization: Bearer <token>`). Verification uses OIDC discovery
at `${QUANTID_ISSUER}/.well-known/openid-configuration` and the discovered JWKS with
`node:crypto` (cached keys, `kid` rotation refresh, `iss`/`aud`/`exp`/`nbf`/`iat`
validation, algorithm allowlist). Identity comes only from verified claims (`sub`).
Raw `x-quant-*` identity headers are ignored. Missing/invalid tokens return
`401 {"error":"unauthorized"}`. Exceeding the per-user token bucket returns
`429 {"error":"rate_limited"}` with a `Retry-After` header. `GET /health`,
`GET /api/config`, and static web assets remain public.

The web shell renders no generated answer until a live service returns one.
Failures are shown explicitly; there is no canned answer or offline synthesis
fallback. Never expose service tokens through browser configuration.

## API

- `GET /health` — process health
- `GET /api/config` — public browser configuration only
- `POST /api/search` — provider-routed, provenance-verified retrieval
- `POST /api/research/plan` — Core/Mantle sub-query decomposition
- `POST /api/answer` — SSE answer with verified source cards and citation guard

Example retrieval request:

```json
{
  "query": "How does citation provenance work?",
  "focus": "docs",
  "tier": "mantle",
  "deepResearch": false
}
```

## Citation contract

Every source is normalized to `{ id, url, title, publisher, fetchedAt,
excerpt, hash }`. The hash is SHA-256 over the exact UTF-8 excerpt. A supplied
hash mismatch is rejected. Inline numeric citations must reference a retrieved
source, quoted text must occur verbatim in that source, numeric claims must be
present in the evidence, and cited claims must have lexical support. Invalid
markers are reported and stripped before browser rendering; strict consumers
can reject the complete answer instead.

Focus modes are `web`, `academic`, `news`, `finance`, `social`, `video`, and
`docs`. Deep Research requests are decomposed by Quanti AI into real
sub-queries, independently retrieved, provenance-checked, and synthesized.
No generated sub-query is accepted without schema and bounds validation.

## Repository boundary and operations

This repository must remain standalone and outside `quant-platform`. The
`quant-platform` reusable firewall is pinned by full commit in CI. Unit tests,
syntax checks, the local provenance/license guard, and a static build run as
separate CI steps.

Rollback for this foundation is `git revert <commit>` on a reviewed branch.
Staging persistence, backups, restore drills, deployment, live SSO evidence,
and device proof remain onboarding gates and are intentionally not claimed.
