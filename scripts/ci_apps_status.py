"""Say, in one plain line each, whether the review, dispatcher and ready-when-green CI apps are switched on.

    python scripts/ci_apps_status.py OWNER/REPO

Uses the `gh` CLI (already logged in) and reads only: the repository's workflow files, and the NAMES of its
repository and organization secrets and variables. A secret is never read (the API cannot) and no value is ever
printed; a variable's value is read only to compare it with `true`.

Each line is one of:
    ON                      the caller exists, its gate is open, and every secret and variable it needs exists.
                            The gate is read from the caller file: `!= 'false'` is open unless the variable is
                            `false` (so unset is ON, the scaffold's review caller); `== 'true'` is open only when
                            the variable is `true` (so unset is off: the dispatcher, ready-when-green, old callers)
    OFF: <what is missing>  for example `variable ISSUE_DISPATCH_ENABLED is not true`, `secret X not found`
    CALLER PRESENT, OFF     the workflow exists but its switch variable is not `true` (for the review: a skipped
                            review counts as a pass in GitHub, so pull requests can merge unreviewed)
    NO CALLER               no workflow in the repository calls that shared workflow
    UNKNOWN: <why>          an API call failed, or the caller's gate is neither of the two above; never "missing"

Exit 0 when all three are ON, 1 when any is OFF, CALLER PRESENT, OFF, or has NO CALLER, 2 when none is off but one is UNKNOWN.
"The dispatcher is off" may be on purpose: it spends money and opens pull requests, so it needs the owner's yes.
Secrets kept inside Infisical (such as the App keys) cannot be seen from GitHub and are not checked.
"""

import argparse
import base64
import re
import subprocess
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import yaml

GH_TIMEOUT_SECONDS = 60
REPO_NAME = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
SHARED = "datacrew-space/ci-workflows/.github/workflows/"
NEW_SWITCH = "CI_CODE_REVIEWER_ENABLED"
OLD_SWITCH = "CLAUDE_REVIEW_ENABLED"
DEFAULT_SECRETS = {
    "claude-code-review.yml": ("INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"),
    "dispatch-ready-issues.yml": (
        "INFISICAL_AGENT_CLIENT_ID",
        "INFISICAL_AGENT_CLIENT_SECRET",
        "INFISICAL_CLIENT_ID",
        "INFISICAL_CLIENT_SECRET",
    ),
    "ready-when-green.yml": ("INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET"),
}
APPS = (
    ("review", "claude-code-review.yml", (NEW_SWITCH, OLD_SWITCH)),
    ("dispatcher", "dispatch-ready-issues.yml", ("ISSUE_DISPATCH_ENABLED",)),
    ("ready-when-green", "ready-when-green.yml", ("READY_WHEN_GREEN_ENABLED",)),
)
SECRET_REF = re.compile(r"\$\{\{\s*secrets\.([A-Za-z0-9_]+)\s*\}\}")
VAR_REF = re.compile(r"\bvars\.([A-Za-z0-9_]+)")
ON, OFF, NO_CALLER, UNKNOWN = "ON", "OFF", "NO CALLER", "UNKNOWN"
ON_UNLESS_FALSE, OFF_UNLESS_TRUE = "on unless false", "off unless true"
CALLER_OFF = "CALLER PRESENT, OFF"  # the workflow exists but its switch is not on


class StatusError(Exception):
    """Base class for failures of this script."""


class BadRepositoryError(StatusError):
    """The argument is not OWNER/REPO."""


class UnrecognisedGateError(StatusError):
    """The caller's gate on its switch variable is neither `!= 'false'` nor `== 'true'`."""


class GhCallError(StatusError):
    """A `gh api` call failed. `not_found` is true for HTTP 404 only."""

    def __init__(self, path: str, detail: str, *, not_found: bool, status: int | None = None) -> None:
        super().__init__(f"{path}: {detail}")
        self.not_found = not_found
        self.status = status


