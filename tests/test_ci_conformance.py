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
    instantiate_scaffold.instantiate(dest, python=python, node=node, vendor=dict)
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
    assert {d.file for d in drift} == {".github/workflows/ci.yml"}
    assert any("no `ci-ok` job" in d.difference for d in drift)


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


GATE_IF = (
    "if: ${{ needs.runner.result != 'success' || contains(needs.*.result, 'failure')"
    " || contains(needs.*.result, 'cancelled') }}"
)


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
    assert {d.file for d in drift} == {".github/workflows/claude-code-review.yml"}
    assert any("claude-code-review.yml" in d.difference and "no job calls" in d.difference for d in drift)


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
    assert "no `ci-ok` job" in [d.difference for d in check(instance)]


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


def _only(drift: list[Drift], file: str = "ci.yml") -> str:
    assert {d.file for d in drift} == {f".github/workflows/{file}"}, drift
    return _differences(drift, f".github/workflows/{file}")


def _own_job(instance: Path) -> str:
    return "python" if "python-ci.yml" in _wf(instance, "ci.yml").read_text(encoding="utf-8") else "node"


def test_job_that_bypasses_the_selector_is_named(instance):
    job = _own_job(instance)
    if job == "python":
        _edit(instance, "ci.yml", "runs-on: ${{ needs.runner.outputs.runs-on }}", "runs-on: '\"ubuntu-24.04\"'")
    else:
        _edit(instance, "ci.yml", "runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}", "runs-on: ubuntu-24.04")
    assert f"job `{job}` does not take its runner from the selector" in _only(check(instance))


def test_review_caller_that_bypasses_the_selector_is_named(instance):
    _edit(
        instance,
        "claude-code-review.yml",
        "runs-on: ${{ needs.runner.outputs.runs-on }}",
        "runs-on: '\"ubuntu-24.04\"'",
    )
    assert "job `review` does not take its runner" in _only(check(instance), "claude-code-review.yml")


def test_job_that_does_not_need_the_selector_is_named(instance):
    job = _own_job(instance)
    _edit(instance, "ci.yml", f"  {job}:\n    needs: runner\n", f"  {job}:\n")
    assert f"job `{job}` uses the selector output but does not need `runner`" in _only(check(instance))


@pytest.mark.parametrize("key", ["tooling-ref", "trusted-runs-on", "trusted-actors"])
@pytest.mark.parametrize("file", ["ci.yml", "claude-code-review.yml"])
def test_selector_without_an_input_is_named(instance, file, key):
    text = _wf(instance, file).read_text(encoding="utf-8")
    start = text.index("  runner:\n")
    line = next(line for line in text[start:].splitlines() if line.strip().startswith(f"{key}:"))
    _edit(instance, file, line + "\n", "")
    assert f"job `runner` calls select-runner.yml without input `{key}`" in _differences(
        check(instance), f".github/workflows/{file}"
    )


@pytest.mark.parametrize("file", ["ci.yml", "claude-code-review.yml"])
def test_file_without_the_selector_job_is_named(instance, file):
    _edit(instance, file, "  runner:\n", "  other:\n")
    assert "no job `runner` calls select-runner.yml" in _differences(check(instance), f".github/workflows/{file}")


def test_direct_self_hosted_label_is_named(instance):
    _edit(
        instance,
        "ci.yml",
        "  ci-ok:",
        "  extra:\n    runs-on: [self-hosted, linux]\n    steps:\n      - run: id\n\n  ci-ok:",
    )
    out = _only(check(instance))
    assert "outside the selector" in out and "job `extra` does not take its runner" in out


def test_direct_use_of_the_runner_variable_is_named(instance):
    _edit(
        instance,
        "claude-code-review.yml",
        "runs-on: ${{ needs.runner.outputs.runs-on }}",
        "runs-on: ${{ vars.CI_RUNS_ON }}",
    )
    assert "outside the selector" in _only(check(instance), "claude-code-review.yml")


def test_gate_without_the_runner_clause_is_named(instance):
    _edit(instance, "ci.yml", "needs.runner.result != 'success' || ", "")
    assert "exact condition" in _only(check(instance))


SELECTED = "    runs-on: ${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}\n    timeout-minutes: 5"


def test_gate_on_the_selected_runner_is_accepted(instance):
    assert SELECTED in _wf(instance, "ci.yml").read_text(encoding="utf-8")
    assert not _differences(check(instance), "ci.yml")


