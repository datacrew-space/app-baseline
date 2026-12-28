"""Report where a checkout's CI callers differ from `scaffold/app/`.

`check(repo_path)` reads files only and returns one `Drift(file, difference)` per difference; an empty
list means the callers conform. What it requires, compared with the scaffold:

- every workflow file the scaffold has exists under `.github/workflows/`;
- every job-level and step-level `uses:` of `datacrew-space/ci-workflows` (owner and repository compared
  without regard to case) and every `tooling-ref` in the checkout names one and the same 40-character commit
  (a branch, tag or short SHA is drift, and so are two different commits, and a `tooling-ref` that differs from
  the `uses:` of its own job). Which commit it is is not checked: the check has no network, so it cannot tell
  newer from older, and a commit other than the scaffold's is not drift;
- each caller job passes the inputs this repo requires of it (see REQUIRED_INPUTS), and the review caller
  passes both Infisical secrets, by name or with `secrets: inherit`;
- `ci.yml` and `claude-code-review.yml` each have a job named `runner` that calls the shared
  `select-runner.yml` with `tooling-ref`, `trusted-runs-on: ${{ vars.CI_RUNS_ON }}` and
  `trusted-actors: ${{ vars.CI_TRUSTED_ACTORS || '[]' }}` exactly (a job of that name that calls anything else is
  an ordinary job). It may also pass `select-runs-on: ${{ vars.CI_RUNS_ON }}`, the pool the selector job itself runs on;
- every job that runs code (any file except the `ci-ok` of `ci.yml`) takes its runner from that selector
  (`runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}` and `needs: runner`) or is plain `ubuntu-latest`.
  A job with `uses:` (shared, local or third-party) that has `with.runs-on` passes
  `${{ needs.runner.outputs.runs-on }}` (and needs `runner`) or `'"ubuntu-latest"'`; `python-ci.yml` and
  `claude-code-review.yml` of ci-workflows must pass it. `vars.CI_RUNS_ON` and a `self-hosted` label appear
  nowhere else in a workflow file (only as the selector's `trusted-runs-on` and `select-runs-on`, never in a `runs-on`);
- `ci.yml` has a `ci-ok` job that runs on `ubuntu-latest` or the selector's runner (the app profile; a library stays hosted) with exactly `if: always()`, needs every other job
  (so the selector too), and has a step that fails when the selector did not succeed or a needed job failed or
  was cancelled, over `needs.*.result`, so no hand-kept result list can fall behind `needs`. That step's
  condition is exactly `needs.runner.result != 'success' || contains(needs.*.result, 'failure') ||
  contains(needs.*.result, 'cancelled')`, it has no `continue-on-error`, and its `run` ends in `exit 1`;
- `publish.yml` is optional; one that calls the shared PyPI build or upload is the scaffold's file in both profiles.
  Only the pin and the `build` inputs `python-version` and `working-directory` may differ, and no deviation is allowed;
- `claude-code-review.yml` has at least one job that calls the shared `claude-code-review.yml`, and each such job's
  `if` carries a gate the status script can read: `vars.CI_CODE_REVIEWER_ENABLED != 'false'` (on unless set to
  `false`, the scaffold's) or `vars.CI_CODE_REVIEWER_ENABLED == 'true'` (off unless set to `true`, older adopters');
  anything else is drift, because the status script could not tell whether the reviewer is on;
- the two optional CI-app callers, `dispatch-ready-issues.yml` and `ready-when-green.yml`, are checked when they
  exist: every job calls the matching shared workflow, is off unless `vars.ISSUE_DISPATCH_ENABLED` /
  `vars.READY_WHEN_GREEN_ENABLED` is `'true'`, grants the permissions the shared jobs need, passes `tooling-ref`
  and the secrets of its `secret-source` (Infisical needs `infisical-domain` and `infisical-project-slug` too), runs
  on a hosted `runs-on` that is NOT the selector's answer, and never checks out pull request code. The ready caller
  also triggers on `workflow_run` of the workflow named in `ci.yml`. The review caller then lists the bots of the
  Apps in `allowed-bots` (`ci-implementer` for the dispatcher, `ci-review-orchestrator` for ready-when-green).
  A missing caller is NOT drift unless `require_apps` (`--require-ci-apps`) is set: repos that adopted before the
  callers existed stay green, and `notes()` lists what is missing;
- a `review-off-notice` job in `claude-code-review.yml`, if present, runs on a hosted `ubuntu-<version>` label, has
  `permissions: {}`, calls nothing and checks nothing out.

- `pr-title.yml` is optional: a repo without it is not drift. When present it is checked like any caller, so its
  `title` job passes the hosted `'"ubuntu-latest"'` (or the selector's output when the file has a `runner` job) and
  names neither `CI_RUNS_ON` nor a self-hosted label in `runs-on`;
- the three CI app callers (`claude-code-review.yml`, `dispatch-ready-issues.yml`, `ready-when-green.yml`) are also
  compared, as parsed YAML, with the scaffold's: each job's `if`
  and `needs`, the triggers, the `with` inputs (names; the values of `secret-source` and `ci-check`) and the secret
  names. Values meant to vary per repo (runner, commands, Infisical values, `tooling-ref`, `allowed-bots`) are not
  compared beyond the rules above. `ready-when-green.yml` without `pull_request_target` is compared with the
  library files, `scaffold/library/`, when the repo states `profile: library` in its deviations file (never inferred).
  A repo states an allowed difference in `.github/ci-app-deviations.yml`
  (see `docs/adopting-ci.md`); an entry without a reason, with an unknown field, or that matches no difference is
  drift, and some differences can never be allowed (see `_never_allowed`).

A repo that states `profile: library` is hosted-only (no selector, every job on a GitHub-hosted `ubuntu-*`
label), with one exception for a public repo whose runners refuse untrusted accounts: its `ci.yml` may have the
`runner` selector job. That file then follows the selector rules above (the job may also take any hosted label),
`trusted-actors` may be a literal JSON list of logins, and `ci-ok` fails on an unsuccessful selector either in the
one combined condition or in a step of its own beside the failure step. The check is offline: it cannot see
`CI_RUNNER_GATE` or a runner's hook.

A workflow file that is empty or has no `uses:` of ci-workflows is skipped; one that is not YAML raises.
Exit codes of the command: 0 in sync, 1 drift, 2 could not read. `--json` prints the result as JSON.
"""

import argparse
import copy
import json
import re
import sys
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

import yaml

