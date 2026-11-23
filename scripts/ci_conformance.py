"""Report where a checkout's CI callers differ from `scaffold/app/`.

`check(repo_path)` reads files only and returns one `Drift(file, difference)` per difference; an empty
list means the callers conform. What it requires, compared with the scaffold:

- every workflow file the scaffold has exists under `.github/workflows/`;
- every `uses:` of `datacrew-space/ci-workflows` and every `tooling-ref` in the checkout names one and the
  same 40-character commit (a branch or tag is drift, and so are two different commits);
- each caller job passes the inputs the shared workflow cannot run without (see REQUIRED_INPUTS), and the
  review caller passes both Infisical secrets;
- `ci.yml` has a `ci-ok` job that runs `if: always()` and needs every other job.
"""

import argparse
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
USES = re.compile(r"^datacrew-space/ci-workflows/\.github/workflows/([\w.-]+)@(\S+)$")
SHA = re.compile(r"[0-9a-f]{40}")
REQUIRED_INPUTS = {
    "python-ci.yml": ("tooling-ref",),
    "claude-code-review.yml": ("tooling-ref", "infisical-domain", "infisical-project-slug"),
}
REQUIRED_SECRETS = {"claude-code-review.yml": ("INFISICAL_CLIENT_ID", "INFISICAL_CLIENT_SECRET")}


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


def _load(path: Path, display: str) -> dict:
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
    except (yaml.YAMLError, UnicodeDecodeError) as error:
        raise WorkflowParseError(f"{display} cannot be parsed: {error}") from error
    if not isinstance(data, dict):
        raise WorkflowParseError(f"{display} is not a YAML mapping")
    return data


def _jobs(workflow: dict) -> dict[str, dict]:
    jobs = workflow.get("jobs")
    if not isinstance(jobs, dict):
        return {}
    return {name: job for name, job in jobs.items() if isinstance(job, dict)}


def _check_gate(display: str, jobs: dict[str, dict]) -> list[Drift]:
    gate = jobs.get(GATE_JOB)
    if gate is None:
        return [Drift(display, f"no `{GATE_JOB}` job")]
    drift: list[Drift] = []
    if "always()" not in str(gate.get("if", "")):
        drift.append(Drift(display, f"`{GATE_JOB}` does not run `if: always()`"))
    needs = gate.get("needs") or []
    needed = {needs} if isinstance(needs, str) else set(needs)
    missing = sorted(set(jobs) - {GATE_JOB} - needed)
    if missing:
        drift.append(Drift(display, f"`{GATE_JOB}` does not list job(s) in needs: {', '.join(missing)}"))
    return drift


def _check_job(display: str, name: str, job: dict, pins: dict[str, set[tuple[str, str]]]) -> list[Drift]:
    match = USES.match(str(job.get("uses", "")))
    if match is None:
        return []
    target, ref = match.groups()
    pins.setdefault(ref, set()).add((display, "uses"))
    inputs = job.get("with") or {}
    secrets = job.get("secrets") or {}
    if "tooling-ref" in inputs:
        pins.setdefault(str(inputs["tooling-ref"]), set()).add((display, "tooling-ref"))
    drift = [
        Drift(display, f"job `{name}` calls {target} without input `{key}`")
        for key in REQUIRED_INPUTS.get(target, ())
        if key not in inputs
    ]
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


def check(repo_path: Path, scaffold_dir: Path = SCAFFOLD_DIR) -> list[Drift]:
    """Return the differences between the callers in `repo_path` and the scaffold; [] means it conforms."""
    repo = Path(repo_path)
    if not repo.is_dir():
        raise NotACheckoutError(f"{repo} is not a directory")
    drift: list[Drift] = []
    for scaffold_file in sorted((scaffold_dir / WORKFLOWS).glob("*.y*ml")):
        display = (WORKFLOWS / scaffold_file.name).as_posix()
        if not (repo / display).is_file():
            drift.append(Drift(display, "missing: the scaffold has this caller"))
    pins: dict[str, set[tuple[str, str]]] = {}  # commit or ref -> (file, "uses" or "tooling-ref")
    for path in sorted((repo / WORKFLOWS).glob("*.y*ml")):
        display = (WORKFLOWS / path.name).as_posix()
        jobs = _jobs(_load(path, display))
        for name, job in jobs.items():
            drift += _check_job(display, name, job, pins)
        if path.name == GATE_FILE:
            drift += _check_gate(display, jobs)
    return drift + _check_pins(pins)


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("repo", type=Path, help="path to the checkout to compare with scaffold/app/")
    args = parser.parse_args(argv)
    try:
        drift = check(args.repo)
    except ConformanceError as error:
        sys.stderr.write(f"{error}\n")
        return 2
    if not drift:
        sys.stdout.write("no drift\n")
        return 0
    for item in drift:
        sys.stdout.write(f"{item.file}: {item.difference}\n")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