def test_gate_on_plain_ubuntu_latest_is_accepted(instance):
    _edit(instance, "ci.yml", SELECTED, "    runs-on: ubuntu-latest\n    timeout-minutes: 5")
    assert not _differences(check(instance), "ci.yml")


@pytest.mark.parametrize(
    "runs_on",
    [
        "${{ fromJSON(needs.runner.outputs.runs-on) }}",
        "${{ fromJSON(needs.runner.outputs.runs-on || '\"self-hosted\"') }}",
        "${{ vars.CI_RUNS_ON }}",
        "self-hosted",
    ],
)
def test_gate_on_any_other_runner_is_named(instance, runs_on):
    _edit(instance, "ci.yml", SELECTED, f"    runs-on: {runs_on}\n    timeout-minutes: 5")
    assert "does not run on `ubuntu-latest` or the selector's runner" in _only(check(instance))


def test_gate_that_does_not_need_the_selector_is_named(instance):
    path = _wf(instance, "ci.yml")
    text = path.read_text(encoding="utf-8")
    start = text.index("  ci-ok:")
    gate = text[start:].replace("      - runner\n", "", 1).replace("[runner, ", "[", 1)
    path.write_text(text[:start] + gate, encoding="utf-8", newline="\n")
    assert "does not list job(s) in needs: runner" in _only(check(instance))


def _write(repo: Path, name: str, text: str) -> None:
    _wf(repo, name).write_text(text, encoding="utf-8", newline="\n")


def _other(body: str) -> str:
    return "on: push\njobs:\n" + body


@pytest.mark.parametrize("name", ["runner", "ci-ok"])
def test_runner_or_ci_ok_job_in_another_file_is_judged_like_any_job(instance, name):
    _write(instance, "other.yml", _other(f"  {name}:\n    runs-on: [linux]\n    steps:\n      - run: id\n"))
    assert f"job `{name}` does not take its runner from the selector" in _only(check(instance), "other.yml")


def test_runner_job_calling_another_shared_workflow_is_drift(instance):
    _edit(instance, "ci.yml", "select-runner.yml@", "claude-code-review.yml@")
    assert "no job `runner` calls select-runner.yml" in _differences(check(instance), ".github/workflows/ci.yml")


def test_runner_job_with_a_direct_runs_on_in_another_file_is_judged_like_any_job(instance):
    body = "  runner:\n    uses: ./.github/workflows/x.yml\n    with:\n      runs-on: '[\"linux\"]'\n"
    _write(instance, "other.yml", _other(body))
    assert "job `runner` does not take its runner from the selector" in _only(check(instance), "other.yml")


@pytest.mark.parametrize(
    "uses",
    [
        "datacrew-space/ci-workflows/.github/workflows/claude-mention.yml@PIN",
        "./.github/workflows/x.yml",
        "other-org/repo/.github/workflows/y.yml@v1",
    ],
)
def test_any_reusable_workflow_with_a_direct_runs_on_is_named(instance, uses):
    pin = SHA.search(_wf(instance, "ci.yml").read_text(encoding="utf-8")).group(1)
    body = f'  x:\n    uses: {uses.replace("PIN", pin)}\n    with:\n      runs-on: \'["self-hosted","linux"]\'\n'
    _write(instance, "other.yml", _other(body))
    found = _differences(check(instance), ".github/workflows/other.yml")
    assert "job `x` does not take its runner from the selector" in found


def test_reusable_workflow_with_the_selector_output_needs_the_selector(instance):
    body = "  x:\n    uses: ./.github/workflows/x.yml\n    with:\n      runs-on: ${{ needs.runner.outputs.runs-on }}\n"
    _write(instance, "other.yml", _other(body))
    assert "does not need `runner`" in _only(check(instance), "other.yml")


def test_hosted_json_runs_on_of_a_reusable_workflow_conforms(instance):
    body = "  x:\n    uses: ./.github/workflows/x.yml\n    with:\n      runs-on: '\"ubuntu-latest\"'\n"
    _write(instance, "other.yml", _other(body))
    assert check(instance) == []


@pytest.mark.parametrize(
    "runs_on",
    ["${{ matrix.os }}", "[ubuntu-latest]", "{group: pool}", "${{ inputs.runner }}"],
    ids=["matrix", "list", "group", "input"],
)
def test_job_name_or_matrix_runs_on_in_a_non_ci_file_is_named(instance, runs_on):
    _write(instance, "other.yml", _other(f"  x:\n    runs-on: {runs_on}\n    steps:\n      - run: id\n"))
    assert "job `x` does not take its runner from the selector" in _only(check(instance), "other.yml")