SCAFFOLD_DIR = Path(__file__).resolve().parents[1] / "scaffold" / "app"
WORKFLOWS = Path(".github") / "workflows"
GATE_FILE = "ci.yml"
GATE_JOB = "ci-ok"
USES = re.compile(r"^datacrew-space/ci-workflows/(\S+?)@(\S+)$", re.IGNORECASE)
WORKFLOW_PATH = ".github/workflows/"
INHERIT = "inherit"  # the value of `secrets:` that passes every secret of the caller
ALWAYS = re.compile(r"^(?:\$\{\{\s*always\(\)\s*\}\}|always\(\))$")
SELECTOR_JOB = "runner"
SELECTOR_TARGET = "select-runner.yml"
SELECTOR_FILES = ("ci.yml", "claude-code-review.yml")
SELECTOR_INPUTS = ("tooling-ref", "trusted-runs-on", "trusted-actors")
SELECT_RUNS_ON = "${{ vars.CI_RUNS_ON }}"  # the one value the selector's own `select-runs-on` may take
SELECTOR_VALUES = {
    "trusted-runs-on": "${{ vars.CI_RUNS_ON }}",
    "trusted-actors": "${{ vars.CI_TRUSTED_ACTORS || '[]' }}",
}
RUNS_ON_TARGETS = ("python-ci.yml", "claude-code-review.yml")  # shared workflows that must pass `runs-on`
HOSTED_JSON = '"ubuntu-latest"'  # the same, as the JSON a `runs-on` input takes
SELECTED_OWN = "${{ fromJSON(needs.runner.outputs.runs-on) }}"
SELECTED_SHARED = "${{ needs.runner.outputs.runs-on }}"
HOSTED = "ubuntu-latest"
SELECTED_GATE = (
    "${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}"  # app profile: the gate follows the selector
)
DIRECT_RUNNER = re.compile(r"CI_RUNS_ON|self-hosted", re.IGNORECASE)
GATE_CONDITION = (
    "needs.runner.result != 'success' || contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')"
)
GATE_CONDITIONS = (GATE_CONDITION, "${{ " + GATE_CONDITION + " }}")
REQUIRED_CALLS = {"claude-code-review.yml": "claude-code-review.yml"}  # file -> shared workflow a job must call
SHA = re.compile(r"[0-9a-f]{40}")
REQUIRED_INPUTS = {
    "python-ci.yml": ("tooling-ref",),
    "claude-code-review.yml": ("tooling-ref", "infisical-domain", "infisical-project-slug"),
}
REQUIRED_SECRETS = {"claude-code-review.yml": ("INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET")}

# The optional CI-app callers: file -> what its job must be. They are opt-in, see `check(require_apps=...)`.
DISPATCH_FILE = "dispatch-ready-issues.yml"
READY_FILE = "ready-when-green.yml"
APP_CALLERS = (DISPATCH_FILE, READY_FILE)
PUBLISH_FILE = "publish.yml"
PUBLISH_TARGETS = ("python-package.yml", "actions/publish-pypi")  # the shared build and upload it calls
# A file that builds a Docker image: only a self-hosted runner with a Docker daemon can, and no selector
# pool has one, so its job names its own label instead of taking the selector's output. See
# jaewilson07/greenhouse `.github/workflows/release-builder.yml` and infra-bonker `docs/ci-fleet.md`.
DOCKER_FILES = ("release-builder.yml",)
DOCKER_LABEL = "docker-release"
PUBLISH_FREE_INPUTS = ("python-version", "working-directory")  # the repo's own, on its `build` job
OPTIONAL_CALLERS = (
    "pr-title.yml",
    PUBLISH_FILE,
)  # in the scaffold, but a repo without it is not drift; checked like any caller
APP_ENABLE_VARIABLE = {DISPATCH_FILE: "ISSUE_DISPATCH_ENABLED", READY_FILE: "READY_WHEN_GREEN_ENABLED"}
APP_PERMISSIONS = {
    DISPATCH_FILE: {
        "contents": "read",
        "issues": "write",
        "pull-requests": "read",
        "checks": "read",
        "actions": "read",
        "statuses": "read",
    },
    READY_FILE: {"contents": "read"},
}
APP_SECRETS = {
    (DISPATCH_FILE, "github"): ("CLAUDE_CODE_OAUTH_TOKEN", "IMPLEMENTER_APP_ID", "IMPLEMENTER_APP_PRIVATE_KEY"),
    (DISPATCH_FILE, "infisical"): (
        "INFISICAL_AGENT_CLIENT_ID",
        "INFISICAL_AGENT_CLIENT_SECRET",
        "INFISICAL_CLIENT_ID",
        "INFISICAL_CLIENT_SECRET",
    ),
    (READY_FILE, "github"): ("READY_APP_ID", "READY_APP_PRIVATE_KEY"),
    (READY_FILE, "infisical"): ("INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"),
}
APP_BOT = {DISPATCH_FILE: "ci-implementer", READY_FILE: "ci-review-orchestrator"}
HOSTED_PINNED_JSON = re.compile(r'"ubuntu-(?:latest|\d\d\.\d\d)"')  # the JSON a `runs-on` input takes
HOSTED_PINNED = re.compile(r"ubuntu-(?:latest|\d\d\.\d\d)")
REVIEW_FILE = "claude-code-review.yml"
COMPARED_FILES = (REVIEW_FILE, DISPATCH_FILE, READY_FILE)
DEVIATIONS = Path(".github") / "ci-app-deviations.yml"
LIBRARY_SCAFFOLD = "library"  # beside the app scaffold: variants of single callers, chosen with `--library`
ABSENT = "absent"
PRESENT = "present"
# Inputs a repo may set that the scaffold only shows in a comment (or per variant): never required, never extra.
OPTIONAL_INPUTS = frozenset(
    {
        "select-runs-on",  # the selector job's own pool, see _check_no_direct_runner
        "responder-bot-login",
        "responder-bot-id",
        "base-branch",
        "protected-paths-extra",
        "reviewer-agent",
        "responder-agent",
        "push-runs-on",
        "setup-command",
        "extra-allowed-tools",
        "uv-version",
        "agent-prompt",
        "owner-handle",
        "dispatch-limit",
        "python-version",
    }
)
# Inputs that must be present but whose value is the repo's own (pin and runner have their own rules).
VALUE_FREE_INPUTS = frozenset({"tooling-ref", "runs-on", "infisical-domain", "infisical-project-slug", "allowed-bots"})
FIELD = re.compile(r"pin|on\.[\w-]+|jobs\.[\w-]+(?:\.(?:if|needs)|\.with\.[\w-]+|\.secrets\.\w+)?")
DEVIATION_KEYS = frozenset({"workflow", "field", "value", "reason"})
PROFILES = ("app", "library")  # `library`: no pull_request_target, hosted runners (ci.yml alone may use the selector)
PROFILE_KEYS = frozenset({"profile", "deviations"})
LIBRARY_GATE_CONDITION = "contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')"
LIBRARY_GATE_CONDITIONS = (LIBRARY_GATE_CONDITION, "${{ " + LIBRARY_GATE_CONDITION + " }}")
SELECTOR_FAILED_CONDITION = "needs.runner.result != 'success'"  # a gated library may give it a step of its own
SELECTOR_FAILED_CONDITIONS = (SELECTOR_FAILED_CONDITION, "${{ " + SELECTOR_FAILED_CONDITION + " }}")
LOGIN = re.compile(r"[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\[bot\])?")
REVIEW_GATE = re.compile(r"\bvars\.CI_CODE_REVIEWER_ENABLED\s*(?:!=\s*'false'|==\s*'true')")
NOTICE_JOB = "review-off-notice"
NOTICE_FILE = "claude-code-review.yml"


