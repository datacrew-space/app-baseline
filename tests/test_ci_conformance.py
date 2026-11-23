"""The conformance check: a fresh scaffold instance passes, each kind of drift is named, bad input raises."""

import re
import shutil
import subprocess
from pathlib import Path

import ci_conformance
import instantiate_scaffold
import pytest
from ci_conformance import Drift, NotACheckoutError, WorkflowParseError, check

ROOT = Path(__file__).resolve().parents[1]
SCAFFOLD = ROOT / "scaffold" / "app"
VARIANTS = [(True, False), (False, True), (True, True)]
SHA = re.compile(r"@([0-9a-f]{40})")


@pytest.fixture(params=VARIANTS, ids=["python", "node", "python+node"])
def instance(request, tmp_path) -> Path:
    python, node = request.param
    dest = tmp_path / "app"
    instantiate_scaffold.instantiate(dest, python=python, node=node)
    return dest


def _wf(repo: Path, name: str) -> Path:
    return repo / ".github" / "workflows" / name


def _edit(repo: Path, name: str, old: str, new: str) -> None:
    path = _wf(repo, name)
    text = path.read_text(encoding="utf-8")
    assert old in text, f"{old!r} not in {name}"
    path.write_text(text.replace(old, new, 1), encoding="utf-8", newline="\n")


def _differences(drift: list[Drift], file: str) -> str:
    return " | ".join(d.difference for d in drift if d.file == file)


def test_fresh_instance_has_no_drift(instance):
    assert check(instance) == []


def test_scaffold_source_has_no_drift():
    assert check(SCAFFOLD) == []


def test_missing_caller_is_named(instance):
    _wf(instance, "claude-code-review.yml").unlink()
    drift = check(instance)
    assert [d.file for d in drift] == [".github/workflows/claude-code-review.yml"]
    assert "missing" in drift[0].difference


def test_missing_workflows_directory_reports_every_caller(tmp_path):
    drift = check(tmp_path)
    assert {d.file for d in drift} == {
        ".github/workflows/ci.yml",
        ".github/workflows/claude-code-review.yml",
    }


def test_two_different_pins_are_named(instance):
    other = "1" * 40
    review = _wf(instance, "claude-code-review.yml").read_text(encoding="utf-8")
    old = SHA.search(review).group(1)
    _edit(instance, "claude-code-review.yml", f"claude-code-review.yml@{old}", f"claude-code-review.yml@{other}")
    drift = check(instance)
    assert drift, "two pins must be drift"
    assert all("pin" in d.difference for d in drift)
    assert any(other in d.difference and old in d.difference for d in drift)


def test_branch_pin_is_named(instance):
    _edit(instance, "claude-code-review.yml", "claude-code-review.yml@", "claude-code-review.yml@main #")
    drift = check(instance)
    assert any(d.difference.startswith("uses `main`") and "40-character commit" in d.difference for d in drift)
    assert {d.file for d in drift} == {".github/workflows/claude-code-review.yml"}


def test_branch_tooling_ref_is_named(instance):
    review = _wf(instance, "claude-code-review.yml").read_text(encoding="utf-8")
    sha = SHA.search(review).group(1)
    _edit(instance, "claude-code-review.yml", f"tooling-ref: {sha}", "tooling-ref: main")
    drift = check(instance)
    assert any(d.difference.startswith("tooling-ref `main`") for d in drift)


def test_missing_ci_ok_job_is_named(instance):
    path = _wf(instance, "ci.yml")
    text = path.read_text(encoding="utf-8")
    path.write_text(text.replace("ci-ok:", "gate:", 1), encoding="utf-8", newline="\n")
    drift = check(instance)
    assert [d.file for d in drift] == [".github/workflows/ci.yml"]
    assert "ci-ok" in drift[0].difference


def test_gate_that_does_not_wait_for_a_job_is_named(instance):
    _edit(instance, "ci.yml", "needs:\n      - ", "needs:\n      - not-a-job #")
    drift = check(instance)
    assert any("does not list job" in d.difference for d in drift)
    assert {d.file for d in drift} == {".github/workflows/ci.yml"}


def test_gate_without_always_is_named(instance):
    _edit(instance, "ci.yml", "    if: always()", "    if: success()")
    assert any("always()" in d.difference for d in check(instance))


def test_missing_required_input_is_named(instance):
    review = _wf(instance, "claude-code-review.yml").read_text(encoding="utf-8")
    line = next(line for line in review.splitlines() if line.strip().startswith("infisical-domain:"))
    _edit(instance, "claude-code-review.yml", line + "\n", "")
    drift = check(instance)
    assert any("infisical-domain" in d.difference for d in drift)


def test_unreadable_or_missing_checkout_raises(tmp_path):
    with pytest.raises(NotACheckoutError):
        check(tmp_path / "does-not-exist")
    file = tmp_path / "file"
    file.write_text("x", encoding="utf-8")
    with pytest.raises(NotACheckoutError):
        check(file)


def test_unparseable_workflow_raises_naming_the_file(tmp_path):
    shutil.copytree(SCAFFOLD, tmp_path / "r")
    _wf(tmp_path / "r", "ci.yml").write_text("jobs: [unclosed\n", encoding="utf-8")
    with pytest.raises(WorkflowParseError, match="ci.yml"):
        check(tmp_path / "r")


def test_check_module_reads_files_only():
    source = Path(ci_conformance.__file__).read_text(encoding="utf-8")
    for banned in ("subprocess", "socket", "urllib", "requests", "http.client", "os.environ"):
        assert not re.search(rf"^\s*(import|from)\s+{re.escape(banned)}", source, re.MULTILINE), banned
    assert "gh " not in source


def test_cli_exits_0_on_a_fresh_instance(instance, capsys):
    assert ci_conformance.main([str(instance)]) == 0
    assert "no drift" in capsys.readouterr().out


def test_cli_exits_1_and_prints_file_and_difference(instance, capsys):
    _wf(instance, "claude-code-review.yml").unlink()
    assert ci_conformance.main([str(instance)]) == 1
    out = capsys.readouterr().out
    assert ".github/workflows/claude-code-review.yml" in out
    assert "missing" in out


def test_cli_exits_2_on_unusable_input(tmp_path, capsys):
    assert ci_conformance.main([str(tmp_path / "nope")]) == 2
    assert "nope" in capsys.readouterr().err


def test_instances_pass_actionlint(instance):
    result = subprocess.run(
        [
            "uvx",
            "--from",
            "actionlint-py==1.7.12.24",
            "actionlint",
            *sorted(str(p) for p in (instance / ".github" / "workflows").glob("*.yml")),
        ],
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, result.stdout + result.stderr
