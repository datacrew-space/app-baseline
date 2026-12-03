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

- CI is callers of `datacrew-space/ci-workflows` plus one `ci-ok` gate. Do not write workflow logic here that
  belongs in `ci-workflows`. Pin every `uses:` and every `tooling-ref` to the same 40-character commit and bump
  them together (`scripts/ci_conformance.py` enforces it, and `tests/test_ci_callers.py` runs it on this repo).
  `scaffold/app/` carries the same pin; bump it with the repo's own callers.
- Python 3.13 with uv for scripts and tests. Raise specific exceptions, log through the project logger, add no
  function-local imports.
- `.pre-commit-config.yaml` starts from `ci-workflows/configs/python-pre-commit.yaml`; `ruff-base.toml` is a
  byte-identical copy of the upstream file. Do not edit it here.
- Keep line endings LF (`.gitattributes`). Never skip hooks.
- The review caller stays off until `CI_CODE_REVIEWER_ENABLED` is set. Setting repository secrets and variables is
  a human step: the owner sets the repository variables `INFISICAL_DOMAIN`, `INFISICAL_PROJECT_SLUG` and
  `CI_CODE_REVIEWER_ENABLED` and the secrets `INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET`, as described in
  `docs/onboarding.md` of the `ci-workflows` repository. No workflow holds a literal host or slug.

## Checks

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```