class ConformanceError(Exception):
    """Base class for input the check cannot use."""


class NotACheckoutError(ConformanceError):
    """The path is not an existing directory."""


class WorkflowParseError(ConformanceError):
    """A workflow file is not a YAML mapping."""


@dataclass(frozen=True)
class Drift:
    file: str
    difference: str
    field: str | None = None  # the deviations-file field that would allow this difference, if any can
    value: str | None = None  # and the value that entry needs


@dataclass(frozen=True)
class Difference:
    """One difference between a caller and the scaffold, before the deviations file is applied."""

    workflow: str
    field: str
    value: str
    text: str
    allowable: bool = True


def _load(path: Path, display: str) -> dict:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (yaml.YAMLError, UnicodeDecodeError) as error:
        raise WorkflowParseError(f"{display} cannot be parsed: {error}") from error
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise WorkflowParseError(f"{display} is not a YAML mapping")
    return data


def _jobs(workflow: dict) -> dict[str, dict]:
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return {}
    return {name: job for name, job in jobs.items() if isinstance(job, dict)}


def _check_gate(display: str, jobs: dict[str, dict], library: bool = False, gated: bool = False) -> list[Drift]:
    gate = jobs.get(GATE_JOB)
    if gate is None:
        return [Drift(display, f"no `{GATE_JOB}` job")]
    drift: list[Drift] = []
    hosted_only = library and not gated
    allowed = (HOSTED,) if hosted_only else (HOSTED, SELECTED_GATE)
    if _squash(str(gate.get("runs-on", ""))) not in allowed:
        drift.append(
            Drift(
                display,
                f"`{GATE_JOB}` does not run on `{HOSTED}`" + ("" if hosted_only else " or the selector's runner"),
            )
        )
    if not ALWAYS.fullmatch(str(gate.get("if", "")).strip()):
        drift.append(Drift(display, f"`{GATE_JOB}` does not run exactly `if: always()`"))
    steps = [step for step in gate.get("steps") or [] if isinstance(step, dict)]
    conditions = LIBRARY_GATE_CONDITIONS if hosted_only else GATE_CONDITIONS
    failing = _steps_if(steps, conditions)
    if gated and not failing:  # or one step for the selector and one for the needed jobs
        selector_steps, job_steps = (
            _steps_if(steps, SELECTOR_FAILED_CONDITIONS),
            _steps_if(steps, LIBRARY_GATE_CONDITIONS),
        )
        failing = selector_steps + job_steps if selector_steps and job_steps else []
    if not failing:
        split = (
            f", or one step with `{SELECTOR_FAILED_CONDITION}` and one with `{LIBRARY_GATE_CONDITION}`" if gated else ""
        )
        drift.append(
            Drift(
                display,
                f"`{GATE_JOB}` has no step with the exact condition `{conditions[0]}`{split}"
                " (failing on `failure` and `cancelled` over `needs.*.result`)",
            )
        )
    for step in failing:
        if step.get("continue-on-error") not in (None, False):
            drift.append(Drift(display, f"`{GATE_JOB}` gate step has continue-on-error"))
        lines = str(step.get("run", "")).strip().splitlines()
        if not lines or lines[-1].strip() != "exit 1":
            drift.append(Drift(display, f"`{GATE_JOB}` gate step does not end in `exit 1`"))
    if gate.get("continue-on-error") not in (None, False):
        drift.append(Drift(display, f"`{GATE_JOB}` has continue-on-error"))
    needs = gate.get("needs") or []
    needed = {needs} if isinstance(needs, str) else set(needs)
    missing = sorted(set(jobs) - {GATE_JOB} - needed)
    if missing:
        drift.append(Drift(display, f"`{GATE_JOB}` does not list job(s) in needs: {', '.join(missing)}"))
    return drift


def _squash(value: object) -> str:
    return " ".join(str(value).split())


def _steps_if(steps: list[dict], conditions: tuple[str, ...]) -> list[dict]:
    return [step for step in steps if _squash(step.get("if", "")) in conditions]


def _is_login_list(value: str) -> bool:
    """A literal `trusted-actors`: a non-empty JSON array of logins."""
    try:
        logins = json.loads(value)
    except json.JSONDecodeError:
        return False
    return (
        isinstance(logins, list)
        and bool(logins)
        and all(isinstance(login, str) and LOGIN.fullmatch(login) for login in logins)
    )


def _needs(job: dict) -> set[str]:
    needs = job.get("needs") or []
    return {needs} if isinstance(needs, str) else set(needs)


def _is_selector(name: str, job: dict) -> bool:
    """True for the job that really calls the shared `select-runner.yml`."""
    match = USES.match(str(job.get("uses", "")))
    return (
        name == SELECTOR_JOB
        and match is not None
        and match.group(1).lower().removeprefix(WORKFLOW_PATH) == SELECTOR_TARGET
    )


def _check_selector(display: str, jobs: dict[str, dict], library: bool = False) -> list[Drift]:
    job = jobs.get(SELECTOR_JOB)
    if job is None or not _is_selector(SELECTOR_JOB, job):
        return [Drift(display, f"no job `{SELECTOR_JOB}` calls {SELECTOR_TARGET} of ci-workflows")]
    inputs = job.get("with") or {}
    drift = [
        Drift(display, f"job `{SELECTOR_JOB}` calls {SELECTOR_TARGET} without input `{key}`")
        for key in SELECTOR_INPUTS
        if key not in inputs
    ]
    for key, value in SELECTOR_VALUES.items():
        if key not in inputs or _squash(inputs[key]) == value:
            continue
        literal = library and key == "trusted-actors"
        if literal and _is_login_list(_squash(inputs[key])):
            continue
        also = " or a literal JSON list of logins" if literal else ""
        drift.append(Drift(display, f"job `{SELECTOR_JOB}` input `{key}` is not exactly `{value}`{also}"))
    return drift


def _runner_source(job: dict, target: str | None) -> tuple[bool, str | None, tuple[str, ...]]:
    """What decides where `job` runs: (it runs on a runner, the value that sets it, the values allowed).

    A job with `uses:` runs where its `with.runs-on` says; the value is required only for the shared
    workflows in RUNS_ON_TARGETS and checked wherever it is present. A job with `runs-on` of its own is its own value.
    """
    if "uses" in job:
        present = "runs-on" in (job.get("with") or {})
        value = _squash(job["with"]["runs-on"]) if present else None
        return target in RUNS_ON_TARGETS or present, value, (SELECTED_SHARED, HOSTED_JSON)
    if "runs-on" in job:
        return True, _squash(job["runs-on"]), (SELECTED_OWN, HOSTED)
    return False, None, ()


