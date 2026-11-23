"""This repo's own callers: they conform to the scaffold, and the checks the scaffold check does not cover."""

import os
import re
import subprocess
from pathlib import Path

import yaml
from ci_conformance import check

ROOT = Path(__file__).resolve().parents[1]
WORKFLOWS = ROOT / ".github" / "workflows"


def _workflow_files() -> list[Path]:
    return sorted([*WORKFLOWS.glob("*.yml"), *WORKFLOWS.glob("*.yaml")])


def test_callers_conform_to_the_scaffold():
    """Both callers exist, one commit pins every uses: and tooling-ref, and ci-ok gates every job."""
    assert check(ROOT) == []


def test_review_job_is_off_unless_variable_is_true():
    review = yaml.safe_load((WORKFLOWS / "claude-code-review.yml").read_text(encoding="utf-8"))
    assert "vars.CLAUDE_REVIEW_ENABLED == 'true'" in review["jobs"]["review"]["if"]


def test_review_caller_takes_infisical_coordinates_from_variables():
    review = yaml.safe_load((WORKFLOWS / "claude-code-review.yml").read_text(encoding="utf-8"))
    inputs = review["jobs"]["review"]["with"]
    assert inputs["infisical-domain"] == "${{ vars.INFISICAL_DOMAIN }}"
    assert inputs["infisical-project-slug"] == "${{ vars.INFISICAL_PROJECT_SLUG }}"


def test_no_workflow_input_is_a_literal_url_or_coordinate():
    for path in _workflow_files():
        text = path.read_text(encoding="utf-8")
        assert not re.search(r"^\s*infisical-[\w-]+:\s*[^$\s#]", text, re.MULTILINE), path.name
        assert not re.search(r"^\s*[\w-]+:\s*[\"']?https?://", text, re.MULTILINE), path.name


def test_no_tracked_text_file_names_an_infisical_host():
    tracked = subprocess.run(
        ["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True
    ).stdout.splitlines()
    host = re.compile(r"infisical\.[a-z0-9-]+\.[a-z]{2,}", re.IGNORECASE)
    for name in tracked:
        text = (ROOT / name).read_text(encoding="utf-8", errors="ignore")
        assert not host.search(text), f"{name} names an Infisical host"


def _run_gate(result: str) -> int:
    gate = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))["jobs"]["ci-ok"]
    step = gate["steps"][0]
    results = step["env"]["RESULTS"].replace("${{ needs.python.result }}", result)
    return subprocess.run(
        ["bash", "-c", step["run"]],
        env={"RESULTS": results, "PATH": os.environ["PATH"]},
        capture_output=True,
        text=True,
    ).returncode


def test_gate_script_fails_on_failure_and_cancelled_and_passes_otherwise():
    assert _run_gate("failure") == 1
    assert _run_gate("cancelled") == 1
    assert _run_gate("success") == 0
    assert _run_gate("skipped") == 0


def test_scaffold_carries_the_same_pin_as_this_repo():
    commit = re.compile(r"datacrew-space/ci-workflows/\.github/workflows/[\w.-]+@([0-9a-f]{40})")

    def pins(directory: Path) -> set[str]:
        found: set[str] = set()
        for path in (directory / ".github" / "workflows").glob("*.yml"):
            found.update(commit.findall(path.read_text(encoding="utf-8")))
        return found

    assert len(pins(ROOT)) == 1
    assert pins(ROOT / "scaffold" / "app") == pins(ROOT)