def test_job_without_runs_on_or_uses_is_not_a_runner(instance):
    _write(instance, "other.yml", _other("  x:\n    steps: []\n"))
    assert check(instance) == []


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("trusted-runs-on", "'[\"self-hosted\"]'"),
        ("trusted-actors", "${{ github.actor }}"),
        ("trusted-actors", "'[\"trusted-user\"]'"),
        ("trusted-runs-on", "${{ vars.CI_RUNS_ON || 'x' }}"),
    ],
)
@pytest.mark.parametrize("file", ["ci.yml", "claude-code-review.yml"])
def test_selector_input_that_is_not_the_variable_is_named(instance, file, key, value):
    text = _wf(instance, file).read_text(encoding="utf-8")
    start = text.index("  runner:\n")
    line = next(line for line in text[start:].splitlines() if line.strip().startswith(f"{key}:"))
    _edit(instance, file, line, f"      {key}: {value}")
    assert f"input `{key}` is not exactly" in _differences(check(instance), f".github/workflows/{file}")


# --- the optional CI-app callers -------------------------------------------------------------------------------

DISPATCH = "dispatch-ready-issues.yml"
READY = "ready-when-green.yml"


def _file(file: str) -> str:
    return f".github/workflows/{file}"


def test_fresh_instance_has_both_ci_app_callers_and_conforms_when_they_are_required(instance):
    assert _wf(instance, DISPATCH).is_file() and _wf(instance, READY).is_file()
    assert check(instance, require_apps=True) == []


def test_missing_ci_app_callers_are_not_drift_unless_required(instance):
    _wf(instance, DISPATCH).unlink()
    _wf(instance, READY).unlink()
    assert check(instance) == []
    drift = check(instance, require_apps=True)
    assert {d.file for d in drift} == {_file(DISPATCH), _file(READY)}
    assert all("missing" in d.difference for d in drift)
    assert len(ci_conformance.notes(instance)) == 2


def test_cli_prints_a_note_for_a_missing_optional_caller_and_stays_green(instance, capsys):
    _wf(instance, READY).unlink()
    assert ci_conformance.main([str(instance)]) == 0
    assert "ready-when-green.yml: not present" in capsys.readouterr().err
    assert ci_conformance.main([str(instance), "--require-ci-apps"]) == 1


def test_dispatcher_that_is_not_off_by_default_is_named(instance):
    _edit(instance, DISPATCH, "vars.ISSUE_DISPATCH_ENABLED == 'true' && (", "true && (")
    assert "not off unless `vars.ISSUE_DISPATCH_ENABLED == 'true'`" in _only(check(instance), DISPATCH)


def test_ready_caller_that_is_not_off_by_default_is_named(instance):
    _edit(instance, READY, "vars.READY_WHEN_GREEN_ENABLED == 'true' &&", "")
    assert "not off unless `vars.READY_WHEN_GREEN_ENABLED == 'true'`" in _only(check(instance), READY)


@pytest.mark.parametrize("scope", ["issues: write", "checks: read", "actions: read", "statuses: read"])
def test_dispatcher_missing_a_permission_is_named(instance, scope):
    _edit(instance, DISPATCH, f"      {scope}\n", "")
    assert f"does not grant `{scope.replace(': ', ': ')}`" in _only(check(instance), DISPATCH)


def test_dispatcher_pin_that_differs_is_named(instance):
    _edit(instance, DISPATCH, "tooling-ref: ", "tooling-ref: " + "2" * 40 + " #")
    assert any("pin" in d.difference for d in check(instance))


def test_dispatcher_on_the_selector_runner_is_named(instance):
    _edit(instance, DISPATCH, "runs-on: '\"ubuntu-24.04\"'", "runs-on: ${{ needs.runner.outputs.runs-on }}")
    assert "must be a hosted label" in _only(check(instance), DISPATCH)


def test_dispatcher_that_names_the_runner_variable_is_named(instance):
    _edit(instance, DISPATCH, "runs-on: '\"ubuntu-24.04\"'", "runs-on: ${{ vars.CI_RUNS_ON }}")
    out = _only(check(instance), DISPATCH)
    assert "must be a hosted label" in out and "CI_RUNS_ON" in out