def _check_runners(
    display: str, jobs: dict[str, dict], is_gate_file: bool, is_notice_file: bool = False
) -> list[Drift]:
    """Every job that runs code takes its runner from the selector, or is plain hosted `ubuntu-latest`."""
    drift: list[Drift] = []
    for name, job in jobs.items():
        if _is_selector(name, job) or (name == GATE_JOB and is_gate_file) or (name == NOTICE_JOB and is_notice_file):
            continue
        match = USES.match(str(job.get("uses", "")))
        target = match.group(1).lower().removeprefix(WORKFLOW_PATH) if match is not None else None
        runs, value, allowed = _runner_source(job, target)
        if not runs:
            continue
        if value not in allowed:
            wanted = " or ".join(f"`{item}`" for item in allowed)
            drift.append(Drift(display, f"job `{name}` does not take its runner from the selector: use {wanted}"))
        elif value == allowed[0] and SELECTOR_JOB not in _needs(job):
            drift.append(Drift(display, f"job `{name}` uses the selector output but does not need `{SELECTOR_JOB}`"))
    return drift


def _check_hosted_only(
    display: str, jobs: dict[str, dict], is_gate_file: bool, is_notice_file: bool = False, gated: bool = False
) -> list[Drift]:
    """Library profile: every job that runs code is on a GitHub-hosted `ubuntu-*` label.

    With `gated` (a `ci.yml` that has the `runner` selector job) a job may instead take the selector's output.
    """
    drift: list[Drift] = []
    for name, job in jobs.items():
        if gated and _is_selector(name, job):
            continue
        if _target(job) == SELECTOR_TARGET:
            drift.append(
                Drift(
                    display,
                    f"job `{name}` calls {SELECTOR_TARGET}: the library profile is hosted-only,"
                    f" except for the job `{SELECTOR_JOB}` of {GATE_FILE}",
                )
            )
            continue
        if (name == GATE_JOB and is_gate_file) or (name == NOTICE_JOB and is_notice_file):
            continue
        runs, value, allowed = _runner_source(job, _target(job))
        if gated and runs and value == allowed[0]:
            if SELECTOR_JOB not in _needs(job):
                drift.append(
                    Drift(display, f"job `{name}` uses the selector output but does not need `{SELECTOR_JOB}`")
                )
            continue
        if runs and not (value is not None and (HOSTED_PINNED.fullmatch(value) or HOSTED_PINNED_JSON.fullmatch(value))):
            drift.append(
                Drift(display, f"job `{name}` is not on a GitHub-hosted label (library profile), but `{value}`")
            )
    return drift


def _check_docker_jobs(display: str, jobs: dict[str, dict]) -> list[Drift]:
    """A Docker build file names its own release runner, and nothing else in it names a runner."""
    drift: list[Drift] = []
    for name, job in jobs.items():
        if _is_selector(name, job):
            continue
        runs = _squash(job.get("runs-on")) if "runs-on" in job else None
        if runs is None:
            continue
        if DOCKER_LABEL not in runs:
            drift.append(
                Drift(display, f"job `{name}` builds a Docker image but does not run on `{DOCKER_LABEL}`: `{runs}`")
            )
    return drift


def _check_no_direct_runner(display: str, workflow: dict, docker: bool = False) -> list[Drift]:
    """`vars.CI_RUNS_ON` and a self-hosted label belong only in the selector's `trusted-runs-on`, and its `select-runs-on`.

    `select-runs-on` is the pool the selector job itself runs on (ci-workflows' `select-runner.yml` uses it only for a
    private repository). It is allowed only on the job that calls `select-runner.yml`, and only as exactly
    `${{ vars.CI_RUNS_ON }}`; anywhere else, including a job's `runs-on`, the variable is drift.
    """
    stripped = copy.deepcopy(workflow)
    selector = (stripped.get("jobs") or {}).get(SELECTOR_JOB)
    if isinstance(selector, dict) and isinstance(selector.get("with"), dict):
        selector["with"].pop("trusted-runs-on", None)
        if _is_selector(SELECTOR_JOB, selector) and _squash(selector["with"].get("select-runs-on")) == SELECT_RUNS_ON:
            del selector["with"]["select-runs-on"]
    if docker:
        # A Docker build file's own `runs-on` label is the exemption; the variable still is not allowed.
        stripped = copy.deepcopy(stripped)
        for job in (stripped.get("jobs") or {}).values():
            if isinstance(job, dict) and "runs-on" in job:
                del job["runs-on"]
    if DIRECT_RUNNER.search(json.dumps(stripped, default=str)):
        return [
            Drift(
                display,
                "names `CI_RUNS_ON` or a self-hosted label outside the selector's `trusted-runs-on`"
                f" and its `select-runs-on: {SELECT_RUNS_ON}`",
            )
        ]
    return []


def _note_pin(pins: dict[str, set[tuple[str, str]]], display: str, ref: str, kind: str) -> None:
    pins.setdefault(ref, set()).add((display, kind))


def _check_steps(display: str, job: dict, pins: dict[str, set[tuple[str, str]]]) -> None:
    for step in job.get("steps") or []:
        match = USES.match(str(step.get("uses", ""))) if isinstance(step, dict) else None
        if match is not None:
            _note_pin(pins, display, match.group(2), "uses")


def _check_job(display: str, name: str, job: dict, pins: dict[str, set[tuple[str, str]]]) -> list[Drift]:
    _check_steps(display, job, pins)
    match = USES.match(str(job.get("uses", "")))
    if match is None:
        return []
    path, ref = match.groups()
    target = path.lower().removeprefix(WORKFLOW_PATH)
    _note_pin(pins, display, ref, "uses")
    inputs = job.get("with") or {}
    secrets = job.get("secrets") or {}
    drift: list[Drift] = []
    if "tooling-ref" in inputs:
        tooling = str(inputs["tooling-ref"])
        _note_pin(pins, display, tooling, "tooling-ref")
        if tooling != ref and SHA.fullmatch(ref) and SHA.fullmatch(tooling):
            drift.append(
                Drift(
                    display,
                    f"job `{name}` `tooling-ref` pin {tooling} differs from the `uses:` pin of its own job {ref}",
                )
            )
    drift += [
        Drift(display, f"job `{name}` calls {target} without input `{key}`")
        for key in REQUIRED_INPUTS.get(target, ())
        if key not in inputs
    ]
    if secrets != INHERIT:
        drift += [
            Drift(display, f"job `{name}` calls {target} without secret `{key}`")
            for key in REQUIRED_SECRETS.get(target, ())
            if key not in secrets
        ]
    return drift


