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


@pytest.mark.parametrize("condition", ["${{ !always() }}", "always() && false", "${{ always() && vars.X }}"])
def test_gate_with_negated_or_compound_always_is_named(instance, condition):
    _edit(instance, "ci.yml", "    if: always()", f"    if: {condition}")
    assert any("always()" in d.difference for d in check(instance))


def test_gate_with_a_hand_kept_results_list_is_named(instance):
    text = _wf(instance, "ci.yml").read_text(encoding="utf-8")
    start = text.index("    steps:", text.index("  ci-ok:"))
    legacy = (
        "    steps:\n"
        "      - name: legacy\n"
        "        env:\n"
        "          RESULTS: |\n"
        "            python=${{ needs.python.result }}\n"
        '        run: echo "$RESULTS"\n'
    )
    _wf(instance, "ci.yml").write_text(text[:start] + legacy, encoding="utf-8", newline="\n")
    drift = check(instance)
    assert any("failure" in d.difference and "cancelled" in d.difference for d in drift)


def test_gate_that_does_not_fail_on_cancelled_is_named(instance):
    _edit(instance, "ci.yml", " || contains(needs.*.result, 'cancelled')", "")
    assert any("cancelled" in d.difference for d in check(instance))


GATE_IF = "if: ${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}"


def test_gate_condition_with_and_instead_of_or_is_named(instance):
    _edit(instance, "ci.yml", "'failure') || contains", "'failure') && contains")
    assert any("exact condition" in d.difference for d in check(instance))


def test_gate_step_that_exits_0_is_named(instance):
    _edit(instance, "ci.yml", "          exit 1", "          exit 0")
    assert any("exit 1" in d.difference for d in check(instance))


def test_gate_step_with_continue_on_error_is_named(instance):
    _edit(instance, "ci.yml", GATE_IF, f"{GATE_IF}\n        continue-on-error: true")
    assert any("continue-on-error" in d.difference for d in check(instance))


@pytest.mark.parametrize(
    "content",
    ["", "jobs: {}\n", "name: Claude Code Review\njobs:\n  review:\n    runs-on: x\n"],
    ids=["empty", "jobs-empty", "job-without-call"],
)
def test_emptied_review_caller_is_named(instance, content):
    _wf(instance, "claude-code-review.yml").write_text(content, encoding="utf-8", newline="\n")
    drift = check(instance)
    assert [d.file for d in drift] == [".github/workflows/claude-code-review.yml"]
    assert "claude-code-review.yml" in drift[0].difference and "no job calls" in drift[0].difference


def test_differently_cased_owner_cannot_bypass_the_pin_check(instance):
    review = _wf(instance, "claude-code-review.yml").read_text(encoding="utf-8")
    sha = SHA.search(review).group(1)
    _edit(instance, "claude-code-review.yml", "datacrew-space/ci-workflows/", "DataCrew-Space/CI-Workflows/")
    _edit(instance, "claude-code-review.yml", f"tooling-ref: {sha}", "tooling-ref: main")
    assert any(d.difference.startswith("tooling-ref `main`") for d in check(instance))


def test_differently_cased_owner_cannot_bypass_the_input_check(instance):
    review = _wf(instance, "claude-code-review.yml").read_text(encoding="utf-8")
    line = next(line for line in review.splitlines() if line.strip().startswith("infisical-domain:"))
    _edit(instance, "claude-code-review.yml", "datacrew-space/ci-workflows/", "DataCrew-Space/ci-workflows/")
    _edit(instance, "claude-code-review.yml", line + "\n", "")
    assert any("infisical-domain" in d.difference for d in check(instance))


def test_step_level_use_of_a_ci_workflows_action_is_pin_checked(instance):
    _wf(instance, "other.yml").write_text(
        "on: push\n"
        "jobs:\n"
        "  x:\n"
        "    runs-on: ubuntu-latest\n"
        "    steps:\n"
        "      - uses: datacrew-space/ci-workflows/.github/actions/thing@main\n",
        encoding="utf-8",
        newline="\n",
    )
    drift = check(instance)
    assert [(d.file, d.difference.startswith("uses `main`")) for d in drift] == [(".github/workflows/other.yml", True)]


def test_secrets_inherit_passes_the_required_secrets(instance):
    path = _wf(instance, "claude-code-review.yml")
    text = path.read_text(encoding="utf-8")
    start = text.index("    secrets:")
    path.write_text(text[:start] + "    secrets: inherit\n", encoding="utf-8", newline="\n")
    assert check(instance) == []


def test_missing_secret_is_still_named(instance):
    _edit(instance, "claude-code-review.yml", "      INFISICAL_CLIENT_ID:", "      OTHER_ID:")
    assert any("INFISICAL_CLIENT_ID" in d.difference for d in check(instance))


@pytest.mark.parametrize("content", ["", "# nothing here\n"])
def test_empty_unrelated_workflow_is_skipped(instance, content):
    _wf(instance, "other.yml").write_text(content, encoding="utf-8", newline="\n")
    assert check(instance) == []


def test_empty_gate_file_is_reported_not_raised(instance):
    _wf(instance, "ci.yml").write_text("", encoding="utf-8", newline="\n")
    assert [d.difference for d in check(instance)] == ["no `ci-ok` job"]


def test_caller_files_come_from_the_given_scaffold_dir(tmp_path):
    scaffold = tmp_path / "scaffold" / ".github" / "workflows"
    scaffold.mkdir(parents=True)
    (scaffold / "extra.yml").write_text("on: push\njobs: {}\n", encoding="utf-8")
    repo = tmp_path / "repo"
    repo.mkdir()
    assert [d.file for d in check(repo, tmp_path / "scaffold")] == [".github/workflows/extra.yml"]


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
