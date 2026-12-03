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

## Upstream

This repo builds on `datacrew-space/ci-workflows` and `agent-baseline`. Downstream: `crew-blog` builds on this repo, and `homestead` builds on crew-blog. The chain is declared in `.agents/upstream.yaml`.

Before you add a primitive (a store, queue, player, auth path, CI job) or define a term, search upstream: read `.agents/upstream.yaml`, then the files it lists in each upstream repo (the `find-upstream` skill walks the chain). Use an upstream term as written; do not redefine it. If upstream already has the primitive, reuse it. If it lacks something every downstream will need, propose it upstream rather than building a local copy. A ticket or PR that adds a primitive says `Upstream checked:` and names what it searched and found.

## Patterns

The house defaults (stack, auth, logging, folders, skills, idea to delivery) are in
[docs/patterns/README.md](docs/patterns/README.md). Follow them; depart only with an ADR in the app's repo.

## Rules for this repo

- `ci-workflows` is the base this repo builds on. Its
  [`set-up-ci-flows`](https://github.com/datacrew-space/ci-workflows/blob/main/skills/set-up-ci-flows/SKILL.md)
  skill is the single list of what a repository adopts; follow it before adding CI agents or ticket setup.
- CI is callers of `datacrew-space/ci-workflows` plus one `ci-ok` gate. Do not write workflow logic here that
  belongs in `ci-workflows`. Pin every `uses:` and every `tooling-ref` to the same 40-character commit and bump
  them together (`scripts/ci_conformance.py` enforces it, and `tests/test_ci_callers.py` runs it on this repo).
  `scaffold/app/` carries the same pin; bump it with the repo's own callers.
- Python 3.13 with uv for scripts and tests. Raise specific exceptions, log through the project logger, add no
  function-local imports.
- `.pre-commit-config.yaml` starts from `ci-workflows/configs/python-pre-commit.yaml`; `ruff-base.toml` is a
  byte-identical copy of the upstream file. Do not edit it here.
- Keep line endings LF (`.gitattributes`). Never skip hooks.
- The scaffold's review caller is on by default: it runs unless the repository variable `CI_CODE_REVIEWER_ENABLED`
  is `false`, and the shared workflow fails early, naming what is missing, when its secrets or Infisical coordinates
  are not set. The dispatcher and ready-when-green callers stay off unless their variable is `true`. Setting
  repository secrets and variables is a human step: the owner sets the repository variables `INFISICAL_DOMAIN` and
  `INFISICAL_PROJECT_SLUG` and the secrets `INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET`, as walked through in
  `skills/set-up-ci-flows` of the `ci-workflows` repository. No workflow holds a literal host or slug. This repo's
  own review caller is still opt-in (`== 'true'`); the status script and conformance check read the gate from the
  caller file, so both styles work.

## Checks

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```
