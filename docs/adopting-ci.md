# Adopting the shared CI in an app repo

`scaffold/app/` holds the workflow files an app repo copies to call the shared workflows of
`datacrew-space/ci-workflows`, and `scripts/ci_conformance.py` tells you whether a checkout's callers still
match. Both read the pin from the files themselves; nothing here names a host, client or person.

## What the scaffold holds

| File | Calls | Kept when |
|---|---|---|
| `.github/workflows/claude-code-review.yml`, job `runner` | the shared runner selector (`select-runner.yml`), only when the review runs | always |
| `.github/workflows/claude-code-review.yml`, job `review` | the shared review loop, on unless `CI_CODE_REVIEWER_ENABLED` is `false` | always |
| `.github/workflows/claude-code-review.yml`, job `review-off-notice` | nothing: prints a warning on the pull request while `CI_CODE_REVIEWER_ENABLED` is `false` (not a failing check) | always |
| `.github/workflows/dispatch-ready-issues.yml` | the shared issue dispatcher: an agent builds each `ready-for-agent` issue and opens a draft PR. Off until `ISSUE_DISPATCH_ENABLED` is `true` | always |
| `.github/workflows/ready-when-green.yml` | the shared ready-when-green: marks a labelled draft PR ready once `ci-ok` is green. Off until `READY_WHEN_GREEN_ENABLED` is `true` | always |
| `.github/workflows/publish.yml` | the shared PyPI build and upload. The same file in every repository. Off until `PYPI_PUBLISH_ENABLED` is `true` | the repo has Python (uv) |
| `.agents/agents/ticket-implementer.md` | nothing: the dispatcher's agent prompt, with the repo's own test commands | always |
| `.github/workflows/ci.yml`, job `runner` | the shared runner selector (`select-runner.yml`) | always |
| `.github/workflows/ci.yml`, job `python` | the shared Python CI (`python-ci.yml`) | the repo has Python (uv) |
| `.github/workflows/ci.yml`, job `node` | nothing shared: a local `npm ci`, lint, test, build and browser-check job (Chrome is on the hosted image) | the repo has Node |
| `.github/workflows/ci.yml`, job `ci-ok` | nothing: the one gate that needs every other job, on the selector's runner (`ubuntu-latest` if the selector fails) | always |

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
   `ci-workflows` (the `python` job runs them); see `docs/python-ci.md` there. A Node repo needs `lint`, `test`,
   `build` and `check` scripts in `package.json` and a lockfile; the `--node` instance is the Next.js starter that has them (see below). Set `working-directory` in the `node` job if
   `package.json` is not at the root.
5. To use self-hosted runners, the owner sets the repository variables `CI_RUNS_ON` and
   `CI_TRUSTED_ACTORS` (see Runners below). Leave both unset to run everything on GitHub-hosted runners.
6. Check the result from this repository, against the repository's checkout:

   ```
   uv run python scripts/ci_conformance.py /path/to/your/checkout
   ```

   Exit 0 and `no drift` means it conforms. Exit 1 prints one `file: difference` line per difference. Exit 2
   means the path or a workflow file could not be used. The check reads files only: no network, no token.
7. Make `ci-ok` the one required status check of the repository.
8. Before copying `ready-when-green.yml`, read the repository's `AGENTS.md` for bans on the `pull_request_target`
   trigger or on the secrets it uses; the caller is meant to run from the default branch with a token. A library
   (public-bound, takes fork pull requests, or bans `pull_request_target`) instantiates with `--library`, see below.
9. Set the secrets and variables the review needs before merging: it is on by default, and the shared workflow
   fails early, naming what is missing, if they are not there. `skills/set-up-ci-flows` in `ci-workflows` walks through it.

## What the check requires

- Every workflow file the scaffold has exists (`ci.yml`, `claude-code-review.yml`).
- Every `uses:` of `ci-workflows` (job level or step level; owner and repository are compared without regard
  to case) and every `tooling-ref` is one and the same 40-character commit. A branch or tag is drift, and so
  are two different commits, and so is a `tooling-ref` that differs from the `uses:` of its own job. A commit that
  differs from the scaffold's is not drift: the check has no network and cannot tell newer from older, so a repo
  bumped by Renovate stays green. Staleness is reported elsewhere.