@dataclass(frozen=True)
class Completed:
    returncode: int
    stdout: str
    stderr: str


Runner = Callable[[list[str]], Completed]


@dataclass(frozen=True)
class Status:
    app: str
    state: str
    detail: str = ""

    def line(self) -> str:
        text = f"{self.app}: {self.state}"
        return f"{text}: {self.detail}" if self.detail else text


def run_gh(args: list[str]) -> Completed:
    """Run `gh` with `args`; a missing binary or a hang is reported as a failed call, not raised."""
    try:
        done = subprocess.run(  # noqa: S603, S607 - fixed program, arguments built from validated parts
            ["gh", *args], capture_output=True, text=True, timeout=GH_TIMEOUT_SECONDS, check=False
        )
    except FileNotFoundError:
        return Completed(127, "", "gh is not installed")
    except subprocess.TimeoutExpired:
        return Completed(124, "", f"gh did not answer in {GH_TIMEOUT_SECONDS} s")
    return Completed(done.returncode, done.stdout, done.stderr)


def _api(run: Runner, path: str, *extra: str) -> str:
    done = run(["api", *extra, path])
    if done.returncode != 0:
        # Only the first line of gh's message: it names the HTTP status, and never carries a value we read.
        detail = (done.stderr.strip().splitlines() or ["gh failed"])[0]
        found = re.search(r"HTTP (\d{3})", done.stderr)
        code = int(found.group(1)) if found else None
        raise GhCallError(path, detail, not_found=code == 404, status=code)
    return done.stdout


def _no_org_values(error: GhCallError, personal: bool) -> bool:
    """An organization endpoint that has no values to give: 404, or 422 when the owner is a personal account."""
    return error.not_found or (error.status == 422 and personal)


def _names(run: Runner, path: str, key: str, *, org: bool, personal: bool) -> set[str]:
    """Names listed at `path` (under `key`). For an organization endpoint a 404 means there are none."""
    try:
        text = _api(run, path, "--paginate", "--jq", f".{key}[].name")
    except GhCallError as error:
        if org and _no_org_values(error, personal):
            return set()
        raise
    return {line.strip() for line in text.splitlines() if line.strip()}


def _variables(run: Runner, repo: str, personal: bool) -> dict[str, str]:
    """Variable name -> value, organization ones first so a repository variable of the same name wins."""
    found: dict[str, str] = {}
    for path, org in (
        (f"repos/{repo}/actions/organization-variables", True),
        (f"repos/{repo}/actions/variables", False),
    ):
        try:
            text = _api(run, path, "--paginate", "--jq", ".variables[] | [.name, .value] | @tsv")
        except GhCallError as error:
            if org and _no_org_values(error, personal):
                continue
            raise
        for line in text.splitlines():
            name, _, value = line.partition("\t")
            if name:
                found[name.strip()] = value.strip()
    return found


def _secrets(run: Runner, repo: str, personal: bool) -> set[str]:
    return _names(run, f"repos/{repo}/actions/organization-secrets", "secrets", org=True, personal=personal) | _names(
        run, f"repos/{repo}/actions/secrets", "secrets", org=False, personal=personal
    )


def _workflow_texts(run: Runner, repo: str) -> dict[str, str]:
    """Every workflow file of the repository: path -> text. No workflow folder means none."""
    try:
        listing = _api(run, f"repos/{repo}/contents/.github/workflows", "--jq", '.[] | select(.type == "file") | .path')
    except GhCallError as error:
        if error.not_found:
            return {}
        raise
    texts: dict[str, str] = {}
    for path in (line.strip() for line in listing.splitlines()):
        if not path.endswith((".yml", ".yaml")):
            continue
        raw = _api(run, f"repos/{repo}/contents/{path}", "--jq", ".content")
        try:
            texts[path] = base64.b64decode(raw.strip()).decode("utf-8", errors="replace")
        except ValueError as error:
            raise GhCallError(path, f"content is not base64: {error}", not_found=False) from error
    return texts