@pytest.mark.parametrize("name", ["INFISICAL_AGENT_CLIENT_ID", "INFISICAL_CLIENT_SECRET"])
def test_dispatcher_missing_an_infisical_secret_is_named(instance, name):
    _edit(instance, DISPATCH, f"      {name}: ${{{{ secrets.{name} }}}}\n", "")
    assert f"without secret `{name}`" in _only(check(instance), DISPATCH)


def test_ready_caller_missing_infisical_coordinates_is_named(instance):
    _edit(instance, READY, "      infisical-domain: ${{ vars.INFISICAL_DOMAIN }}\n", "")
    assert "uses Infisical without input `infisical-domain`" in _only(check(instance), READY)


def test_github_secret_source_needs_the_github_secrets(instance):
    _edit(instance, READY, "      secret-source: infisical\n", "")
    assert "without secret `READY_APP_ID`" in _only(check(instance), READY)


def test_ready_caller_with_another_ci_workflow_name_is_named(instance):
    _edit(instance, READY, "workflows: [CI]", "workflows: [Build]")
    assert "does not list the CI workflow `CI`" in _only(check(instance), READY)


def test_ready_caller_that_checks_out_pull_request_code_is_named(instance):
    path = _wf(instance, READY)
    text = path.read_text(encoding="utf-8")
    path.write_text(
        text + "  grab:\n    runs-on: ubuntu-24.04\n    steps:\n      - uses: actions/checkout@v4\n",
        encoding="utf-8",
        newline="\n",
    )
    out = _differences(check(instance), _file(READY))
    assert "has a step with `uses:`" in out and "calls something other than" in out


def test_review_caller_without_the_dispatcher_bot_is_named(instance):
    _edit(instance, "claude-code-review.yml", "ci-implementer,", "")
    assert "lacks `ci-implementer`" in _only(check(instance), "claude-code-review.yml")


def test_review_caller_without_the_ready_bot_is_named(instance):
    _edit(instance, "claude-code-review.yml", ",ci-review-orchestrator", "")
    assert "lacks `ci-review-orchestrator`" in _only(check(instance), "claude-code-review.yml")


def test_allowed_bots_are_not_required_when_the_app_callers_are_absent(instance):
    _wf(instance, DISPATCH).unlink()
    _wf(instance, READY).unlink()
    _edit(instance, "claude-code-review.yml", "      allowed-bots: ci-implementer,ci-review-orchestrator\n", "")
    drift = check(instance)
    assert not [d for d in drift if "`allowed-bots` lacks" in d.difference]  # only the scaffold difference remains
    assert {d.field for d in drift} == {"jobs.review.with.allowed-bots"}


def test_off_notice_job_is_judged(instance):
    _edit(instance, "claude-code-review.yml", "    permissions: {}\n", "    permissions:\n      contents: read\n")
    assert "must have `permissions: {}`" in _only(check(instance), "claude-code-review.yml")


def test_off_notice_job_with_a_checkout_is_named(instance):
    _edit(
        instance,
        "claude-code-review.yml",
        "    steps:\n      - name: Say that the code reviewer is off\n",
        "    steps:\n      - uses: actions/checkout@v4\n      - name: Say that the code reviewer is off\n",
    )
    assert "must not check out code" in _only(check(instance), "claude-code-review.yml")


def test_off_notice_job_on_a_self_hosted_label_is_named(instance):
    _edit(
        instance,
        "claude-code-review.yml",
        "    runs-on: ubuntu-24.04\n    timeout-minutes: 2",
        "    runs-on: [linux]\n    timeout-minutes: 2",
    )
    assert "must run steps on a hosted" in _differences(check(instance), _file("claude-code-review.yml"))


def test_review_gate_that_is_off_unless_true_is_recognised(instance):
    for _ in range(2):  # the runner job and the review job
        _edit(instance, "claude-code-review.yml", "!= 'false' &&", "== 'true' &&")
    drift = check(instance)
    assert not [d for d in drift if "gate is not recognised" in d.difference]
    assert {d.field for d in drift} == {"jobs.runner.if", "jobs.review.if"}  # the scaffold's gate is the other one


