"""Both workflow callers pin ci-workflows to the same 40-character commit, and CI has a ci-ok gate."""

import re
from pathlib import Path

import yaml

WORKFLOWS = Path(__file__).resolve().parents[1] / ".github" / "workflows"
USES = re.compile(r"datacrew-space/ci-workflows/\.github/workflows/[\w.-]+@(\S+)")
TOOLING_REF = re.compile(r"^\s*tooling-ref:\s*(\S+)\s*$", re.MULTILINE)
SHA = re.compile(r"[0-9a-f]{40}")


def _refs() -> set[str]:
    refs: set[str] = set()
    for path in WORKFLOWS.glob("*.yml"):
        text = path.read_text(encoding="utf-8")
        refs.update(USES.findall(text))
        refs.update(TOOLING_REF.findall(text))
    return refs


def test_both_callers_exist():
    assert {p.name for p in WORKFLOWS.glob("*.yml")} == {"ci.yml", "claude-code-review.yml"}


def test_every_pin_is_one_full_commit():
    refs = _refs()
    assert len(refs) == 1, f"expected one pinned commit, found {sorted(refs)}"
    assert SHA.fullmatch(next(iter(refs)))


def test_every_caller_pins_both_uses_and_tooling_ref():
    for path in WORKFLOWS.glob("*.yml"):
        text = path.read_text(encoding="utf-8")
        assert USES.search(text), f"{path.name} has no ci-workflows uses:"
        assert TOOLING_REF.search(text), f"{path.name} has no tooling-ref"


def test_ci_has_ci_ok_gate_that_needs_the_python_job():
    ci = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
    gate = ci["jobs"]["ci-ok"]
    assert gate["if"] == "always()"
    assert gate["needs"] == ["python"]


def test_review_job_is_off_unless_variable_is_true():
    review = yaml.safe_load((WORKFLOWS / "claude-code-review.yml").read_text(encoding="utf-8"))
    assert "vars.CLAUDE_REVIEW_ENABLED == 'true'" in review["jobs"]["review"]["if"]