def _code(text: str) -> str:
    """The text without full-line comments, so a name in a comment does not count."""
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def _caller(texts: dict[str, str], target: str) -> str | None:
    """The first workflow file that really calls the shared `target`, as its code without comments."""
    pattern = re.compile(rf"^\s*uses:\s*{re.escape(SHARED)}{re.escape(target)}@", re.IGNORECASE | re.MULTILINE)
    for path in sorted(texts):
        code = _code(texts[path])
        if pattern.search(code):
            return code
    return None


def _gate_text(code: str, target: str) -> str:
    """The `if` of every job whose `uses:` calls the shared `target`; other jobs (selector, off notice) are ignored.

    The off notice's gate is the opposite of the review's, so reading the whole file would misjudge it. Text that
    is not a YAML mapping of jobs gives "", which `_gate_mode` does not recognise.
    """
    try:
        jobs = (yaml.safe_load(code) or {}).get("jobs")
    except (yaml.YAMLError, AttributeError):
        return ""
    if not isinstance(jobs, dict):
        return ""
    pattern = re.compile(rf"^{re.escape(SHARED)}{re.escape(target)}@", re.IGNORECASE)
    return "\n".join(
        str(job.get("if", ""))
        for job in jobs.values()
        if isinstance(job, dict) and pattern.match(str(job.get("uses", "")))
    )


def _gate_mode(name: str, code: str) -> str | None:
    """How the caller gates on variable `name`, read from its code: ON_UNLESS_FALSE, OFF_UNLESS_TRUE or None.

    `!= 'false'` is on when the variable is unset; `== 'true'` is off when it is unset. A caller with both, or
    with neither (the variable is read some other way), is not recognised.
    """
    pattern = rf"\bvars\.{re.escape(name)}\s*{{op}}\s*'{{value}}'"
    unless_false = re.search(pattern.format(op="!=", value="false"), code) is not None
    unless_true = re.search(pattern.format(op="==", value="true"), code) is not None
    if unless_false == unless_true:
        return None
    return ON_UNLESS_FALSE if unless_false else OFF_UNLESS_TRUE


def _switch(
    read: list[str], switches: tuple[str, ...], variables: dict[str, str], gate: str
) -> tuple[bool, str | None, str]:
    """THE on/off rule: (is it on, what is wrong if not, a note). Change the rule here and nowhere else.

    The gate is read from the caller job that calls the shared workflow, not assumed: ON_UNLESS_FALSE callers are on when the variable is unset
    or anything but `false`; OFF_UNLESS_TRUE callers are on only when it is exactly `true`. A gate that cannot be
    recognised raises UnrecognisedGateError, which the caller reports as UNKNOWN.
    """
    name = read[0]
    mode = _gate_mode(name, gate)
    if mode is None:
        raise UnrecognisedGateError(
            f"the gate on variable {name} in the caller is not recognised "
            f"(expected `vars.{name} != 'false'` or `vars.{name} == 'true'`)"
        )
    renamed = (
        f" (uses the old name {OLD_SWITCH}; rename it to {NEW_SWITCH})"
        if name == OLD_SWITCH and NEW_SWITCH in switches
        else ""
    )
    others = [item for item in switches if item not in read and item in variables]
    extra = f" ({', '.join(others)} is set, but this caller does not read it)" if others else ""
    if mode == ON_UNLESS_FALSE:
        if variables.get(name) == "false":
            return False, f"variable {name} is false{extra}", ""
        return True, None, renamed or ("" if name in variables else f"on by default ({name} is not set)")
    if any(variables.get(item) == "true" for item in read):
        return True, None, renamed
    return False, f"variable {name} is not true{extra}", ""


