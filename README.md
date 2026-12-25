# app-baseline

The shared layer for application repos: what every app repo needs, and nothing specific to one product,
client or deployment. A general agent-instructions layer can be installed alongside it, but is optional.

Layout:

| Path | Holds |
|---|---|
| `.claude-plugin/` | The Claude Code plugin manifest. |
| `skills/`, `rules/` | Plugin content, only what is specific to building apps this way. |
| `scripts/`, `tests/` | Python 3.13 with uv: `ci_conformance.py` (does a checkout's CI match the scaffold), `instantiate_scaffold.py`, and their tests. |
| `scaffold/` | Files an app repo copies. `scaffold/app/` holds the CI callers and, for the node variant, a runnable Next.js starter; see [docs/adopting-ci.md](docs/adopting-ci.md). |
| `docs/` | How to adopt what the scaffolds give, and the house defaults in [docs/patterns/](docs/patterns/README.md). |
| `packages/` | Installable code: `packages/design-tooling` (tokens to CSS, lint, propose, capture, compare), `packages/ui-kit` (token-only React components), `packages/browser-checks` (named checks in a real browser), and `packages/entitlements` (entitlement contract v1: schemas, models, authority conformance harness). |
| `.github/workflows/` | This repo's own CI: callers of `datacrew-space/ci-workflows`, pinned to one commit, and a `ci-ok` gate. |

## Boundaries

- **Here:** what any app repo needs: CI callers and their conformance check, scaffolds an app copies,
  installable design and browser tooling, and skills for building apps this way. It names no client,
  product, person or host.
- **Not here:** anything specific to one product, client or deployment (design systems, client records,
  product APIs) stays in that product's own repository, and so do general agent instructions and
  infrastructure. A general agent-instructions layer is optional context; app-baseline does not depend on
  it or on any infrastructure layer.

## Develop

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```

## CI

`.github/workflows/ci.yml` chooses a runner, calls the shared Python CI of `datacrew-space/ci-workflows` and ends in one
`ci-ok` gate job, the only check branch protection should require. `claude-code-review.yml` calls the
shared review loop; in the scaffold it runs unless the repository variable `CI_CODE_REVIEWER_ENABLED` is `false`.
Set the variables `INFISICAL_DOMAIN` and `INFISICAL_PROJECT_SLUG` and the secrets
`INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET` before merging it; the `set-up-ci-flows` skill in the
`ci-workflows` repository walks through it.
Both pin `ci-workflows` to one commit, in `uses:` and in `tooling-ref`. Bump the two together in a
reviewed pull request. No workflow logic is written here that belongs in `ci-workflows`.
Runners follow one rule, decided by the shared `select-runner.yml` of `ci-workflows` (job `runner` in both workflow files):
self-hosted runners are used only when the repository is private, the run is a push, pull request or manual run,
the actor, the account that re-ran the job and the pull request author are all in `CI_TRUSTED_ACTORS`, and a pull request comes from a branch of the
same repository. Every other run, and every run while a variable is unset, uses GitHub-hosted `ubuntu-latest`.
The owner sets two repository variables: `CI_RUNS_ON` (a JSON label such as `["self-hosted","linux"]`) and
`CI_TRUSTED_ACTORS` (a JSON array of logins). Keep self-hosted runners off public repositories: a pull request
there can edit the workflow files and the selector with them. The `ci-ok` gate runs on `ubuntu-latest` and fails
unless the selector succeeded.

## Licence

MIT, see [LICENSE](LICENSE). The scaffold gives a new repository the same `LICENSE`, and a Node app also
keeps the licence files in its `vendor/` folders.