- Each caller passes the inputs this repo requires of it. Requiring `tooling-ref` is this repo's policy, so
  the tooling is pinned with the workflow (the shared Python workflow itself defaults it to empty). The inputs are
  `tooling-ref` and, for the review loop, `infisical-domain`, `infisical-project-slug` and the two
  `INFISICAL_CLIENT_*` secrets (named, or passed with `secrets: inherit`).
- `ci.yml` and `claude-code-review.yml` each have a job named `runner` that calls the shared `select-runner.yml`
  with `tooling-ref`, `trusted-runs-on: ${{ vars.CI_RUNS_ON }}` and
  `trusted-actors: ${{ vars.CI_TRUSTED_ACTORS || '[]' }}` exactly. A job of that name calling anything else is judged
  like any other job. The selector may also pass `select-runs-on: ${{ vars.CI_RUNS_ON }}`, the pool the selector job
  itself runs on (ci-workflows uses it only for a private repository); it is optional, so a repo without it is not drift.
- Every job that runs code, in any workflow file (only the `ci-ok` of `ci.yml` is exempt), takes its runner from the
  selector (`runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}` and `needs: runner`) or is plain `ubuntu-latest`.
  A job with `uses:` (shared, local or third-party reusable workflow) that has `with.runs-on` passes
  `${{ needs.runner.outputs.runs-on }}` and needs `runner`, or `'"ubuntu-latest"'`; `python-ci.yml` and
  `claude-code-review.yml` must pass it. `vars.CI_RUNS_ON` and a `self-hosted` label appear
  nowhere else in a workflow file; only the selector's `trusted-runs-on` and `select-runs-on` read the variable, and
  `select-runs-on` only as exactly `${{ vars.CI_RUNS_ON }}` on the selector job, never in a `runs-on`.
- `pr-title.yml` is optional (the scaffold carries it on the hosted `'"ubuntu-latest"'`). A repo that copied
  ci-workflows' example, which sets `runs-on` from `vars.CI_RUNS_ON`, must use the hosted label instead.
- `publish.yml` is optional. One that calls the shared PyPI build or upload must be the scaffold's file, in both
  profiles: triggers, permissions, environment, jobs and steps are compared, and no deviation is allowed. Only the pin
  and the inputs `python-version` and `working-directory` of `build` may differ. See Publishing to PyPI below.
