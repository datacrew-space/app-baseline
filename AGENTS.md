# AGENTS.md

app-baseline is the shared layer for application repos: scaffolds an app copies, installable design
tooling, and a small Claude Code plugin. It stacks on `agent-baseline` and does not depend on
`infra-baseline`.

## What belongs here, and what does not

- Here: CI callers for `ci-workflows` and a check that a repo's callers match, files an app repo copies
  (`scaffold/`), installable code (`packages/`), and skills specific to building apps this way.
- comfyui-server keeps use-case-agnostic image work. diesel keeps what is specific to the agency's website
  building (its design systems, client records, its API). `agent-baseline` and `infra-baseline` keep their own
  layers. Do not copy their content here. Existing design skills are used as they are.
- Name no client, product, person or host in prose, code or fixtures, so the repo can be made public later.
  The identity-provider host and project slug in the review caller are workflow config and are the one exception.
- Design tooling moves in from diesel only after its tickets have merged there. Until then diesel is the source.

## Rules for this repo

- CI is callers of `datacrew-space/ci-workflows` plus one `ci-ok` gate. Do not write workflow logic here that
  belongs in `ci-workflows`. Pin every `uses:` and every `tooling-ref` to the same 40-character commit and bump
  them together (`tests/test_ci_callers.py` enforces it).
- Python 3.13 with uv for scripts and tests. Raise specific exceptions, log through the project logger, add no
  function-local imports.
- `.pre-commit-config.yaml` starts from `ci-workflows/configs/python-pre-commit.yaml`; `ruff-base.toml` is a
  byte-identical copy of the upstream file. Do not edit it here.
- Keep line endings LF (`.gitattributes`). Never skip hooks.
- The review caller stays off until `CLAUDE_REVIEW_ENABLED` is set. Setting repository secrets and variables is
  a human step.

## Checks

```
uv sync
uv run pytest
uvx pre-commit run --all-files
```
