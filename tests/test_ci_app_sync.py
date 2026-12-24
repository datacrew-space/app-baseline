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


VARIANTS = [(True, False), (False, True), (True, True)]


@pytest.fixture
def instance(tmp_path) -> Path:
    dest = tmp_path / "app"
    instantiate_scaffold.instantiate(dest, python=True, node=False, vendor=dict)
    return dest


@pytest.fixture(params=VARIANTS, ids=["python", "node", "python+node"])
def library(request, tmp_path) -> Path:
    python, node = request.param
    dest = tmp_path / "lib"
    instantiate_scaffold.instantiate(dest, python=python, node=node, vendor=dict, library=True)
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


def test_a_pin_that_is_not_the_scaffolds_is_not_drift(instance):
    """The check has no network, so it cannot tell newer from older; staleness is reported elsewhere."""
    _repin(instance)
    assert check(instance, require_apps=True) == []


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
    (instance / DEVIATIONS).write_text("workflow: x\n", encoding="utf-8")
    assert "may have only the keys" in _texts(instance)
    (instance / DEVIATIONS).write_text("deviations: x\n", encoding="utf-8")
    assert "must be a list" in _texts(instance)


def test_a_deviations_file_that_is_not_yaml_raises(instance):
    (instance / DEVIATIONS).write_text("- [unclosed\n", encoding="utf-8")
    with pytest.raises(WorkflowParseError):
        check(instance)


def test_an_empty_deviations_file_allows_nothing(instance):
    (instance / DEVIATIONS).write_text("", encoding="utf-8")
    assert check(instance) == []


def test_a_pin_entry_matches_no_difference_any_more(instance):
    """A repo's existing `field: pin` entry reports itself as stale: the pin is no longer compared."""
    _repin(instance)
    _deviate(instance, _entry(REVIEW, "pin", OTHER, "bump pending"))
    assert "matches no difference: remove it" in _texts(instance)


def test_an_unpinned_ref_can_never_be_allowed(instance):
    _deviate(instance, _entry(REVIEW, "pin", "main"))
    assert "an unpinned ref is never allowed" in _texts(instance)


def test_a_branch_pin_in_the_file_is_still_drift_with_an_entry(instance):
    _edit(instance, REVIEW, "claude-code-review.yml@", "claude-code-review.yml@main #")
    _deviate(instance, _entry(REVIEW, "pin", "main"))
    assert "is not a 40-character commit" in _texts(instance)