@pytest.mark.parametrize("gate", ["vars.CI_CODE_REVIEWER_ENABLED", "vars.CI_CODE_REVIEWER_ENABLED == 'maybe'", "true"])
def test_review_gate_that_is_not_recognised_is_named(instance, gate):
    _edit(instance, "claude-code-review.yml", "vars.CI_CODE_REVIEWER_ENABLED != 'false' &&", f"{gate} &&")
    _edit(instance, "claude-code-review.yml", "vars.CI_CODE_REVIEWER_ENABLED != 'false' &&", f"{gate} &&")
    assert "gate is not recognised" in _differences(check(instance), ".github/workflows/claude-code-review.yml")


def _review_gate_drift(instance: Path) -> str:
    return " | ".join(d.difference for d in check(instance) if "gate is not recognised" in d.difference)


@pytest.mark.parametrize("review_gate", ["!= 'false'", "== 'true'"])
def test_review_gate_is_read_only_from_the_job_that_calls_the_shared_review(instance, review_gate):
    """The off notice's gate is the opposite of the review's; neither it nor the runner job decides the result."""
    path = _wf(instance, "claude-code-review.yml")
    text = path.read_text(encoding="utf-8")
    notice_gate = "== 'false'" if review_gate == "!= 'false'" else "!= 'true'"
    text = text.replace("!= 'false'", review_gate)
    text = text.replace("== 'false' &&", f"{notice_gate} &&")
    path.write_text(text, encoding="utf-8", newline="\n")
    assert _review_gate_drift(instance) == ""
    # A runner with a gate nobody recognises does not matter, and a bad gate on the review job still does.
    _edit(instance, "claude-code-review.yml", f"vars.CI_CODE_REVIEWER_ENABLED {review_gate} &&", "vars.X &&")
    _edit(instance, "claude-code-review.yml", f"vars.CI_CODE_REVIEWER_ENABLED {review_gate} &&", "vars.Y &&")
    assert "job `review` gate is not recognised" in _review_gate_drift(instance)
    assert "job `runner`" not in _review_gate_drift(instance)
    assert "review-off-notice" not in _review_gate_drift(instance)


# --- the optional pr-title caller ----------------------------------------------------------------------------------

PR_TITLE = "pr-title.yml"
EXAMPLE_RUNS_ON = "'${{ vars.CI_RUNS_ON || '\"ubuntu-latest\"' }}'"


def test_fresh_instance_carries_the_pr_title_caller_and_has_no_drift(instance):
    assert _wf(instance, PR_TITLE).is_file()
    assert check(instance) == []


def test_a_repo_without_the_pr_title_caller_is_not_drift(instance):
    _wf(instance, PR_TITLE).unlink()
    assert check(instance) == []


def test_pr_title_caller_that_takes_the_runner_from_the_variable_is_drift(instance):
    """ci-workflows' own example puts `vars.CI_RUNS_ON` in `runs-on`; the by-actor rule rejects that."""
    _edit(instance, PR_TITLE, "runs-on: '\"ubuntu-latest\"'", "runs-on: ${{ vars.CI_RUNS_ON || '\"ubuntu-latest\"' }}")
    text = _differences(check(instance), ".github/workflows/pr-title.yml")
    assert "does not take its runner from the selector" in text
    assert "names `CI_RUNS_ON`" in text


def test_pr_title_caller_pin_is_checked_with_the_others(instance):
    _edit(instance, PR_TITLE, "pr-title.yml@", "pr-title.yml@main #")
    assert "is not a 40-character commit" in _differences(check(instance), ".github/workflows/pr-title.yml")


# --- a pin that is not the scaffold's -----------------------------------------------------------------------------

OTHER_SHA = "2" * 40


def _repin_all(repo: Path, new: str) -> None:
    for path in (repo / ".github" / "workflows").glob("*.yml"):
        text = path.read_text(encoding="utf-8")
        path.write_text(re.sub(r"(?<=[@ ])[0-9a-f]{40}\b", new, text), encoding="utf-8", newline="\n")


def test_every_pin_moved_to_another_commit_is_not_drift(instance):
    _repin_all(instance, OTHER_SHA)
    assert OTHER_SHA in _wf(instance, "ci.yml").read_text(encoding="utf-8")
    assert check(instance) == []


def test_a_short_sha_is_drift(instance):
    _repin_all(instance, OTHER_SHA[:7])
    assert "is not a 40-character commit" in _differences(check(instance), ".github/workflows/ci.yml")


def test_tooling_ref_that_differs_from_the_uses_of_its_own_job_is_named(instance):
    _edit(instance, "ci.yml", "      tooling-ref: ", f"      tooling-ref: {OTHER_SHA} #")
    texts = _differences(check(instance), ".github/workflows/ci.yml")
    assert "`tooling-ref`" in texts and "differs from the `uses:` pin of its own job" in texts


