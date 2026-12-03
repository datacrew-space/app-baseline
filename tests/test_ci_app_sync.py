"""Sync of a repo's CI app callers with the scaffold: what is compared, the deviations file, the library variant."""

import json
import re
from pathlib import Path

import ci_conformance
import instantiate_scaffold
import pytest
import yaml
from ci_conformance import WorkflowParseError, check

ROOT = Path(__file__).resolve().parents[1]
REVIEW = "claude-code-review.yml"
DISPATCH = "dispatch-ready-issues.yml"
READY = "ready-when-green.yml"
SHA = re.compile(r"[0-9a-f]{40}")
OTHER = "1" * 40
DEVIATIONS = ".github/ci-app-deviations.yml"


@pytest.fixture
def instance(tmp_path) -> Path:
    dest = tmp_path / "app"
    instantiate_scaffold.instantiate(dest, python=True, node=False, vendor=dict)
    return dest


@pytest.fixture
def library(tmp_path) -> Path:
    dest = tmp_path / "lib"
    instantiate_scaffold.instantiate(dest, python=True, node=False, vendor=dict, library=True)
    return dest


def _path(repo: Path, name: str) -> Path:
    return repo / ".github" / "workflows" / name


def _edit(repo: Path, name: str, old: str, new: str) -> None:
    path = _path(repo, name)
    text = path.read_text(encoding="utf-8")
    assert old in text, f"{old!r} not in {name}"
    path.write_text(text.replace(old, new, 1), encoding="utf-8", newline="\n")


def _deviate(repo: Path, *entries: dict) -> None:
    (repo / DEVIATIONS).write_text(yaml.safe_dump(list(entries)), encoding="utf-8", newline="\n")


def _entry(workflow: str, field: str, value: str, reason: str = "because") -> dict:
    return {"workflow": workflow, "field": field, "value": value, "reason": reason}


def _fields(repo: Path) -> set[tuple[str, str | None]]:
    return {(d.file.rsplit("/", 1)[-1], d.field) for d in check(repo)}


def _texts(repo: Path) -> str:
    return " | ".join(d.difference for d in check(repo))


def _repin(repo: Path, new: str = OTHER) -> None:
    for path in (repo / ".github" / "workflows").glob("*.yml"):
        text = path.read_text(encoding="utf-8")
        path.write_text(SHA.sub(new, text), encoding="utf-8", newline="\n")


# --- in sync ------------------------------------------------------------------------------------------------------


def test_fresh_instance_is_in_sync_with_every_caller(instance):
    assert check(instance, require_apps=True) == []


def test_values_meant_to_vary_per_repo_are_not_compared(instance):
    _edit(
        instance,
        DISPATCH,
        "      secret-source: infisical",
        "      secret-source: infisical\n      setup-command: make setup",
    )
    _edit(instance, REVIEW, "      allowed-bots:", "      base-branch: develop\n      allowed-bots:")
    _edit(
        instance,
        REVIEW,
        "allowed-bots: ci-implementer,ci-review-orchestrator",
        "allowed-bots: ci-implementer,ci-review-orchestrator,other-bot",
    )
    assert check(instance, require_apps=True) == []


def test_secrets_inherit_is_in_sync(instance):
    text = _path(instance, READY).read_text(encoding="utf-8")
    head = text[: text.index("    secrets:")]
    _path(instance, READY).write_text(head + "    secrets: inherit\n", encoding="utf-8", newline="\n")
    assert check(instance, require_apps=True) == []


# --- what is compared: one negative per rule ----------------------------------------------------------------------


def test_a_pin_that_is_not_the_scaffolds_is_drift(instance):
    _repin(instance)
    assert {(f, field) for f, field in _fields(instance)} >= {(REVIEW, "pin"), (DISPATCH, "pin"), (READY, "pin")}
    assert OTHER in _texts(instance)


def test_a_review_gate_that_is_not_the_scaffolds_is_drift(instance):
    for _ in range(2):  # the runner job, then the review job
        _edit(instance, REVIEW, "!= 'false' && (github.event.action", "== 'true' && (github.event.action")
    assert {(REVIEW, "jobs.runner.if"), (REVIEW, "jobs.review.if")} <= _fields(instance)


def test_a_review_trigger_type_that_is_missing_is_drift(instance):
    _edit(instance, REVIEW, "reopened, edited]", "reopened]")
    assert (REVIEW, "on.pull_request") in _fields(instance)


def test_a_trigger_that_the_scaffold_lacks_is_drift(instance):
    _edit(instance, DISPATCH, "  workflow_dispatch:", "  push:\n  workflow_dispatch:")
    assert (DISPATCH, "on.push") in _fields(instance)