def _check_pins(pins: dict[str, set[tuple[str, str]]]) -> list[Drift]:
    drift = [
        Drift(file, f"{kind} `{ref}` is not a 40-character commit")
        for ref, found in pins.items()
        if not SHA.fullmatch(ref)
        for file, kind in sorted(found)
    ]
    commits = sorted(ref for ref in pins if SHA.fullmatch(ref))
    if len(commits) > 1:
        drift += [
            Drift(file, f"{kind} pin {ref} differs from the other pin(s): {', '.join(c for c in commits if c != ref)}")
            for ref in commits
            for file, kind in sorted(pins[ref])
        ]
    return drift


def _check_notice(display: str, jobs: dict[str, dict]) -> list[Drift]:
    """The off-notice job is allowed its own hosted runner only while it can do nothing but print."""
    job = jobs.get(NOTICE_JOB)
    if job is None:
        return []
    drift: list[Drift] = []
    if "uses" in job or not HOSTED_PINNED.fullmatch(_squash(job.get("runs-on", ""))):
        drift.append(Drift(display, f"job `{NOTICE_JOB}` must run steps on a hosted `ubuntu-<version>` label"))
    if job.get("permissions") != {}:
        drift.append(Drift(display, f"job `{NOTICE_JOB}` must have `permissions: {{}}`"))
    if any("uses" in step for step in job.get("steps") or [] if isinstance(step, dict)) or "secrets" in job:
        drift.append(Drift(display, f"job `{NOTICE_JOB}` must not check out code, use an action or take secrets"))
    return drift


def _check_review_gate(display: str, jobs: dict[str, dict]) -> list[Drift]:
    """Each job that calls the shared review has an `if` whose gate on CI_CODE_REVIEWER_ENABLED is recognised."""
    drift: list[Drift] = []
    for name, job in jobs.items():
        match = USES.match(str(job.get("uses", "")))
        if match is None or match.group(1).lower().removeprefix(WORKFLOW_PATH) != "claude-code-review.yml":
            continue
        if not REVIEW_GATE.search(_squash(job.get("if", ""))):
            drift.append(
                Drift(
                    display,
                    f"job `{name}` gate is not recognised: its `if` must contain"
                    " `vars.CI_CODE_REVIEWER_ENABLED != 'false'` (on unless false) or `== 'true'` (off unless true)",
                )
            )
    return drift


def _triggers(workflow: dict) -> dict:
    """The `on:` mapping (YAML 1.1 reads the key `on` as the boolean True)."""
    triggers = workflow.get("on", workflow.get(True))
    return triggers if isinstance(triggers, dict) else {}


def _ci_workflow_name(repo: Path) -> str | None:
    path = repo / WORKFLOWS / GATE_FILE
    if not path.is_file():
        return None
    name = _load(path, f"{WORKFLOWS.as_posix()}/{GATE_FILE}").get("name")
    return name if isinstance(name, str) else None


def _check_app_caller(
    display: str, file: str, workflow: dict, jobs: dict[str, dict], ci_name: str | None, library: bool = False
) -> list[Drift]:
    """A dispatcher or ready-when-green caller: off by default, the permissions and secrets the shared jobs need."""
    drift: list[Drift] = []
    shared = file
    calling = {
        n: j
        for n, j in jobs.items()
        if (m := USES.match(str(j.get("uses", "")))) and m.group(1).lower().removeprefix(WORKFLOW_PATH) == shared
    }
    if not calling:
        return [Drift(display, f"no job calls {shared} of ci-workflows")]
    gate = f"vars.{APP_ENABLE_VARIABLE[file]} == 'true'"
    for name, job in jobs.items():
        if name not in calling:
            drift.append(
                Drift(display, f"job `{name}` calls something other than {shared}; this file holds only that caller")
            )
            continue
        if gate not in _squash(job.get("if", "")):
            drift.append(Drift(display, f"job `{name}` is not off unless `{gate}`"))
        granted = job.get("permissions")
        if not isinstance(granted, dict):
            granted = {}
        for scope, level in APP_PERMISSIONS[file].items():
            if granted.get(scope) != level:
                drift.append(
                    Drift(display, f"job `{name}` does not grant `{scope}: {level}`, which the shared job needs")
                )
        inputs = job.get("with") or {}
        if "tooling-ref" not in inputs:
            drift.append(Drift(display, f"job `{name}` calls {shared} without input `tooling-ref`"))
        runs_on = _squash(inputs.get("runs-on", ""))
        if not HOSTED_PINNED_JSON.fullmatch(runs_on):
            drift.append(
                Drift(
                    display,
                    f"job `{name}` `runs-on` must be a hosted label such as `'\"ubuntu-24.04\"'`, not the selector",
                )
            )
        if SELECTOR_JOB in _needs(job):
            drift.append(Drift(display, f"job `{name}` must not need `{SELECTOR_JOB}`: it holds a write token"))
        source = str(inputs.get("secret-source", "github"))
        if source not in ("github", "infisical"):
            drift.append(Drift(display, f"job `{name}` secret-source `{source}` is not `github` or `infisical`"))
            continue
        if source == "infisical":
            drift += [
                Drift(display, f"job `{name}` uses Infisical without input `{key}`")
                for key in ("infisical-domain", "infisical-project-slug")
                if key not in inputs
            ]
        secrets = job.get("secrets") or {}
        if secrets != INHERIT:
            drift += [
                Drift(display, f"job `{name}` calls {shared} without secret `{key}`")
                for key in APP_SECRETS[(file, source)]
                if key not in secrets
            ]
    if file == READY_FILE:
        runs = _triggers(workflow).get("workflow_run")
        listed = runs.get("workflows") if isinstance(runs, dict) else None
        if ci_name is not None and (not isinstance(listed, list) or ci_name not in listed):
            drift.append(Drift(display, f"`workflow_run` does not list the CI workflow `{ci_name}`"))
        if not isinstance(_triggers(workflow).get("pull_request_target"), dict) and not library:
            drift.append(Drift(display, "no `pull_request_target` trigger (label and ready_for_review)"))
    if any(isinstance(step, dict) and "uses" in step for job in jobs.values() for step in job.get("steps") or []):
        drift.append(
            Drift(
                display,
                "has a step with `uses:`; this file runs from the default branch with a token and checks out nothing",
            )
        )
    return drift


def _check_allowed_bots(repo: Path, present: list[str]) -> list[Drift]:
    """The review caller must let each App's pull requests be reviewed, or its review action refuses to start."""
    path = repo / WORKFLOWS / NOTICE_FILE
    if not path.is_file() or not present:
        return []
    display = (WORKFLOWS / NOTICE_FILE).as_posix()
    drift: list[Drift] = []
    for name, job in _jobs(_load(path, display)).items():
        match = USES.match(str(job.get("uses", "")))
        if match is None or match.group(1).lower().removeprefix(WORKFLOW_PATH) != "claude-code-review.yml":
            continue
        listed = {bot.strip() for bot in str((job.get("with") or {}).get("allowed-bots", "")).split(",")}
        drift += [
            Drift(display, f"job `{name}` `allowed-bots` lacks `{APP_BOT[file]}`, the App of {file}")
            for file in present
            if APP_BOT[file] not in listed
        ]
    return drift