def test_tooling_ref_that_differs_is_named_in_a_file_that_is_not_the_scaffolds(tmp_path):
    """Job `b` disagrees with itself; the rule names it by job, not only as one more pin."""
    repo = tmp_path / "repo"
    (repo / ".github" / "workflows").mkdir(parents=True)
    path = repo / ".github" / "workflows" / "x.yml"
    path.write_text(
        "jobs:\n  a:\n    uses: datacrew-space/ci-workflows/.github/workflows/python-ci.yml@"
        + "1" * 40
        + "\n    with:\n      tooling-ref: "
        + "1" * 40
        + "\n  b:\n    uses: datacrew-space/ci-workflows/.github/workflows/python-ci.yml@"
        + "1" * 40
        + "\n    with:\n      tooling-ref: "
        + OTHER_SHA
        + "\n",
        encoding="utf-8",
    )
    assert "differs from the `uses:` pin of its own job" in _differences(check(repo), ".github/workflows/x.yml")


def test_files_each_consistent_but_on_different_commits_are_drift(instance):
    path = _wf(instance, "claude-code-review.yml")
    text = path.read_text(encoding="utf-8")
    path.write_text(re.sub(r"(?<=[@ ])[0-9a-f]{40}\b", OTHER_SHA, text), encoding="utf-8", newline="\n")
    texts = " | ".join(d.difference for d in check(instance))
    assert "differs from the other pin(s)" in texts


# --- `select-runs-on`: the selector job's own pool -----------------------------------------------------------------

SELECT_RUNS_ON = "select-runs-on: ${{ vars.CI_RUNS_ON }}"
CI_ONLY = ".github/workflows/ci.yml"
REVIEW_FILE = "claude-code-review.yml"
REVIEW_PATH = ".github/workflows/claude-code-review.yml"


@pytest.mark.parametrize("file", ["ci.yml", "claude-code-review.yml"])
def test_scaffold_selector_passes_its_own_pool_and_conforms(instance, file):
    assert SELECT_RUNS_ON in _wf(instance, file).read_text(encoding="utf-8")
    assert check(instance) == []


def test_selector_without_select_runs_on_is_not_drift(instance):
    """A repo adopted before the input existed stays green."""
    _edit(instance, "ci.yml", f"      {SELECT_RUNS_ON}\n", "")
    assert check(instance) == []


def test_variable_as_a_jobs_runs_on_is_still_drift(instance):
    _edit(
        instance,
        "ci.yml",
        "runs-on: ${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}",
        "runs-on: ${{ vars.CI_RUNS_ON }}",
    )
    assert "names `CI_RUNS_ON`" in _differences(check(instance), CI_ONLY)


def test_variable_as_a_shared_jobs_runs_on_input_is_still_drift(instance):
    _edit(instance, REVIEW_FILE, "runs-on: ${{ needs.runner.outputs.runs-on }}", "runs-on: ${{ vars.CI_RUNS_ON }}")
    text = _differences(check(instance), REVIEW_PATH)
    assert "names `CI_RUNS_ON`" in text and "does not take its runner from the selector" in text


def test_select_runs_on_on_a_job_that_is_not_the_selector_is_drift(instance):
    _edit(
        instance,
        REVIEW_FILE,
        "runs-on: ${{ needs.runner.outputs.runs-on }}",
        f"runs-on: ${{{{ needs.runner.outputs.runs-on }}}}\n      {SELECT_RUNS_ON}",
    )
    assert "names `CI_RUNS_ON`" in _differences(check(instance), REVIEW_PATH)


@pytest.mark.parametrize(
    "value", ['\'["self-hosted","linux"]\'', "${{ vars.CI_RUNS_ON || 'x' }}", "${{ vars.CI_RUNS_ON_OTHER }}"]
)
def test_selector_select_runs_on_that_is_not_exactly_the_variable_is_drift(instance, value):
    _edit(instance, "ci.yml", SELECT_RUNS_ON, f"select-runs-on: {value}")
    assert "names `CI_RUNS_ON`" in _differences(check(instance), CI_ONLY)


def test_select_runs_on_on_a_job_named_runner_that_is_not_the_selector_is_drift(instance):
    _edit(instance, "ci.yml", "select-runner.yml@", "python-ci.yml@")
    assert "names `CI_RUNS_ON`" in _differences(check(instance), CI_ONLY)