def test_uses_and_tooling_ref_cannot_be_split_by_an_entry(instance):
    _deviate(instance, _entry(REVIEW, "jobs.review.with.tooling-ref", OTHER))
    assert "follows the `uses:` pin" in _texts(instance)
    _repin_review_tooling_only = _edit
    pin = re.search(r"tooling-ref: ([0-9a-f]{40})", _path(instance, REVIEW).read_text(encoding="utf-8"))
    _repin_review_tooling_only(
        instance,
        REVIEW,
        f"tooling-ref: {pin.group(1)}\n      infisical-domain",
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


def test_library_instance_conforms_with_no_deviation_entry(library):
    config = yaml.safe_load((library / DEVIATIONS).read_text(encoding="utf-8"))
    assert config == {"profile": "library", "deviations": []}
    assert check(library, require_apps=True) == []


def test_library_instance_is_hosted_only_with_no_selector(library):
    for name in ("ci.yml", REVIEW, READY, DISPATCH):
        text = _path(library, name).read_text(encoding="utf-8")
        code = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
        assert "select-runner" not in code and "needs.runner" not in code and "CI_RUNS_ON" not in code, name
        assert "pull_request_target" not in code, name
    review = yaml.safe_load(_path(library, REVIEW).read_text(encoding="utf-8"))
    assert set(review["jobs"]) == {"review-off-notice", "review"}
    assert review["jobs"]["review"]["with"]["runs-on"] == '"ubuntu-latest"'
    assert "!= 'false'" in review["jobs"]["review"]["if"]
    assert review["jobs"]["review"]["with"]["allowed-bots"] == "ci-implementer,ci-review-orchestrator"


def test_an_app_instance_has_no_profile_file(instance):
    assert not (instance / DEVIATIONS).exists()


def test_library_flag_replaces_ci_review_and_ready_and_adds_the_profile(tmp_path, instance):
    other = tmp_path / "lib2"
    instantiate_scaffold.instantiate(other, python=True, node=False, vendor=dict, library=True)
    changed = sorted(
        p.relative_to(instance).as_posix()
        for p in instance.rglob("*")
        if p.is_file() and p.read_bytes() != (other / p.relative_to(instance)).read_bytes()
    )
    assert changed == [f".github/workflows/{name}" for name in ("ci.yml", REVIEW, READY)]
    assert (other / DEVIATIONS).is_file()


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


def test_an_app_repo_that_drops_pull_request_target_is_drift(instance):
    _edit(instance, READY, "  pull_request_target:\n    types: [labeled, ready_for_review]\n", "  workflow_dispatch:\n")
    drift = check(instance, require_apps=True)
    assert any("no `pull_request_target` trigger" in d.difference for d in drift)
    assert (READY, "on.pull_request_target") in _fields(instance)


def test_a_library_instance_that_loses_its_profile_is_checked_as_an_app(library):
    (library / DEVIATIONS).unlink()
    assert any("no `pull_request_target` trigger" in d.difference for d in check(library, require_apps=True))
    assert (REVIEW, "jobs.runner") in _fields(library)


def test_a_library_with_pull_request_target_is_drift(library):
    _edit(library, READY, "  workflow_dispatch:", "  workflow_dispatch:\n  pull_request_target:\n    types: [labeled]")
    assert "library profile has no `pull_request_target`" in _texts(library)


def test_a_library_with_pull_request_target_is_drift_even_with_an_entry(library):
    _edit(library, READY, "  workflow_dispatch:", "  workflow_dispatch:\n  pull_request_target:\n    types: [labeled]")
    config = yaml.safe_load((library / DEVIATIONS).read_text(encoding="utf-8"))
    config["deviations"].append(_entry(READY, "on.pull_request_target", '{"types": ["labeled"]}'))
    (library / DEVIATIONS).write_text(yaml.safe_dump(config), encoding="utf-8")
    assert "library profile has no `pull_request_target`" in _texts(library)


@pytest.mark.parametrize(("name", "job"), [("ci.yml", "pick"), (REVIEW, "runner")])
def test_a_library_selector_outside_the_runner_job_of_ci_is_drift(library, name, job):
    path = _path(library, name)
    text = path.read_text(encoding="utf-8")
    selector = (
        f"  {job}:\n    uses: datacrew-space/ci-workflows/.github/workflows/select-runner.yml@" + OTHER + "\n"
        "    with:\n      tooling-ref: " + OTHER + "\n"
    )
    path.write_text(text.replace("jobs:\n", "jobs:\n" + selector, 1), encoding="utf-8", newline="\n")
    assert "library profile is hosted-only" in _texts(library)


@pytest.mark.parametrize(("name", "pattern"), [("ci.yml", r"runs-on: .*"), (REVIEW, r"runs-on: '\"ubuntu-latest\"'")])
def test_a_library_job_on_a_self_hosted_label_is_drift(library, name, pattern):
    path = _path(library, name)
    text = path.read_text(encoding="utf-8")  # in ci.yml the first runs-on is a code job, ci-ok is last
    path.write_text(re.sub(pattern, "runs-on: ${{ vars.CI_RUNS_ON }}", text, count=1), encoding="utf-8", newline="\n")
    assert "library profile" in _texts(library)


def test_a_library_gate_that_ignores_cancelled_is_drift(library):
    _edit(library, "ci.yml", " || contains(needs.*.result, 'cancelled')", "")
    assert any("cancelled" in d.difference for d in check(library))


def test_a_library_gate_with_the_selector_condition_is_drift(library):
    _edit(library, "ci.yml", "if: ${{ contains(", "if: ${{ needs.runner.result != 'success' || contains(")
    assert any("exact condition" in d.difference for d in check(library))


# --- a public library with gated runners --------------------------------------------------------------------------

ACTORS = '\'["octocat","hubot[bot]"]\''
COMBINED = (
    "needs.runner.result != 'success' || contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled')"
)
SELECTOR_STEP = """      - name: Fail unless the selector succeeded
        if: ${{ needs.runner.result != 'success' }}
        run: exit 1
"""


def _gate_library(repo: Path, *, actors: str = ACTORS, split: bool = True) -> None:
    """Turn a hosted library `ci.yml` into one that takes its runners from the selector."""
    ref = SHA.search(_path(repo, REVIEW).read_text(encoding="utf-8")).group(0)  # ci.yml also pins actions
    path = _path(repo, "ci.yml")
    text = path.read_text(encoding="utf-8")
    text = text.replace("runs-on: '\"ubuntu-latest\"'", "runs-on: ${{ needs.runner.outputs.runs-on }}")
    text = text.replace("    runs-on: ubuntu-latest\n", "    runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}\n")
    text = re.sub(r"^  (python|node):\n", r"  \1:\n    needs: runner\n", text, flags=re.MULTILINE)
    head, gate = text.split("  ci-ok:\n")
    gate = gate.replace("    needs:\n", "    needs:\n      - runner\n")
    gate = gate.replace(
        "runs-on: ${{ fromJSON(needs.runner.outputs.runs-on) }}",
        "runs-on: ${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}",
    )
    if split:
        gate = gate.replace("    steps:\n", "    steps:\n" + SELECTOR_STEP)
    else:
        gate = gate.replace("if: ${{ contains(", "if: ${{ needs.runner.result != 'success' || contains(")
    selector = (
        f"  runner:\n    uses: datacrew-space/ci-workflows/.github/workflows/select-runner.yml@{ref}\n"
        f"    with:\n      tooling-ref: {ref}\n      trusted-runs-on: ${{{{ vars.CI_RUNS_ON }}}}\n"
        f"      trusted-actors: {actors}\n"
    )
    head = head.replace("jobs:\n", "jobs:\n" + selector)
    path.write_text(head + "  ci-ok:\n" + gate, encoding="utf-8", newline="\n")


@pytest.mark.parametrize("split", [True, False], ids=["split", "combined"])
@pytest.mark.parametrize("actors", [ACTORS, "${{ vars.CI_TRUSTED_ACTORS || '[]' }}"], ids=["literal", "variable"])
def test_a_gated_library_conforms(library, actors, split):
    _gate_library(library, actors=actors, split=split)
    assert check(library, require_apps=True) == []


def test_a_gated_library_may_keep_a_job_on_a_hosted_label(library):
    _gate_library(library)
    path = _path(library, "ci.yml")
    text = path.read_text(encoding="utf-8").replace(
        "  ci-ok:\n", "  extra:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: id\n\n  ci-ok:\n"
    )
    path.write_text(text.replace("      - runner\n", "      - runner\n      - extra\n"), encoding="utf-8")
    assert check(library) == []


@pytest.mark.parametrize(
    ("old", "new", "expected"),
    [
        (SELECTOR_STEP, "", "exact condition"),
        (
            "if: ${{ contains(needs.*.result, 'failure') || contains(needs.*.result, 'cancelled') }}",
            "if: ${{ failure() }}",
            "exact condition",
        ),
        ("        run: exit 1\n", "        run: exit 0\n", "does not end in `exit 1`"),
        ("      - runner\n", "", "does not list job(s) in needs: runner"),
        ("    needs: runner\n", "", "does not need `runner`"),
        ("trusted-runs-on: ${{ vars.CI_RUNS_ON }}", "trusted-runs-on: '[\"self-hosted\"]'", "`trusted-runs-on` is not"),
        (ACTORS, "'[]'", "literal JSON list of logins"),
        (ACTORS, "'[\"*\"]'", "literal JSON list of logins"),
        (ACTORS, "octocat", "literal JSON list of logins"),
        (
            "    needs: runner\n",
            "    needs: runner\n    env:\n      POOL: ${{ vars.CI_RUNS_ON }}\n",
            "names `CI_RUNS_ON`",
        ),
    ],
)
def test_a_gated_library_stays_strict(library, old, new, expected):
    _gate_library(library)
    _edit(library, "ci.yml", old, new)
    assert expected in _texts(library)


def test_a_hosted_library_cannot_use_a_selector_output(library):
    path = _path(library, "ci.yml")
    text = path.read_text(encoding="utf-8")
    old = re.search(r"runs-on: (?:'\"ubuntu-latest\"'|ubuntu-latest)", text).group(0)
    path.write_text(text.replace(old, "runs-on: ${{ needs.runner.outputs.runs-on }}", 1), encoding="utf-8")
    assert "not on a GitHub-hosted label" in _texts(library)


def test_an_app_may_not_name_its_trusted_actors_literally(instance):
    _edit(instance, "ci.yml", "${{ vars.CI_TRUSTED_ACTORS || '[]' }}", ACTORS)
    assert "`trusted-actors` is not exactly" in _texts(instance)


def test_an_unknown_profile_is_drift(instance):
    (instance / DEVIATIONS).write_text("profile: public\ndeviations: []\n", encoding="utf-8")
    assert "unknown profile `public`" in _texts(instance)


def test_an_app_repo_stays_strict_where_a_library_is_not(instance):
    """The library shape is not accepted from an app repo: no selector, hosted jobs, a missing review runner."""
    jobs = yaml.safe_load(_path(instance, REVIEW).read_text(encoding="utf-8"))["jobs"]
    assert "runner" in jobs
    _edit(instance, "ci.yml", "    needs: runner\n    uses:", "    uses:")
    assert any("uses the selector output but does not need" in d.difference for d in check(instance))


def test_python_version_on_the_dispatcher_needs_no_entry(instance):
    _edit(
        instance,
        DISPATCH,
        "      secret-source: infisical",
        "      secret-source: infisical\n      python-version: '3.13'",
    )
    assert check(instance, require_apps=True) == []


def test_other_unknown_inputs_stay_drift(instance):
    _edit(
        instance,
        DISPATCH,
        "      secret-source: infisical",
        "      secret-source: infisical\n      python-versions: '3.13'",
    )
    assert (DISPATCH, "jobs.dispatch.with.python-versions") in _fields(instance)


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
