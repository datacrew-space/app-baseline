# AGENTS.md

app-baseline is the shared layer for application repos: scaffolds an app copies, installable design
tooling, and a small Claude Code plugin. It works best with a general agent-instructions layer installed
alongside it and does not depend on any infrastructure layer.

## What belongs here, and what does not

- Here: CI callers for `ci-workflows` and a check that a repo's callers match, files an app repo copies
  (`scaffold/`), installable code (`packages/`), and skills specific to building apps this way.
- Content specific to one product, client or deployment stays in that product's own repository, and
  general agent or infrastructure instructions stay in their own layers. Do not copy their content here.
  Existing design skills are used as they are.
- Name no client, product, person or host in prose, code or fixtures, so the repo stays safe to publish.

## Patterns

The house defaults (stack, auth, logging, folders, skills, idea to delivery) are in
[docs/patterns/README.md](docs/patterns/README.md). Follow them; depart only with an ADR in the app's repo.

## Rules for this repo

- Parent repo: `datacrew-space/ci-workflows`. Read its [`AGENTS.md`](https://github.com/datacrew-space/ci-workflows/blob/main/AGENTS.md)
  before setting up or changing CI, CI agents or tickets.
- To start an app from this repo, follow [`skills/start-app/SKILL.md`](skills/start-app/SKILL.md).
- CI is callers of `datacrew-space/ci-workflows` plus one `ci-ok` gate. Do not write workflow logic here that
  belongs in `ci-workflows`. Pin every `uses:` and every `tooling-ref` to the same 40-character commit and bump
  them together (`scripts/ci_conformance.py` enforces it, and `tests/test_ci_callers.py` runs it on this repo).
  `scaffold/app/` and `scaffold/library/` are bumped in their own pull request; a repo's pin need not equal theirs.
- Python 3.13 with uv for scripts and tests. Raise specific exceptions, log through the project logger, add no
  function-local imports.
- `.pre-commit-config.yaml` starts from `ci-workflows/configs/python-pre-commit.yaml`; `ruff-base.toml` is a
  byte-identical copy of the upstream file. Do not edit it here.
- Keep line endings LF (`.gitattributes`). Never skip hooks.
- The scaffold's review caller is on by default: it runs unless the repository variable `CI_CODE_REVIEWER_ENABLED`
  is `false`, and the shared workflow fails early, naming what is missing, when its secrets or Infisical coordinates
  are not set. The dispatcher, ready-when-green and publish callers stay off unless their variable is `true`;
  `publish.yml` is the same file in every repository, and the conformance check allows no edit to it. Setting
  repository secrets and variables is a human step: the owner sets the repository variables `INFISICAL_DOMAIN` and
  `INFISICAL_PROJECT_SLUG` and the secrets `INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET`, as walked through in
  `skills/set-up-ci-flows` of the `ci-workflows` repository. No workflow holds a literal host or slug. This repo's
  own review caller is still opt-in (`== 'true'`); the status script and conformance check read the gate from the
  caller file, so both styles work.
- One exemption to the runner rule: a file listed in `DOCKER_FILES` of `scripts/ci_conformance.py` (today only
  `release-builder.yml`) builds a Docker image, and only a self-hosted runner with a Docker daemon can. Its job names
  its own label (`docker-release`) instead of taking the selector's output, and that label is the only runner text the
  check lets it hold — `vars.CI_RUNS_ON` anywhere else in the file is still drift.

## Checks

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```