def _canon(value: object) -> object:
    """A value with lists of scalars sorted and strings squashed, so equal YAML renders equally."""
    if isinstance(value, dict):
        return {str(key): _canon(item) for key, item in value.items()}
    if isinstance(value, list):
        items = [_canon(item) for item in value]
        return sorted(items, key=str) if all(isinstance(item, str) for item in items) else items
    return _squash(value) if isinstance(value, str) else value


def _render(value: object) -> str:
    return json.dumps(_canon(value), sort_keys=True)


def _event_configs(workflow: dict) -> dict[str, str]:
    """Event name -> its rendered configuration, from any of the three forms `on:` takes."""
    triggers = workflow.get("on", workflow.get(True))
    if isinstance(triggers, str):
        return {triggers: _render(None)}
    if isinstance(triggers, list):
        return {str(event): _render(None) for event in triggers}
    if isinstance(triggers, dict):
        return {str(event): _render(config) for event, config in triggers.items()}
    return {}


def _target(job: dict) -> str | None:
    match = USES.match(str(job.get("uses", "")))
    return match.group(1).lower().removeprefix(WORKFLOW_PATH) if match is not None else None


def _calls_publish(workflow: dict) -> bool:
    """Whether a workflow calls the shared PyPI build or upload, at job or step level."""
    jobs = _jobs(workflow).values()
    uses = [job.get("uses") for job in jobs]
    uses += [step.get("uses") for job in jobs for step in job.get("steps") or [] if isinstance(step, dict)]
    matches = (USES.match(str(item)) for item in uses)
    return any(m is not None and m.group(1).lower().removeprefix(WORKFLOW_PATH) in PUBLISH_TARGETS for m in matches)


def _without_pins(workflow: dict) -> dict[str, object]:
    """Each part of a publish caller as comparable text: `on`, `permissions`, ..., and `jobs.<name>`.

    The commit of `uses:` and `tooling-ref` is dropped (the pin rules judge it), and so are the inputs a repo may set.
    """
    workflow = copy.deepcopy(workflow)
    for job in _jobs(workflow).values():
        steps = [step for step in job.get("steps") or [] if isinstance(step, dict)]
        for item in (job, *steps):
            if (match := USES.match(str(item.get("uses", "")))) is not None:
                item["uses"] = match.group(1).lower()
        if isinstance(job.get("with"), dict):
            for key in ("tooling-ref", *PUBLISH_FREE_INPUTS):
                job["with"].pop(key, None)
    parts = {"on" if key is True else str(key): _render(value) for key, value in workflow.items() if key != "jobs"}
    return parts | {f"jobs.{name}": _render(job) for name, job in _jobs(workflow).items()}


def _check_publish(display: str, workflow: dict, scaffold_dir: Path) -> list[Drift]:
    """The PyPI caller is the scaffold's file: a repo chooses only the variable that turns it on."""
    source = scaffold_dir / WORKFLOWS / PUBLISH_FILE
    if not source.is_file():
        return []
    mine, scaffold = _without_pins(workflow), _without_pins(_load(source, source.name))
    return [
        Drift(display, f"`{part}` differs from the scaffold's: copy the file unchanged (this can never be allowed)")
        for part in sorted(set(mine) | set(scaffold))
        if mine.get(part) != scaffold.get(part)
    ]


def _secret_names(job: dict) -> set[str] | None:
    """The secret names a job passes; None for `secrets: inherit`, which passes every one."""
    secrets = job.get("secrets")
    if secrets == INHERIT:
        return None
    return {str(name) for name in secrets} if isinstance(secrets, dict) else set()


def _compare_job(file: str, name: str, repo_job: dict, scaffold_job: dict) -> list[Difference]:
    found: list[Difference] = []
    where = f"job `{name}`"
    if _target(repo_job) != _target(scaffold_job):
        found.append(
            Difference(
                file,
                f"jobs.{name}.uses",
                str(repo_job.get("uses")),
                f"{where} calls {_target(repo_job)}, the scaffold calls {_target(scaffold_job)}",
                allowable=False,
            )
        )
    repo_if, scaffold_if = _squash(repo_job.get("if", ABSENT)), _squash(scaffold_job.get("if", ABSENT))
    if repo_if != scaffold_if:
        gate = f"vars.{APP_ENABLE_VARIABLE[file]} == 'true'" if file in APP_ENABLE_VARIABLE else None
        found.append(
            Difference(
                file,
                f"jobs.{name}.if",
                repo_if,
                f"{where} `if` is `{repo_if}`, the scaffold's is `{scaffold_if}`",
                allowable=gate is None or gate in repo_if,
            )
        )
    repo_needs, scaffold_needs = ",".join(sorted(_needs(repo_job))), ",".join(sorted(_needs(scaffold_job)))
    if repo_needs != scaffold_needs:
        found.append(
            Difference(
                file,
                f"jobs.{name}.needs",
                repo_needs or ABSENT,
                f"{where} needs `{repo_needs or '-'}`, the scaffold's needs `{scaffold_needs or '-'}`",
            )
        )
    return (
        found
        + _compare_inputs(file, name, repo_job, scaffold_job)
        + _compare_secrets(file, name, repo_job, scaffold_job)
    )


def _compare_inputs(file: str, name: str, repo_job: dict, scaffold_job: dict) -> list[Difference]:
    repo_with = repo_job.get("with") if isinstance(repo_job.get("with"), dict) else {}
    scaffold_with = scaffold_job.get("with") if isinstance(scaffold_job.get("with"), dict) else {}
    found: list[Difference] = []
    for key in sorted(set(scaffold_with) - set(repo_with) - OPTIONAL_INPUTS):
        found.append(
            Difference(
                file, f"jobs.{name}.with.{key}", ABSENT, f"job `{name}` lacks input `{key}`, which the scaffold passes"
            )
        )
    for key in sorted(set(repo_with) - set(scaffold_with) - OPTIONAL_INPUTS):
        value = _squash(repo_with[key])
        found.append(
            Difference(
                file, f"jobs.{name}.with.{key}", value, f"job `{name}` passes input `{key}` the scaffold does not"
            )
        )
    for key in sorted((set(scaffold_with) & set(repo_with)) - OPTIONAL_INPUTS - VALUE_FREE_INPUTS):
        repo_value, scaffold_value = _squash(repo_with[key]), _squash(scaffold_with[key])
        if repo_value != scaffold_value:
            found.append(
                Difference(
                    file,
                    f"jobs.{name}.with.{key}",
                    repo_value,
                    f"job `{name}` input `{key}` is `{repo_value}`, the scaffold's is `{scaffold_value}`",
                )
            )
    bots = str(repo_with.get("allowed-bots", ""))
    if any("*" in bot for bot in bots.split(",")):
        found.append(
            Difference(
                file,
                f"jobs.{name}.with.allowed-bots",
                _squash(bots),
                f"job `{name}` `allowed-bots` has a wildcard; list the bots' logins",
                allowable=False,
            )
        )
    return found