- `ci.yml` has a `ci-ok` job that runs on `ubuntu-latest` or the selector's runner (a library only with the selector, see The library profile) with exactly `if: always()`, lists every other job in
  `needs` (so the selector too), and has a step that fails when the selector did not succeed or a needed job
  failed or was cancelled, over `needs.*.result`. There is no hand-kept result list, so a job added to `needs`
  is gated without a second edit. A job skipped on purpose does not fail the gate, but a skipped selector does.
  The step's condition is exactly `needs.runner.result != 'success' || contains(needs.*.result, 'failure') ||
  contains(needs.*.result, 'cancelled')`, it has no `continue-on-error`, and its `run` ends in `exit 1`.
- `claude-code-review.yml` has at least one job that calls the shared `claude-code-review.yml`, and each such job's
  `if` has a gate the status script can read: `vars.CI_CODE_REVIEWER_ENABLED != 'false'` (on unless `false`, the
  scaffold's) or `vars.CI_CODE_REVIEWER_ENABLED == 'true'` (off unless `true`, older adopters'). Anything else is drift.
- A workflow file that is empty or does not use `ci-workflows` is skipped. A file that is not YAML makes the
  check exit 2.

## Runners

Every run picks its runner with the shared `select-runner.yml` of `ci-workflows`, in the job `runner` of both
workflow files. Self-hosted runners are used only when the repository is private (or public or internal with `CI_RUNNER_GATE` set to `enforced`), the run is a push, pull request or manual run,
the actor, the account that re-ran the job and the pull request author are all in `CI_TRUSTED_ACTORS`, and a pull request comes from a branch of the
same repository. Every other run, and every run while a variable is unset, uses GitHub-hosted `ubuntu-latest`.
The owner sets two repository variables: `CI_RUNS_ON` (a JSON label such as `["self-hosted","linux"]`) and
`CI_TRUSTED_ACTORS` (a JSON array of logins). In a public repository a pull request can edit the
workflow files and the selector with them, so the runner itself must refuse untrusted accounts; the owner sets
`CI_RUNNER_GATE` to `enforced` only after testing each runner with `scripts/check_runner_gate.py` of ci-workflows.
The behaviour needs a ci-workflows pin that includes the runner gate. The `ci-ok` gate runs on the selector's
runner and fails unless the selector succeeded.
Every job except `ci-ok` needs `runner`. Your own jobs use `runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}`;
calls of shared workflows pass `runs-on: ${{ needs.runner.outputs.runs-on }}`. `docs/select-runner.md` of
`ci-workflows` has the full rule and its limits. Setting the variables is a human step.

## The four apps, in the order the owner does them

The scaffold only holds the callers. Creating the Apps, storing their keys and setting variables is the owner's
work, and the setup skills of `ci-workflows` walk through it: `skills/set-up-ci-flows` and
`skills/connect-secrets-manager` (both are in the `ci-workflows` repository). Do not copy
their steps here. The order, in plain words:

1. Create and install the GitHub Apps on the repository.
2. Put their keys in the secrets manager, then set the repository secrets and variables the callers read.
3. The review is on once its caller is merged (set `CI_CODE_REVIEWER_ENABLED` to `false` to turn it off). Turn
   ready-when-green on next (`READY_WHEN_GREEN_ENABLED`) and the dispatcher last; both stay off unless `true`.

The dispatcher spends money and opens pull requests. Leaving it off may be on purpose, and switching it on needs
the owner's yes.

With Infisical (what the scaffold callers use) the names are fixed, in the folder `/github`:
`IMPLEMENTER_APP_ID`, `IMPLEMENTER_APP_PRIVATE_KEY`, `READY_APP_ID` and `READY_APP_PRIVATE_KEY`. The agent
identity (`INFISICAL_AGENT_CLIENT_ID`/`_SECRET`) may read only `CLAUDE_CODE_OAUTH_TOKEN` (folder `/claude`); the
other identity (`INFISICAL_CLIENT_ID`/`_SECRET`) reads the App keys. The coordinates come from the repository
variables `INFISICAL_DOMAIN` and `INFISICAL_PROJECT_SLUG`, so the workflow files carry no host or slug. The review
caller lists `ci-implementer` and `ci-review-orchestrator` in `allowed-bots`, so their pull requests are reviewed.

## Is it switched on?

```
uv run python scripts/ci_apps_status.py OWNER/REPO
```

It uses `gh` (read only) and prints one line each for the review, the dispatcher and ready-when-green:
`ON`, `OFF: <what is missing>` (a secret or variable to add is named), `CALLER PRESENT, OFF` (the workflow is
there and its switch is off), `NO CALLER`, or `UNKNOWN: <why>` (a failed API call, or a gate in the caller that is
neither of the two forms above; never reported as missing). The script reads the gate from the caller file: a caller
with `!= 'false'` is on when the variable is unset, one with `== 'true'` is off when it is unset. It lists names only, never
values, and counts organization secrets and variables too. The old variable `CLAUDE_REVIEW_ENABLED` is accepted
and called the old name. Exit 0 means all three are on, 1 something is off or has no caller, 2 something is
unknown and nothing is off. A skipped review still counts as a pass in GitHub, so while the review is off a
pull request can merge unreviewed; the `review-off-notice` job puts a warning on each pull request to say so.
Secrets kept inside Infisical cannot be seen from GitHub and are not checked.

## Conformance of the new callers

`ci_conformance.py` checks the two new callers when they exist (off by default, the permissions the shared jobs
need, the secrets of their `secret-source`, a hosted `runs-on` that is not the selector, no checkout, the
`allowed-bots` of the review caller). A repo that adopted before they existed has none, and stays green: the check
only prints a `note:`. Add `--require-ci-apps` to make a missing caller an error (the `starter` job here does).

## Staying in sync with the scaffold

The scaffold is the source. `ci_conformance.py` compares a checkout's three CI app callers
(`claude-code-review.yml`, `dispatch-ready-issues.yml`, `ready-when-green.yml`) with it, as parsed YAML (not text):

- each job's `if` (the gate) and `needs`, the triggers (`on:`, with its events and their types), the names of the
  `with` inputs and the secrets (`secrets: inherit` passes any), and the values of `secret-source` and `ci-check`;
- a job or trigger that is missing, or one the scaffold does not have.

Not compared beyond the rules above: the runner, test and setup commands (`setup-command`, `extra-allowed-tools`
and the other optional inputs), the Infisical values read from variables, `tooling-ref` (it follows the pin) and the
list in `allowed-bots`. A caller that is missing is not drift unless `--require-ci-apps` is set.

### Re-syncing

1. Change the scaffold first (`scaffold/app/`, and `scaffold/library/` if the library variant changes too) and merge
   it here. Adopting repos never get a change before the scaffold has it.
2. Then one pull request per adopting repo: instantiate into an empty directory
   (`uv run python scripts/instantiate_scaffold.py /tmp/ci-instance --python`, plus `--node` or `--library` as the
   repo needs), copy over the callers, keep the repo's own commands and variables, and run the check on the result.
3. `uv run python scripts/ci_conformance.py /path/to/checkout` prints one difference per line, each with the
   `workflow`, `field` and `value` to use if the difference is meant to stay. Exit 0 is in sync, 1 is drift, 2 means a
   file could not be read. `--json` prints `{repo, status, error, drift: [{file, difference, field, value}], notes}`
   (status is `in-sync`, `drift` or `unreadable`) for a report; a file that could not be read is never reported as drift.

### The deviations file

A repo allows a difference in `.github/ci-app-deviations.yml`, a list. Each entry allows one exact difference:

```yaml
- workflow: claude-code-review.yml        # one of the three callers
  field: jobs.review.if                   # see below
  value: "${{ vars.CI_CODE_REVIEWER_ENABLED == 'true' && (...) }}"   # the repo's own value, as the check prints it
  reason: Opt-in review until the secrets are set.