def test_a_trigger_that_is_removed_is_drift(instance):
    _edit(
        instance,
        DISPATCH,
        "  workflow_dispatch: # a manual sweep; point a scheduler here to cover a missed event\n",
        "",
    )
    assert (DISPATCH, "on.workflow_dispatch") in _fields(instance)


def test_the_on_key_is_read_although_yaml_parses_it_as_true(instance):
    assert True in yaml.safe_load(_path(instance, READY).read_text(encoding="utf-8"))
    _edit(instance, READY, "    types: [completed]", "    types: [requested]")
    assert (READY, "on.workflow_run") in _fields(instance)


def test_an_input_the_scaffold_passes_and_the_repo_lacks_is_drift(instance):
    _edit(instance, READY, "      ci-check: ci-ok\n", "")
    assert (READY, "jobs.sweep.with.ci-check") in _fields(instance)


def test_an_input_value_that_differs_is_drift(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    assert (READY, "jobs.sweep.with.ci-check") in _fields(instance)


def test_an_input_the_scaffold_does_not_know_is_drift(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: ci-ok\n      surprise: yes")
    assert (READY, "jobs.sweep.with.surprise") in _fields(instance)


def test_a_secret_name_that_is_missing_or_extra_is_drift(instance):
    _edit(
        instance,
        READY,
        "      INFISICAL_CLIENT_SECRET: ${{ secrets.INFISICAL_CLIENT_SECRET }}",
        "      EXTRA_ONE: ${{ secrets.EXTRA_ONE }}",
    )
    assert {(READY, "jobs.sweep.secrets.INFISICAL_CLIENT_SECRET"), (READY, "jobs.sweep.secrets.EXTRA_ONE")} <= _fields(
        instance
    )


def test_a_job_that_is_missing_or_extra_is_drift(instance):
    _edit(instance, REVIEW, "  review-off-notice:", "  review-off-notice-x:")
    assert {(REVIEW, "jobs.review-off-notice"), (REVIEW, "jobs.review-off-notice-x")} <= _fields(instance)


def test_a_needs_that_differs_is_drift(instance):
    _edit(instance, REVIEW, "    needs: runner\n", "")
    assert (REVIEW, "jobs.review.needs") in _fields(instance)


def test_a_called_workflow_that_differs_is_drift_that_cannot_be_allowed(instance):
    _edit(
        instance,
        DISPATCH,
        "ci-workflows/.github/workflows/dispatch-ready-issues.yml@",
        "ci-workflows/.github/workflows/ready-when-green.yml@",
    )
    drift = [d for d in check(instance) if d.field == "jobs.dispatch.uses"]
    assert drift
    assert "never be allowed" in drift[0].difference


def test_a_dispatcher_that_is_on_by_default_is_drift_that_cannot_be_allowed(instance):
    _edit(instance, DISPATCH, "${{ vars.ISSUE_DISPATCH_ENABLED == 'true' && (", "${{ (")
    drift = [d for d in check(instance) if d.field == "jobs.dispatch.if"]
    assert drift and "never be allowed" in drift[0].difference
    _deviate(instance, _entry(DISPATCH, "jobs.dispatch.if", drift[0].value))
    assert any(d.field == "jobs.dispatch.if" for d in check(instance))
    assert "is not allowed" in _texts(instance)


def test_ready_when_green_that_is_on_by_default_is_drift(instance):
    _edit(instance, READY, "${{ vars.READY_WHEN_GREEN_ENABLED == 'true' &&", "${{ true &&")
    assert any(d.field == "jobs.sweep.if" and "never be allowed" in d.difference for d in check(instance))


def test_allowed_bots_with_a_wildcard_is_drift_that_cannot_be_allowed(instance):
    _edit(instance, REVIEW, "allowed-bots: ci-implementer,ci-review-orchestrator", "allowed-bots: '*'")
    drift = [d for d in check(instance) if d.field == "jobs.review.with.allowed-bots"]
    assert drift and "never be allowed" in drift[0].difference
    _deviate(instance, _entry(REVIEW, "jobs.review.with.allowed-bots", "*"))
    assert "is not allowed" in _texts(instance)
    assert any(d.field == "jobs.review.with.allowed-bots" for d in check(instance))


# --- the deviations file ------------------------------------------------------------------------------------------


def test_an_entry_allows_exactly_its_difference(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    _deviate(instance, _entry(READY, "jobs.sweep.with.ci-check", "other", "the check has another name here"))
    assert check(instance) == []


def test_an_entry_with_another_value_allows_nothing_and_is_stale(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    _deviate(instance, _entry(READY, "jobs.sweep.with.ci-check", "different"))
    text = _texts(instance)
    assert "matches no difference" in text
    assert (READY, "jobs.sweep.with.ci-check") in _fields(instance)


def test_an_entry_for_another_workflow_allows_nothing(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    _deviate(instance, _entry(DISPATCH, "jobs.sweep.with.ci-check", "other"))
    assert (READY, "jobs.sweep.with.ci-check") in _fields(instance)


@pytest.mark.parametrize("reason", ["", "   ", None, 3])
def test_an_entry_without_a_reason_is_drift_and_allows_nothing(instance, reason):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    _deviate(instance, {**_entry(READY, "jobs.sweep.with.ci-check", "other"), "reason": reason})
    assert "has no reason" in _texts(instance)
    assert (READY, "jobs.sweep.with.ci-check") in _fields(instance)


def test_an_entry_with_an_unknown_field_is_drift(instance):
    _deviate(instance, _entry(READY, "colour", "red"))
    assert "unknown field `colour`" in _texts(instance)


def test_an_entry_with_an_unknown_workflow_is_drift(instance):
    _deviate(instance, _entry("ci.yml", "pin", OTHER))
    assert "unknown workflow `ci.yml`" in _texts(instance)


def test_an_entry_that_no_longer_matches_any_difference_is_drift(instance):
    _deviate(instance, _entry(READY, "jobs.sweep.with.ci-check", "other"))
    assert check(instance)[0].file == DEVIATIONS
    assert "matches no difference" in _texts(instance)


def test_an_entry_with_missing_or_extra_keys_is_drift(instance):
    (instance / DEVIATIONS).write_text("- {workflow: ready-when-green.yml, field: pin}\n- {a: 1}\n", encoding="utf-8")
    assert _texts(instance).count("must have exactly the keys") == 2


def test_a_value_that_is_not_a_string_is_drift(instance):
    (instance / DEVIATIONS).write_text(
        "- {workflow: ready-when-green.yml, field: pin, value: 3, reason: x}\n", encoding="utf-8"
    )
    assert "must be strings" in _texts(instance)


def test_a_deviations_file_that_is_not_a_list_is_drift(instance):
    (instance / DEVIATIONS).write_text("pin: x\n", encoding="utf-8")
    assert "must be a list" in _texts(instance)


def test_a_deviations_file_that_is_not_yaml_raises(instance):
    (instance / DEVIATIONS).write_text("- [unclosed\n", encoding="utf-8")
    with pytest.raises(WorkflowParseError):
        check(instance)


def test_an_empty_deviations_file_allows_nothing(instance):
    (instance / DEVIATIONS).write_text("", encoding="utf-8")
    assert check(instance) == []


def test_a_lagging_pin_can_be_allowed_per_workflow(instance):
    _repin(instance)
    _deviate(instance, *(_entry(name, "pin", OTHER, "bump pending") for name in (REVIEW, DISPATCH, READY)))
    assert check(instance) == []


def test_an_unpinned_ref_can_never_be_allowed(instance):
    _deviate(instance, _entry(REVIEW, "pin", "main"))
    assert "an unpinned ref is never allowed" in _texts(instance)


def test_a_branch_pin_in_the_file_is_still_drift_with_an_entry(instance):
    _edit(instance, REVIEW, "claude-code-review.yml@", "claude-code-review.yml@main #")
    _deviate(instance, _entry(REVIEW, "pin", "main"))
    assert "is not a 40-character commit" in _texts(instance)


def test_uses_and_tooling_ref_cannot_be_split_by_an_entry(instance):
    _deviate(instance, _entry(REVIEW, "jobs.review.with.tooling-ref", OTHER))
    assert "follows the pin" in _texts(instance)
    _repin_review_tooling_only = _edit
    _repin_review_tooling_only(
        instance,
        REVIEW,
        "tooling-ref: da4a2a816e0b4c6977d55ccb9dceae2d41db71b1\n      infisical-domain",
        f"tooling-ref: {OTHER}\n      infisical-domain",
    )
    assert "pin" in _texts(instance) and "differs from the other pin" in _texts(instance)


def test_two_entries_for_one_difference_are_both_used(instance):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    entry = _entry(READY, "jobs.sweep.with.ci-check", "other")
    _deviate(instance, entry, entry)
    assert check(instance) == []


# --- the library variant ------------------------------------------------------------------------------------------


def test_library_instance_has_no_pull_request_target_and_hosted_runners_only(library):
    workflow = yaml.safe_load(_path(library, READY).read_text(encoding="utf-8"))
    assert set(workflow[True]) == {"workflow_run", "workflow_dispatch"}
    text = _path(library, READY).read_text(encoding="utf-8")
    assert not [
        line for line in text.splitlines() if not line.lstrip().startswith("#") and "pull_request_target" in line
    ]
    assert "runs-on: '\"ubuntu-24.04\"'" in text
    assert "CI_RUNS_ON" not in text and "self-hosted" not in text


def test_library_instance_conforms_without_a_deviations_entry(library):
    assert not (library / DEVIATIONS).exists()
    assert check(library, require_apps=True) == []


def test_library_flag_changes_only_the_ready_caller(tmp_path, instance):
    other = tmp_path / "lib2"
    instantiate_scaffold.instantiate(other, python=True, node=False, vendor=dict, library=True)
    changed = [
        p.relative_to(instance).as_posix()
        for p in instance.rglob("*")
        if p.is_file() and p.read_bytes() != (other / p.relative_to(instance)).read_bytes()
    ]
    assert changed == [f".github/workflows/{READY}"]


def test_the_cli_takes_library(tmp_path, capsys):
    assert instantiate_scaffold.main([str(tmp_path / "x"), "--python", "--library"]) == 0
    assert "pull_request_target" not in _path(tmp_path / "x", READY).read_text(encoding="utf-8").replace(
        "pull_request_target`", ""
    )


def test_a_library_file_that_replaces_nothing_raises(tmp_path):
    scaffold, variant = tmp_path / "s", tmp_path / "v"
    (scaffold).mkdir()
    (scaffold / "a.txt").write_text("a", encoding="utf-8")
    (variant).mkdir()
    (variant / "b.txt").write_text("b", encoding="utf-8")
    with pytest.raises(instantiate_scaffold.ScaffoldError):
        instantiate_scaffold.instantiate(
            tmp_path / "d", python=True, node=False, scaffold_dir=scaffold, library=True, library_dir=variant
        )


def test_dropping_pull_request_target_means_the_library_variant_and_its_gate(instance):
    _edit(instance, READY, "  pull_request_target:\n    types: [labeled, ready_for_review]\n", "  workflow_dispatch:\n")
    assert {d.field for d in check(instance, require_apps=True)} == {"jobs.sweep.if"}  # the old `if` names the event


def test_a_ready_caller_with_neither_pull_request_target_nor_dispatch_is_drift(instance):
    _edit(instance, READY, "  pull_request_target:\n    types: [labeled, ready_for_review]\n", "")
    assert any("no `pull_request_target` trigger" in d.difference for d in check(instance, require_apps=True))


def test_a_library_ready_caller_with_an_extra_trigger_is_drift(library):
    _edit(library, READY, "  workflow_dispatch:", "  workflow_dispatch:\n  push:")
    assert (READY, "on.push") in _fields(library)


def test_a_library_ready_caller_on_a_self_hosted_label_is_still_drift(library):
    _edit(library, READY, "runs-on: '\"ubuntu-24.04\"'", "runs-on: ${{ needs.runner.outputs.runs-on }}")
    assert any("runs-on" in d.difference for d in check(library, require_apps=True))


# --- the command --------------------------------------------------------------------------------------------------


def test_exit_0_in_sync(instance, capsys):
    assert ci_conformance.main([str(instance), "--require-ci-apps"]) == 0
    assert capsys.readouterr().out == "no drift\n"


def test_exit_1_on_drift_and_json_lists_field_and_value(instance, capsys):
    _edit(instance, READY, "      ci-check: ci-ok", "      ci-check: other")
    assert ci_conformance.main([str(instance), "--json"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["status"] == "drift"
    (item,) = report["drift"]
    assert (item["field"], item["value"]) == ("jobs.sweep.with.ci-check", "other")
    assert item["file"].endswith(READY)


def test_json_in_sync(instance, capsys):
    assert ci_conformance.main([str(instance), "--json", "--require-ci-apps"]) == 0
    report = json.loads(capsys.readouterr().out)
    assert (report["status"], report["drift"], report["error"]) == ("in-sync", [], None)


def test_exit_2_when_the_path_cannot_be_read_and_json_says_unreadable(tmp_path, capsys):
    assert ci_conformance.main([str(tmp_path / "missing"), "--json"]) == 2
    report = json.loads(capsys.readouterr().out)
    assert report["status"] == "unreadable" and report["error"]


def test_exit_2_when_a_workflow_is_not_yaml(instance, capsys):
    _path(instance, REVIEW).write_text("a: [unclosed\n", encoding="utf-8")
    assert ci_conformance.main([str(instance)]) == 2
    assert "cannot be parsed" in capsys.readouterr().err


def test_exit_2_without_json_writes_to_stderr_only(tmp_path, capsys):
    assert ci_conformance.main([str(tmp_path / "missing")]) == 2
    captured = capsys.readouterr()
    assert captured.out == "" and captured.err