def _app_status(
    app: str, target: str, switches: tuple[str, ...], code: str, variables: dict[str, str], secrets: set[str]
) -> Status:
    read = [name for name in switches if re.search(rf"\bvars\.{name}\b", code)]
    problems: list[str] = []
    if not read:
        return Status(
            app,
            OFF,
            f"the caller does not read {' or '.join(f'variable {n}' for n in switches)}, so it is not switchable",
        )
    try:
        _, problem, note = _switch(read, switches, variables, _gate_text(code, target))
    except UnrecognisedGateError as error:
        return Status(app, UNKNOWN, str(error))
    switch_off = problem is not None
    if problem:
        problems.append(problem)
    needed = sorted(set(SECRET_REF.findall(code)) - {"GITHUB_TOKEN"})
    if not needed and re.search(r"secrets:\s*inherit\b", code):
        needed = list(DEFAULT_SECRETS[target])
    problems += [f"secret {name} not found: add it" for name in needed if name not in secrets]
    problems += [
        f"variable {name} not set: add it"
        for name in sorted(set(VAR_REF.findall(code)) - set(switches) - {"CI_RUNS_ON", "CI_TRUSTED_ACTORS"})
        if name.startswith("INFISICAL_") and name not in variables
    ]
    if problems:
        if switch_off:
            hint = (
                "; a skipped review still counts as a pass in GitHub, so pull requests can merge unreviewed"
                if app == "review"
                else ""
            )
            return Status(app, CALLER_OFF, "; ".join(problems) + hint)
        return Status(app, OFF, "; ".join(problems))
    return Status(app, ON, note.strip())


def status(repo: str, run: Runner = run_gh) -> list[Status]:
    """One `Status` per app. A failed call makes the affected apps UNKNOWN and never "missing"."""
    if not REPO_NAME.fullmatch(repo):
        raise BadRepositoryError(f"{repo!r} is not OWNER/REPO")
    try:
        personal = _api(run, f"repos/{repo}", "--jq", ".owner.type").strip() == "User"
        texts = _workflow_texts(run, repo)
    except GhCallError as error:
        return [Status(app, UNKNOWN, str(error)) for app, _, _ in APPS]
    results: list[Status | None] = []
    context: dict[str, object] = {}
    for app, target, switches in APPS:
        code = _caller(texts, target)
        if code is None:
            results.append(Status(app, NO_CALLER))
            continue
        try:
            if "variables" not in context:
                context["variables"] = _variables(run, repo, personal)
            if "secrets" not in context:
                context["secrets"] = _secrets(run, repo, personal)
        except GhCallError as error:
            results.append(Status(app, UNKNOWN, str(error)))
            continue
        results.append(_app_status(app, target, switches, code, context["variables"], context["secrets"]))  # type: ignore[arg-type]
    return [item for item in results if item is not None]


def exit_code(results: Sequence[Status]) -> int:
    if any(item.state in (OFF, CALLER_OFF, NO_CALLER) for item in results):
        return 1
    if any(item.state == UNKNOWN for item in results):
        return 2
    return 0


def render(results: Sequence[Status]) -> str:
    lines = [item.line() for item in results]
    if any(item.app == "dispatcher" and item.state in (OFF, CALLER_OFF, NO_CALLER) for item in results):
        lines.append(
            "note: the dispatcher being off may be on purpose. It spends money and opens pull requests, "
            "so switching it on needs the owner's yes."
        )
    if any(item.state != NO_CALLER for item in results):
        lines.append(
            "note: secrets kept inside Infisical (such as the App keys) cannot be seen from GitHub and are not checked."
        )
    return "\n".join(lines) + "\n"


def main(argv: Sequence[str] | None = None, run: Runner = run_gh) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("repo", help="OWNER/REPO")
    args = parser.parse_args(argv)
    try:
        results = status(args.repo, run)
    except BadRepositoryError as error:
        sys.stderr.write(f"{error}\n")
        return 2
    sys.stdout.write(render(results))
    return exit_code(results)


if __name__ == "__main__":
    raise SystemExit(main())
