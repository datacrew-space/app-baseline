# app-baseline

The shared layer for application repos. `agent-baseline` holds what every agent needs and
`infra-baseline` holds the homelab layer; app-baseline holds what every app repo needs.

It is laid out like `agent-baseline`:

| Path | Holds |
|---|---|
| `.claude-plugin/` | The Claude Code plugin manifest. No skills yet. |
| `skills/`, `rules/` | Plugin content, only what is specific to building apps this way. |
| `scripts/`, `tests/` | Python 3.13 with uv: `ci_conformance.py` (does a checkout's CI match the scaffold), `instantiate_scaffold.py`, and their tests. |
| `scaffold/` | Files an app repo copies. `scaffold/app/` holds the CI callers and, for the node variant, a runnable Next.js starter; see [docs/adopting-ci.md](docs/adopting-ci.md). |
| `docs/` | How to adopt what the scaffolds give. |
| `packages/` | Installable code: `packages/design-tooling` (tokens to CSS, lint, propose, assets, capture, compare), `packages/ui-kit` (token-only React components), and `packages/browser-checks` (named checks in a real browser). |
| `.github/workflows/` | This repo's own CI: callers of `datacrew-space/ci-workflows`, pinned to one commit, and a `ci-ok` gate. |

## Boundaries

- **comfyui-server** keeps use-case-agnostic image work.
- **diesel** keeps what is specific to the agency's website building: its design systems, client records and its API.
- **agent-baseline** keeps what every agent needs. app-baseline may assume it is installed.
- **infra-baseline** keeps the homelab layer. app-baseline does not depend on it.
- **app-baseline** holds what any app repo needs, and names no client, product, person or host.

## Develop

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```

## CI

`.github/workflows/ci.yml` chooses a runner, calls the shared Python CI of `datacrew-space/ci-workflows` and ends in one
`ci-ok` gate job, the only check branch protection should require. `claude-code-review.yml` calls the
shared review loop and stays off until the repository variable `CLAUDE_REVIEW_ENABLED` is `true`.
The owner also sets the variables `INFISICAL_DOMAIN` and `INFISICAL_PROJECT_SLUG` and the secrets
`INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET`; see `docs/onboarding.md` in the `ci-workflows` repository.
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