def _compare_secrets(file: str, name: str, repo_job: dict, scaffold_job: dict) -> list[Difference]:
    repo_names, scaffold_names = _secret_names(repo_job), _secret_names(scaffold_job)
    if repo_names is None or scaffold_names is None:
        return []
    found = [
        Difference(file, f"jobs.{name}.secrets.{secret}", ABSENT, f"job `{name}` does not pass secret `{secret}`")
        for secret in sorted(scaffold_names - repo_names)
    ]
    return found + [
        Difference(
            file,
            f"jobs.{name}.secrets.{secret}",
            PRESENT,
            f"job `{name}` passes secret `{secret}`, which the scaffold does not",
        )
        for secret in sorted(repo_names - scaffold_names)
    ]


def _compare_workflow(file: str, repo_workflow: dict, scaffold_workflow: dict) -> list[Difference]:
    found: list[Difference] = []
    repo_events, scaffold_events = _event_configs(repo_workflow), _event_configs(scaffold_workflow)
    for event in sorted(set(repo_events) | set(scaffold_events)):
        if repo_events.get(event) != scaffold_events.get(event):
            found.append(
                Difference(
                    file,
                    f"on.{event}",
                    repo_events.get(event, ABSENT),
                    f"trigger `{event}` is {repo_events.get(event, 'missing')},"
                    f" the scaffold's is {scaffold_events.get(event, 'missing')}",
                )
            )
    repo_jobs, scaffold_jobs = _jobs(repo_workflow), _jobs(scaffold_workflow)
    for name in sorted(set(scaffold_jobs) - set(repo_jobs)):
        found.append(Difference(file, f"jobs.{name}", ABSENT, f"job `{name}` is missing; the scaffold has it"))
    for name in sorted(set(repo_jobs) - set(scaffold_jobs)):
        found.append(Difference(file, f"jobs.{name}", PRESENT, f"job `{name}` is not in the scaffold"))
    for name in sorted(set(repo_jobs) & set(scaffold_jobs)):
        found += _compare_job(file, name, repo_jobs[name], scaffold_jobs[name])
    return found


def _scaffold_file(scaffold_dir: Path, name: str, profile: str) -> Path | None:
    """The scaffold file a repo of `profile` is compared with: the library profile's own where there is one."""
    library = scaffold_dir.parent / LIBRARY_SCAFFOLD / WORKFLOWS / name
    app = scaffold_dir / WORKFLOWS / name
    if profile == "library" and library.is_file():
        return library
    return app if app.is_file() else None


@dataclass(frozen=True)
class Deviation:
    workflow: str
    field: str
    value: str
    reason: str


def _never_allowed(workflow: str, field: str, value: str) -> str | None:
    """Why a deviation can never be allowed, or None."""
    if field == "pin" and not SHA.fullmatch(value):
        return "an unpinned ref is never allowed"
    if re.fullmatch(r"jobs\.[\w-]+\.with\.tooling-ref", field):
        return "`tooling-ref` follows the `uses:` pin of its own job and is never a deviation"
    if re.fullmatch(r"jobs\.[\w-]+\.with\.allowed-bots", field) and any("*" in bot for bot in value.split(",")):
        return "`allowed-bots` with a wildcard is never allowed"
    if workflow in APP_ENABLE_VARIABLE and re.fullmatch(r"jobs\.[\w-]+\.if", field):
        if f"vars.{APP_ENABLE_VARIABLE[workflow]} == 'true'" not in value:
            return f"{workflow} must stay off unless `vars.{APP_ENABLE_VARIABLE[workflow]} == 'true'`"
    return None


def _read_config(repo: Path) -> tuple[str, list[Deviation], list[Drift]]:
    """The profile and the valid entries of the deviations file, and a drift for each bad part.

    The file is a list of entries (profile `app`), or a mapping `{profile: app|library, deviations: [...]}`.
    """
    path = repo / DEVIATIONS
    if not path.is_file():
        return "app", [], []
    display = DEVIATIONS.as_posix()
    data = _load_list(path, display)
    drift: list[Drift] = []
    profile = "app"
    if isinstance(data, dict):
        if not set(data) <= PROFILE_KEYS:
            drift.append(Drift(display, "a mapping may have only the keys `profile` and `deviations`"))
        profile = data.get("profile", "app")
        if profile not in PROFILES:
            drift.append(Drift(display, f"unknown profile `{profile}`; one of {', '.join(PROFILES)}"))
            profile = "app"
        data = data.get("deviations") or []
    valid, bad = _read_entries(data, display)
    return profile, valid, drift + bad


def _read_entries(entries: object, display: str) -> tuple[list[Deviation], list[Drift]]:
    valid: list[Deviation] = []
    drift: list[Drift] = []
    if not isinstance(entries, list):
        return [], [Drift(display, "must be a list of {workflow, field, value, reason}")]
    for number, entry in enumerate(entries, start=1):
        label = f"entry {number}"
        if not isinstance(entry, dict) or set(entry) != DEVIATION_KEYS:
            drift.append(Drift(display, f"{label} must have exactly the keys workflow, field, value and reason"))
            continue
        workflow, field, value, reason = (entry[key] for key in ("workflow", "field", "value", "reason"))
        if not all(isinstance(item, str) for item in (workflow, field, value)):
            drift.append(Drift(display, f"{label}: workflow, field and value must be strings (quote the value)"))
        elif not isinstance(reason, str) or not reason.strip():
            drift.append(Drift(display, f"{label} ({workflow} {field}) has no reason"))
        elif workflow not in COMPARED_FILES:
            drift.append(Drift(display, f"{label}: unknown workflow `{workflow}`; one of {', '.join(COMPARED_FILES)}"))
        elif not FIELD.fullmatch(field):
            drift.append(Drift(display, f"{label}: unknown field `{field}`"))
        elif (why := _never_allowed(workflow, field, value)) is not None:
            drift.append(Drift(display, f"{label} ({workflow} {field}) is not allowed: {why}"))
        else:
            valid.append(Deviation(workflow, field, value, reason.strip()))
    return valid, drift


def _load_list(path: Path, display: str) -> object:
    try:
        return yaml.safe_load(path.read_text(encoding="utf-8")) or []
    except (yaml.YAMLError, UnicodeDecodeError) as error:
        raise WorkflowParseError(f"{display} cannot be parsed: {error}") from error