```

`field` is `on.<event>`, `jobs.<job>` (the job as a whole: value `absent` or `present`), `jobs.<job>.if`,
`jobs.<job>.needs`, `jobs.<job>.with.<input>` or `jobs.<job>.secrets.<NAME>`. `value` is the repo's side: its
`if`, the rendered trigger for `on.<event>`, `absent` for something the repo lacks, `present`
for an extra job or secret. It is drift when an entry has an empty reason, a field or workflow that does not exist,
other keys, or no difference to allow any more (remove it when the repo catches up). A file that is not YAML makes the
check exit 2.

The file can never allow: turning the dispatcher or ready-when-green on by default (their `if` must keep
`vars.<NAME> == 'true'`), a `uses:` that calls another workflow, a `tooling-ref` that differs from the `uses:` pin, a ref that is not a 40-character commit, or `allowed-bots` with a wildcard.

### The Docker exemption

A file named in `DOCKER_FILES` of `scripts/ci_conformance.py` (today only `release-builder.yml`) builds a Docker
image. No runner in the CI pool has a Docker daemon, so its job names its own release runner
(`runs-on: [self-hosted, docker-release]`) instead of taking the selector's output, and the check requires exactly
that label on every job that runs there. That label is the only runner text the file may hold: `vars.CI_RUNS_ON`
anywhere else in it is still drift, and the same label in any other file is still drift. Add a file to `DOCKER_FILES`
only when it really builds an image, and name its runner in infra-bonker's `docs/ci-fleet.md` first.

### The library profile

A library (public-bound, takes fork pull requests, or bans `pull_request_target`) says so, and the check never infers
it: `instantiate_scaffold.py DEST --python --library` replaces `ci.yml`, `claude-code-review.yml` and
`ready-when-green.yml` with the files of `scaffold/library/` (no runner selector, no `pull_request_target`,
GitHub-hosted runners only) and writes `.github/ci-app-deviations.yml` with `profile: library` and no deviations. In
the file, the list of entries then sits under `deviations:`:

```yaml
profile: library
deviations: []
```

A repo with that profile is compared with the library files and conforms with no entry. It is drift when a library has
a `pull_request_target` trigger in any workflow, a job calling `select-runner.yml` (except as below), a job whose runner
is not a GitHub-hosted `ubuntu-*` label, or a `self-hosted` label or `CI_RUNS_ON` (outside the selector's inputs)
anywhere; no entry can allow these. Its `ci-ok` gate fails on `failure` or `cancelled` over `needs.*.result` (with no
selector there is no selector result to test).

**A public library with gated runners** may use the runner selector in `ci.yml`, so trusted accounts run on its own
machines. Add the job `runner` calling `select-runner.yml`, as in `examples/select-runner-caller.yml` of
`ci-workflows`; no entry in the deviations file is needed. That file then follows these rules:

- `runner` passes `tooling-ref`, `trusted-runs-on: ${{ vars.CI_RUNS_ON }}` and `trusted-actors`, which is either
  `${{ vars.CI_TRUSTED_ACTORS || '[]' }}` or a literal JSON list of logins;
- a job takes the selector's output (and needs `runner`) or a hosted `ubuntu-*` label;
- `ci-ok` runs on `ubuntu-latest` or the selector's runner, and fails when the selector did not succeed: either the
  app profile's one combined condition, or a step with `needs.runner.result != 'success'` beside the failure step.

The review, dispatcher and ready-when-green callers of a library stay hosted. The check is offline, so it cannot verify
what makes this safe: a pull request can edit `ci.yml`, so every self-hosted runner the repository can reach must
refuse untrusted accounts in its job-started hook before the owner sets `CI_RUNNER_GATE` to `enforced` (see Runners
above and `docs/select-runner.md` of `ci-workflows`). Pin a `ci-workflows` commit that has the runner gate for public
repositories. A repo without
the profile is an app, however its callers look: an app that drops `pull_request_target` from `ready-when-green.yml`
is drift. The ready-when-green of a library has no `pull_request_target`, so a label added after CI has finished waits
for the next CI run, or the workflow is started by hand. Per-repo inputs such as `python-version` of the dispatcher
are never drift.

## Publishing to PyPI

`publish.yml` is a copy of `examples/publish-pypi-caller.yml` of `ci-workflows`, where the build, the checks and the
upload live. A repository makes one choice: the variable `PYPI_PUBLISH_ENABLED`. While it is not `true`, every job is
skipped, so carrying the file without publishing is fine. The owner also creates the `pypi` environment and the PyPI
trusted publisher; `docs/publish-pypi.md` of `ci-workflows` has the steps in order. A check for one package, such as a
dependency it must never have, is a test in that repository.

## Bumping the pin

Choose a reviewed commit of `ci-workflows`, replace it in every `uses:` and `tooling-ref` of the repo's
workflow files in one pull request, and run the check. A repo may sit on a different commit from the scaffold's
(Renovate bumps it); what the check requires is that all its pins are one 40-character commit and each
`tooling-ref` equals the `uses:` of its own job. Update `scaffold/app/` and `scaffold/library/` in their own
pull request so new repos start from a current pin; they need not equal this repo's own callers.

## The node starter

`--node` also writes a runnable Next.js 16 app, not only the workflow: an npm-workspaces project with `packages/pages`
(the page, as a React package built only from `@datacrew-space/ui-kit`), `web` (the Next.js app that renders it),
`tokens.json` and the generated `web/app/tokens.css`, browser `checks/`, and a committed lockfile. Nothing from
app-baseline is published, so instantiating packs `ui-kit`, `browser-checks` and `design-tooling` with `npm pack`
into `vendor/<name>/` (needs npm; `ui-kit` gets an `npm ci` first when it has no `node_modules`), and the app depends
on `file:vendor/<name>`. `vendor/README.md` in the instance records the versions, the app-baseline commit and how to
refresh. The instance works with no edits:

```
uv run python scripts/instantiate_scaffold.py ../my-app --node
cd ../my-app && npm ci && npm run lint && npm test && npm run build && npm run check
```

A python-only instance has none of these files and needs no npm. This repository's `starter` job does exactly the
steps above on a fresh instance, then the conformance check.