@pytest.fixture(params=[False, True], ids=["app", "library"])
def package(request, tmp_path) -> Path:
    dest = tmp_path / "package"
    instantiate_scaffold.instantiate(dest, python=True, node=False, vendor=dict, library=request.param)
    return dest


def test_the_publish_caller_conforms_in_both_profiles_and_is_optional(package):
    assert _wf(package, "publish.yml").is_file()
    assert check(package) == []
    _wf(package, "publish.yml").unlink()
    assert check(package) == []


@pytest.mark.parametrize(
    ("old", "new", "part"),
    [
        ("vars.PYPI_PUBLISH_ENABLED == 'true'", "vars.PYPI_PUBLISH_ENABLED != 'false'", "`jobs.runner`"),
        ("types: [published]", "types: [created]", "`on`"),
        ("permissions: {}", "permissions: write-all", "`permissions`"),
        ("name: pypi", "name: release", "`jobs.publish`"),
        ("    steps:", "    steps:\n      - run: echo extra", "`jobs.publish`"),
        ("checks: read", "checks: read\n      id-token: write", "`jobs.build`"),
    ],
)
def test_an_edited_publish_caller_is_drift(package, old, new, part):
    _edit(package, "publish.yml", old, new)
    assert part in _differences(check(package), ".github/workflows/publish.yml")


def test_a_publish_caller_may_set_its_python_version_and_directory(package):
    old = "      runs-on: ${{ needs.runner.outputs.runs-on }}\n"
    _edit(package, "publish.yml", old, old + '      python-version: "3.14"\n      working-directory: python\n')
    assert check(package) == []


def test_the_publish_action_carries_the_same_pin(package):
    text = _wf(package, "publish.yml").read_text(encoding="utf-8")
    old = re.search(r"actions/publish-pypi@([0-9a-f]{40})", text).group(1)
    _edit(package, "publish.yml", f"actions/publish-pypi@{old}", "actions/publish-pypi@" + "1" * 40)
    assert any("1" * 40 in d.difference for d in check(package))


def test_a_publish_workflow_of_another_kind_is_not_compared(package):
    own = "on: workflow_dispatch\njobs:\n  image:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo image\n"
    _wf(package, "publish.yml").write_text(own, encoding="utf-8")
    assert check(package) == []


DOCKER_RELEASE = """name: Release builder image
on:
  push:
    tags: ["builder-v*"]
permissions:
  contents: read
jobs:
  publish:
    runs-on: [self-hosted, docker-release]
    steps:
      - run: docker build -t example .
"""


def _add_docker_file(repo: Path, text: str = DOCKER_RELEASE) -> None:
    _wf(repo, "release-builder.yml").write_text(text, encoding="utf-8")


def test_a_docker_release_file_may_name_its_own_runner(instance):
    """The one exemption: a Docker build needs a runner with a Docker daemon, which no pool has."""
    _add_docker_file(instance)
    assert check(instance) == []


def test_a_docker_release_file_on_another_label_is_drift(instance):
    _add_docker_file(instance, DOCKER_RELEASE.replace("docker-release", "cubby"))
    assert "does not run on `docker-release`" in _differences(check(instance), ".github/workflows/release-builder.yml")


def test_a_docker_release_file_still_may_not_name_the_ci_variable(instance):
    """The exemption covers its own `runs-on` label only; `vars.CI_RUNS_ON` anywhere else is drift."""
    _add_docker_file(instance, DOCKER_RELEASE + "    env:\n      POOL: ${{ vars.CI_RUNS_ON }}\n")
    assert "names `CI_RUNS_ON`" in _differences(check(instance), ".github/workflows/release-builder.yml")


def test_a_docker_release_file_needs_a_job_that_runs_at_all(instance):
    """A file whose only job never runs is not a Docker build; the exemption does not cover it."""
    _add_docker_file(instance, DOCKER_RELEASE.replace("    runs-on: [self-hosted, docker-release]\n", ""))
    assert check(instance) == []


def test_the_exemption_is_scoped_to_the_docker_file(instance):
    """The same literal label in any other file is still the drift it always was."""
    _add_docker_file(instance)
    _edit(
        instance,
        "ci.yml",
        "runs-on: ${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}",
        "runs-on: [self-hosted, docker-release]",
    )
    assert "names `CI_RUNS_ON`" in _differences(check(instance), CI_ONLY)