def _compare_callers(
    repo: Path, scaffold_dir: Path, profile: str, deviations: list[Deviation], drift: list[Drift]
) -> list[Drift]:
    """Compare the three CI app callers with the scaffold, then apply the deviations file."""
    used: set[Deviation] = set()
    for name in COMPARED_FILES:
        path = repo / WORKFLOWS / name
        if not path.is_file():
            continue
        display = (WORKFLOWS / name).as_posix()
        repo_workflow = _load(path, display)
        scaffold_file = _scaffold_file(scaffold_dir, name, profile)
        if scaffold_file is None:
            continue
        for difference in _compare_workflow(name, repo_workflow, _load(scaffold_file, scaffold_file.name)):
            allowing = [
                item
                for item in deviations
                if (item.workflow, item.field, item.value) == (name, difference.field, difference.value)
            ]
            if difference.allowable and allowing:
                used.update(allowing)
                continue
            how = (
                f" (to allow it: workflow `{name}`, field `{difference.field}`, value `{difference.value}`, and a reason)"
                if difference.allowable
                else " (this can never be allowed)"
            )
            drift.append(Drift(display, difference.text + how, difference.field, difference.value))
    drift += [
        Drift(
            DEVIATIONS.as_posix(),
            f"entry for {item.workflow} `{item.field}` = `{item.value}` matches no difference: remove it",
        )
        for item in deviations
        if item not in used
    ]
    return drift


def notes(repo_path: Path) -> list[str]:
    """One line per optional CI-app caller the checkout does not have. These are not drift."""
    repo = Path(repo_path)
    return [
        f"{(WORKFLOWS / file).as_posix()}: not present (optional; `--require-ci-apps` makes this an error)"
        for file in APP_CALLERS
        if not (repo / WORKFLOWS / file).is_file()
    ]


def check(repo_path: Path, scaffold_dir: Path = SCAFFOLD_DIR, *, require_apps: bool = False) -> list[Drift]:
    """Return the differences between the callers in `repo_path` and the scaffold; [] means it conforms.

    The dispatcher and ready-when-green callers are checked when present, and required only with `require_apps`.
    """
    repo = Path(repo_path)
    if not repo.is_dir():
        raise NotACheckoutError(f"{repo} is not a directory")
    profile, deviations, config_drift = _read_config(repo)
    library = profile == "library"
    drift: list[Drift] = []
    for scaffold_file in sorted((scaffold_dir / WORKFLOWS).glob("*.y*ml")):
        if (scaffold_file.name in APP_CALLERS and not require_apps) or scaffold_file.name in OPTIONAL_CALLERS:
            continue
        display = (WORKFLOWS / scaffold_file.name).as_posix()
        if not (repo / display).is_file():
            drift.append(Drift(display, "missing: the scaffold has this caller"))
    pins: dict[str, set[tuple[str, str]]] = {}  # commit or ref -> (file, "uses" or "tooling-ref")
    for path in sorted((repo / WORKFLOWS).glob("*.y*ml")):
        display = (WORKFLOWS / path.name).as_posix()
        workflow = _load(path, display)
        jobs = _jobs(workflow)
        called: set[str] = set()
        for name, job in jobs.items():
            drift += _check_job(display, name, job, pins)
            match = USES.match(str(job.get("uses", "")))
            if match is not None:
                called.add(match.group(1).lower().removeprefix(WORKFLOW_PATH))
        required = REQUIRED_CALLS.get(path.name)
        if required is not None and required not in called:
            drift.append(Drift(display, f"no job calls {required} of ci-workflows"))
        if library and "pull_request_target" in _event_configs(workflow):
            drift.append(Drift(display, "the library profile has no `pull_request_target` trigger"))
        # A library's ci.yml may opt into the selector (a public repo with gated runners); its other files may not.
        selector = jobs.get(SELECTOR_JOB)
        gated = library and path.name == GATE_FILE and selector is not None and _is_selector(SELECTOR_JOB, selector)
        if (path.name in SELECTOR_FILES and not library) or gated:
            drift += _check_selector(display, jobs, library)
        docker = path.name in DOCKER_FILES
        if path.name == PUBLISH_FILE and _calls_publish(workflow):
            drift += _check_publish(display, workflow, scaffold_dir)
        elif path.name in APP_CALLERS:
            drift += _check_app_caller(display, path.name, workflow, jobs, _ci_workflow_name(repo), library)
        elif docker:
            drift += _check_docker_jobs(display, jobs)
        elif library:
            drift += _check_hosted_only(display, jobs, path.name == GATE_FILE, path.name == NOTICE_FILE, gated)
        else:
            drift += _check_runners(display, jobs, path.name == GATE_FILE, path.name == NOTICE_FILE)
        drift += _check_no_direct_runner(display, workflow, docker)
        if path.name == NOTICE_FILE:
            drift += _check_notice(display, jobs)
            drift += _check_review_gate(display, jobs)
        if path.name == GATE_FILE:
            drift += _check_gate(display, jobs, library, gated)
    present = [file for file in APP_CALLERS if (repo / WORKFLOWS / file).is_file()]
    return (
        drift
        + _check_allowed_bots(repo, present)
        + _check_pins(pins)
        + _compare_callers(repo, scaffold_dir, profile, deviations, config_drift)
    )


def _report(repo: Path, drift: list[Drift], missing: list[str], error: str | None) -> dict:
    status = "unreadable" if error else ("drift" if drift else "in-sync")
    return {
        "repo": str(repo),
        "status": status,
        "error": error,
        "drift": [
            {"file": item.file, "difference": item.difference, "field": item.field, "value": item.value}
            for item in drift
        ],
        "notes": missing,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("repo", type=Path, help="path to the checkout to compare with scaffold/app/")
    parser.add_argument(
        "--require-ci-apps",
        action="store_true",
        help="also require dispatch-ready-issues.yml and ready-when-green.yml (off by default: older adopters lack them)",
    )
    parser.add_argument("--json", action="store_true", help="print the result as JSON (exit codes are the same)")
    args = parser.parse_args(argv)
    try:
        drift = check(args.repo, require_apps=args.require_ci_apps)
        missing = [] if args.require_ci_apps else notes(args.repo)
    except ConformanceError as error:
        if args.json:
            sys.stdout.write(json.dumps(_report(args.repo, [], [], str(error)), indent=2) + "\n")
        else:
            sys.stderr.write(f"{error}\n")
        return 2
    if args.json:
        sys.stdout.write(json.dumps(_report(args.repo, drift, missing, None), indent=2) + "\n")
        return 1 if drift else 0
    for line in missing:
        sys.stderr.write(f"note: {line}\n")
    if not drift:
        sys.stdout.write("no drift\n")
        return 0
    for item in drift:
        sys.stdout.write(f"{item.file}: {item.difference}\n")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
