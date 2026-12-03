# Adopting the shared CI in an app repo

`scaffold/app/` holds the workflow files an app repo copies to call the shared workflows of
`datacrew-space/ci-workflows`, and `scripts/ci_conformance.py` tells you whether a checkout's callers still
match. Both read the pin from the files themselves; nothing here names a host, client or person.

## What the scaffold holds

| File | Calls | Kept when |
|---|---|---|
| `.github/workflows/claude-code-review.yml` | the shared review loop, off until `CLAUDE_REVIEW_ENABLED` is `true` | always |
| `.github/workflows/ci.yml`, job `python` | the shared Python CI (`python-ci.yml`) | the repo has Python (uv) |
| `.github/workflows/ci.yml`, job `node` | nothing shared: a local `npm ci`, `npm run lint`, `npm test` job | the repo has Node |
| `.github/workflows/ci.yml`, job `ci-ok` | nothing: the one gate that needs every other job | always |

Every `uses:` of `ci-workflows` and every `tooling-ref` carries the same 40-character commit. The pin is
not moved when you instantiate; bump it later in one reviewed change that edits all of them together.

## Steps

1. Pick the variants: `--python` for a uv project, `--node` for a Node project, or both.
2. Instantiate into a new or empty directory, then copy the result into your checkout (the scaffold never
   overwrites, so it refuses a directory that already holds files):

   ```
   uv run python scripts/instantiate_scaffold.py /tmp/ci-instance --python --node
   ```

   Only the blocks between `# scaffold:begin:<variant>` and `# scaffold:end:<variant>` of the chosen
   variants are kept, and the marker lines are removed.
3. Copy `.github/workflows/` from the instance into the repository.
4. A Python repo also needs the pre-commit and ruff files from `examples/python-uv-repo/` of
   `ci-workflows` (the `python` job runs them); see `docs/python-ci.md` there. A Node repo needs `lint` and
   `test` scripts in `package.json` and a lockfile. Set `working-directory` in the `node` job if
   `package.json` is not at the root.
5. Set the repository variable `CI_RUNS_ON` (JSON) only if the repo cannot use GitHub-hosted runners.
6. Check the result from this repository, against the repository's checkout:

   ```
   uv run python scripts/ci_conformance.py /path/to/your/checkout
   ```

   Exit 0 and `no drift` means it conforms. Exit 1 prints one `file: difference` line per difference. Exit 2
   means the path or a workflow file could not be used. The check reads files only: no network, no token.
7. Make `ci-ok` the one required status check of the repository.

## What the check requires

- Every workflow file the scaffold has exists (`ci.yml`, `claude-code-review.yml`).
- Every `uses:` of `ci-workflows` (job level or step level; owner and repository are compared without regard
  to case) and every `tooling-ref` is one and the same 40-character commit. A branch or tag is drift, and so
  are two different commits. The check enforces one consistent pin within the repo. It does not compare that
  commit with the scaffold's, so a repo consistently on an older commit conforms; bump it as described below.
- Each caller passes the inputs this repo requires of it. Requiring `tooling-ref` is this repo's policy, so
  the tooling is pinned with the workflow (the shared Python workflow itself defaults it to empty). The inputs are
  `tooling-ref` and, for the review loop, `infisical-domain`, `infisical-project-slug` and the two
  `INFISICAL_CLIENT_*` secrets (named, or passed with `secrets: inherit`).
- `ci.yml` has a `ci-ok` job that runs exactly `if: always()`, lists every other job in `needs`, and has a step
  that fails on `failure` and `cancelled` results over `needs.*.result`. There is no hand-kept result list, so
  a job added to `needs` is gated without a second edit. A skipped job does not fail the gate.
  The step's condition is exactly `contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')`,
  it has no `continue-on-error`, and its `run` ends in `exit 1`.
- `claude-code-review.yml` has at least one job that calls the shared `claude-code-review.yml`.
- A workflow file that is empty or does not use `ci-workflows` is skipped. A file that is not YAML makes the
  check exit 2.

## Where this differs from the ci-workflows onboarding

`docs/onboarding.md` of `ci-workflows` has its wizard write the Infisical URL and project slug into the
caller as literals. The scaffold does not: it reads them from repository variables, so the workflow files
carry no host or slug and stay identical across repos. Set both variables before turning the review on:

- `INFISICAL_DOMAIN`
- `INFISICAL_PROJECT_SLUG`

If you run the wizard, replace the two literals it writes with `${{ vars.INFISICAL_DOMAIN }}` and
`${{ vars.INFISICAL_PROJECT_SLUG }}` before committing.

## Manual steps that stay with the owner

The scaffold and the check do not do these, and an agent does not set secrets or variables. Follow
`docs/onboarding.md` in the `ci-workflows` repository for them:

- Create and install the GitHub Apps on the repository.
- Set the repository secrets `INFISICAL_CLIENT_ID` and `INFISICAL_CLIENT_SECRET`.
- Set the repository variables `INFISICAL_DOMAIN` and `INFISICAL_PROJECT_SLUG`.
- Set the repository variable `CLAUDE_REVIEW_ENABLED` to `true`, last, once the secrets exist.

## Bumping the pin

Choose a reviewed commit of `ci-workflows`, replace it in every `uses:` and `tooling-ref` of the repo's
workflow files in one pull request, run the check, and update `scaffold/app/` here in the same way so new
repos start from the current pin.
