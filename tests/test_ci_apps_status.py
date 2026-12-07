"""The status script: each state for each app, a failed call is UNKNOWN, no value or secret is ever printed."""

import base64
from pathlib import Path

import ci_apps_status
import instantiate_scaffold
import pytest
from ci_apps_status import Completed, status

ROOT = Path(__file__).resolve().parents[1]
REPO = "owner/app"
CANARY = "canary-value-never-printed"
WORKFLOWS = ".github/workflows"


@pytest.fixture(scope="module")
def callers(tmp_path_factory) -> dict[str, str]:
    dest = tmp_path_factory.mktemp("inst") / "app"
    instantiate_scaffold.instantiate(dest, python=True, node=False, vendor=dict)
    return {f"{WORKFLOWS}/{p.name}": p.read_text(encoding="utf-8") for p in (dest / WORKFLOWS).glob("*.yml")}


ALL_SECRETS = [
    "INFISICAL_CLIENT_ID",
    "INFISICAL_CLIENT_SECRET",
    "INFISICAL_AGENT_CLIENT_ID",
    "INFISICAL_AGENT_CLIENT_SECRET",
]
ALL_VARIABLES = {
    "INFISICAL_DOMAIN": "https://infisical.invalid",
    "INFISICAL_PROJECT_SLUG": "p",
    "CI_CODE_REVIEWER_ENABLED": "true",
    "ISSUE_DISPATCH_ENABLED": "true",
    "READY_WHEN_GREEN_ENABLED": "true",
}


class FakeGh:
    """Answers `gh api` by path. A value is stdout; an int is a failure with that HTTP status."""

    def __init__(
        self,
        files,
        *,
        owner_type="Organization",
        secrets=None,
        org_secrets=None,
        variables=None,
        org_variables=None,
        fail=None,
    ):
        self.calls: list[list[str]] = []
        self.answers: dict[str, object] = {
            f"repos/{REPO}": owner_type,
            f"repos/{REPO}/contents/{WORKFLOWS}": "\n".join(files),
            f"repos/{REPO}/actions/secrets": "\n".join(secrets if secrets is not None else ALL_SECRETS),
            f"repos/{REPO}/actions/organization-secrets": "\n".join(org_secrets or [])
            if org_secrets is not None
            else 404,
            f"repos/{REPO}/actions/variables": "\n".join(
                f"{k}\t{v}" for k, v in (variables if variables is not None else ALL_VARIABLES).items()
            ),
            f"repos/{REPO}/actions/organization-variables": "\n".join(
                f"{k}\t{v}" for k, v in (org_variables or {}).items()
            )
            if org_variables is not None
            else 404,
        }
        for path, text in files.items():
            self.answers[f"repos/{REPO}/contents/{path}"] = base64.encodebytes(text.encode()).decode()
        self.answers[f"repos/{REPO}/contents/{WORKFLOWS}"] = "\n".join(files)
        self.answers.update(fail or {})

    def __call__(self, args: list[str]) -> Completed:
        self.calls.append(args)
        answer = self.answers.get(args[-1], 404)
        if isinstance(answer, int):
            return Completed(1, "", f"gh: Not Found (HTTP {answer})" if answer == 404 else f"gh: error (HTTP {answer})")
        return Completed(0, str(answer), "")


def _states(results) -> dict[str, str]:
    return {r.app: r.state for r in results}


def test_everything_on(callers):
    results = status(REPO, FakeGh(callers))
    assert _states(results) == {"review": "ON", "dispatcher": "ON", "ready-when-green": "ON"}
    assert ci_apps_status.exit_code(results) == 0


def test_no_caller_for_dispatcher_and_ready(callers):
    only = {k: v for k, v in callers.items() if k.endswith("claude-code-review.yml")}
    results = status(REPO, FakeGh(only))
    assert _states(results) == {"review": "ON", "dispatcher": "NO CALLER", "ready-when-green": "NO CALLER"}
    assert ci_apps_status.exit_code(results) == 1


def test_no_workflow_folder_means_no_caller(callers):
    results = status(REPO, FakeGh({}, fail={f"repos/{REPO}/contents/{WORKFLOWS}": 404}))
    assert set(_states(results).values()) == {"NO CALLER"}


def test_a_variable_that_is_not_true_is_named(callers):
    variables = {**ALL_VARIABLES, "ISSUE_DISPATCH_ENABLED": "false"}
    results = {r.app: r for r in status(REPO, FakeGh(callers, variables=variables))}
    assert results["dispatcher"].state == "CALLER PRESENT, OFF"
    assert "variable ISSUE_DISPATCH_ENABLED is not true" in results["dispatcher"].detail
    assert results["review"].state == "ON"


def test_a_missing_variable_is_off(callers):
    variables = {k: v for k, v in ALL_VARIABLES.items() if k != "READY_WHEN_GREEN_ENABLED"}
    result = {r.app: r for r in status(REPO, FakeGh(callers, variables=variables))}["ready-when-green"]
    assert (result.state, result.detail) == ("CALLER PRESENT, OFF", "variable READY_WHEN_GREEN_ENABLED is not true")


def test_a_missing_secret_is_named_per_app(callers):
    secrets = [s for s in ALL_SECRETS if s != "INFISICAL_AGENT_CLIENT_SECRET"]
    results = {r.app: r for r in status(REPO, FakeGh(callers, secrets=secrets))}
    assert results["dispatcher"].state == "OFF"
    assert "secret INFISICAL_AGENT_CLIENT_SECRET not found" in results["dispatcher"].detail
    assert results["review"].state == "ON"
    assert results["ready-when-green"].state == "ON"


def test_missing_infisical_variable_is_named(callers):
    variables = {k: v for k, v in ALL_VARIABLES.items() if k != "INFISICAL_DOMAIN"}
    results = {r.app: r for r in status(REPO, FakeGh(callers, variables=variables))}
    assert "variable INFISICAL_DOMAIN not set" in results["review"].detail


def test_organization_secrets_and_variables_count(callers):
    fake = FakeGh(
        callers,
        secrets=[],
        org_secrets=ALL_SECRETS,
        variables={},
        org_variables=ALL_VARIABLES,
    )
    assert set(_states(status(REPO, fake)).values()) == {"ON"}


def test_repository_variable_overrides_the_organization_one(callers):
    fake = FakeGh(
        callers,
        variables={"ISSUE_DISPATCH_ENABLED": "false"},
        org_variables=ALL_VARIABLES,
    )
    assert {r.app: r.state for r in status(REPO, fake)}["dispatcher"] == "CALLER PRESENT, OFF"


def test_404_on_the_organization_endpoints_means_none_not_unknown(callers):
    fake = FakeGh(callers)  # org endpoints answer 404 by default
    assert set(_states(status(REPO, fake)).values()) == {"ON"}


def test_a_failed_secrets_call_is_unknown_never_missing(callers):
    fake = FakeGh(callers, fail={f"repos/{REPO}/actions/secrets": 403})
    results = status(REPO, fake)
    assert set(_states(results).values()) == {"UNKNOWN"}
    assert ci_apps_status.exit_code(results) == 2


def test_a_404_on_the_repository_secrets_is_unknown_not_missing(callers):
    fake = FakeGh(callers, fail={f"repos/{REPO}/actions/secrets": 404})
    assert set(_states(status(REPO, fake)).values()) == {"UNKNOWN"}


def test_a_failed_organization_call_that_is_not_404_is_unknown(callers):
    fake = FakeGh(callers, fail={f"repos/{REPO}/actions/organization-variables": 403})
    assert set(_states(status(REPO, fake)).values()) == {"UNKNOWN"}


def test_unreadable_repository_is_unknown_for_all(callers):
    fake = FakeGh(callers, fail={f"repos/{REPO}": 404})
    results = status(REPO, fake)
    assert set(_states(results).values()) == {"UNKNOWN"}
    assert ci_apps_status.exit_code(results) == 2


def test_off_wins_over_unknown(callers):
    only = {k: v for k, v in callers.items() if k.endswith("claude-code-review.yml")}
    fake = FakeGh(only, fail={f"repos/{REPO}/actions/secrets": 403})
    results = status(REPO, fake)
    assert {r.app: r.state for r in results} == {
        "review": "UNKNOWN",
        "dispatcher": "NO CALLER",
        "ready-when-green": "NO CALLER",
    }
    assert ci_apps_status.exit_code(results) == 1


def test_legacy_variable_is_accepted_and_called_the_old_name(callers):
    legacy = {
        k: v.replace("CI_CODE_REVIEWER_ENABLED", "CLAUDE_REVIEW_ENABLED") if k.endswith("claude-code-review.yml") else v
        for k, v in callers.items()
    }
    variables = {k: v for k, v in ALL_VARIABLES.items() if k != "CI_CODE_REVIEWER_ENABLED"}
    variables["CLAUDE_REVIEW_ENABLED"] = "true"
    result = {r.app: r for r in status(REPO, FakeGh(legacy, variables=variables))}["review"]
    assert result.state == "ON"
    assert "old name CLAUDE_REVIEW_ENABLED" in result.detail


def test_old_variable_set_but_caller_reads_the_new_name_is_off(callers):
    variables = {**ALL_VARIABLES, "CI_CODE_REVIEWER_ENABLED": "false", "CLAUDE_REVIEW_ENABLED": "true"}
    result = {r.app: r for r in status(REPO, FakeGh(callers, variables=variables))}["review"]
    assert result.state == "CALLER PRESENT, OFF"
    assert "CLAUDE_REVIEW_ENABLED is set" in result.detail


def test_a_name_in_a_comment_is_not_a_secret_the_caller_passes(callers):
    commented = {
        k: v + "\n# MCP_TOKEN: ${{ secrets.MCP_TOKEN }}\n" if k.endswith("dispatch-ready-issues.yml") else v
        for k, v in callers.items()
    }
    assert {r.app: r.state for r in status(REPO, FakeGh(commented))}["dispatcher"] == "ON"


def test_output_has_names_only_and_the_dispatcher_note(callers, capsys):
    fake = FakeGh(callers, variables={**ALL_VARIABLES, "ISSUE_DISPATCH_ENABLED": CANARY})
    fake.answers[f"repos/{REPO}/actions/secrets"] = "\n".join(ALL_SECRETS[:2])
    code = ci_apps_status.main([REPO], run=fake)
    out = capsys.readouterr().out
    assert code == 1
    assert "dispatcher: CALLER PRESENT, OFF: variable ISSUE_DISPATCH_ENABLED is not true" in out
    assert "may be on purpose" in out and "owner's yes" in out
    assert CANARY not in out
    assert "infisical.invalid" not in out


def test_every_call_is_a_read(callers):
    fake = FakeGh(callers)
    status(REPO, fake)
    assert all(call[0] == "api" and "-X" not in call and "--method" not in call for call in fake.calls)


@pytest.mark.parametrize("repo", ["", "owner", "a/b/c", "owner/repo;rm", "../x/y z"])
def test_a_bad_repository_argument_exits_2(repo, capsys):
    assert ci_apps_status.main([repo], run=FakeGh({})) == 2
    assert "OWNER/REPO" in capsys.readouterr().err


def test_gh_missing_is_unknown(monkeypatch, callers):
    monkeypatch.setattr(ci_apps_status.subprocess, "run", lambda *a, **k: (_ for _ in ()).throw(FileNotFoundError()))
    results = status(REPO)
    assert set(_states(results).values()) == {"UNKNOWN"}


def test_review_caller_present_but_off_is_its_own_state_and_warns_about_skipped_passes(callers):
    variables = {**ALL_VARIABLES, "CI_CODE_REVIEWER_ENABLED": "false"}
    result = {r.app: r for r in status(REPO, FakeGh(callers, variables=variables))}["review"]
    assert result.state == "CALLER PRESENT, OFF"
    assert "skipped review still counts as a pass in GitHub" in result.line()


def test_a_missing_secret_with_the_switch_on_is_plain_off(callers):
    secrets = [s for s in ALL_SECRETS if s != "INFISICAL_CLIENT_ID"]
    assert {r.app: r.state for r in status(REPO, FakeGh(callers, secrets=secrets))}["review"] == "OFF"


def test_422_on_organization_endpoints_means_none_for_a_user_owner(callers):
    fake = FakeGh(
        callers,
        owner_type="User",
        fail={
            f"repos/{REPO}/actions/organization-variables": 422,
            f"repos/{REPO}/actions/organization-secrets": 422,
        },
    )
    assert set(_states(status(REPO, fake)).values()) == {"ON"}


@pytest.mark.parametrize("endpoint", ["organization-variables", "organization-secrets"])
def test_422_for_an_organization_owner_stays_unknown(callers, endpoint):
    fake = FakeGh(callers, owner_type="Organization", fail={f"repos/{REPO}/actions/{endpoint}": 422})
    assert set(_states(status(REPO, fake)).values()) == {"UNKNOWN"}


@pytest.mark.parametrize("code", [403, 500])
def test_other_failures_stay_unknown_for_a_user_owner(callers, code):
    fake = FakeGh(callers, owner_type="User", fail={f"repos/{REPO}/actions/organization-variables": code})
    assert set(_states(status(REPO, fake)).values()) == {"UNKNOWN"}


def test_422_on_a_repository_endpoint_is_unknown_even_for_a_user_owner(callers):
    fake = FakeGh(callers, owner_type="User", fail={f"repos/{REPO}/actions/variables": 422})
    assert set(_states(status(REPO, fake)).values()) == {"UNKNOWN"}


def _review(callers, **kwargs):
    return {r.app: r for r in status(REPO, FakeGh(callers, **kwargs))}["review"]


def _without_reviewer(variables=None):
    return {k: v for k, v in (variables or ALL_VARIABLES).items() if k != "CI_CODE_REVIEWER_ENABLED"}


def _old_style(callers):
    """The review caller as it was before: off unless the variable is `true`."""
    key = f"{WORKFLOWS}/claude-code-review.yml"
    text = callers[key].replace("!= 'false'", "== 'true'")
    return {**callers, key: text}


def test_review_unset_means_on(callers):
    result = _review(callers, variables=_without_reviewer())
    assert result.state == "ON"
    assert "on by default" in result.detail


@pytest.mark.parametrize("value", ["true", "", "yes", "anything"])
def test_review_is_on_for_any_value_but_false(callers, value):
    assert _review(callers, variables={**ALL_VARIABLES, "CI_CODE_REVIEWER_ENABLED": value}).state == "ON"


def test_review_false_means_off(callers):
    result = _review(callers, variables={**ALL_VARIABLES, "CI_CODE_REVIEWER_ENABLED": "false"})
    assert result.state == "CALLER PRESENT, OFF"
    assert "variable CI_CODE_REVIEWER_ENABLED is false" in result.detail


def test_old_style_caller_and_unset_means_off(callers):
    result = _review(_old_style(callers), variables=_without_reviewer())
    assert result.state == "CALLER PRESENT, OFF"
    assert "variable CI_CODE_REVIEWER_ENABLED is not true" in result.detail


def test_old_style_caller_and_true_means_on(callers):
    assert _review(_old_style(callers)).state == "ON"


def test_dispatcher_and_ready_stay_off_when_unset(callers):
    variables = {
        k: v for k, v in ALL_VARIABLES.items() if k not in ("ISSUE_DISPATCH_ENABLED", "READY_WHEN_GREEN_ENABLED")
    }
    states = _states(status(REPO, FakeGh(callers, variables=variables)))
    assert states["dispatcher"] == states["ready-when-green"] == "CALLER PRESENT, OFF"


@pytest.mark.parametrize("gate", ["vars.CI_CODE_REVIEWER_ENABLED", "vars.CI_CODE_REVIEWER_ENABLED == 'maybe'"])
def test_an_unrecognised_gate_is_unknown(callers, gate):
    key = f"{WORKFLOWS}/claude-code-review.yml"
    text = callers[key].replace("vars.CI_CODE_REVIEWER_ENABLED != 'false'", gate)
    result = _review({**callers, key: text}, variables=_without_reviewer())
    assert result.state == "UNKNOWN"
    assert "not recognised" in result.detail
    assert ci_apps_status.exit_code([result]) == 2


def test_review_jobs_with_opposite_gates_are_unknown(callers):
    key = f"{WORKFLOWS}/claude-code-review.yml"
    commented = callers[key] + "\n# if: ${{ vars.CI_CODE_REVIEWER_ENABLED == 'true' }}\n"
    assert _review({**callers, key: commented}).state == "ON"  # a comment does not count
    second = _review_job("vars.CI_CODE_REVIEWER_ENABLED == 'true'").replace("  review:", "  review-two:")
    both = _review_caller(_review_job("vars.CI_CODE_REVIEWER_ENABLED != 'false'"), second)
    assert _review(both).state == "UNKNOWN"


def test_on_by_default_with_missing_secret_and_variable_names_what_to_add(callers):
    secrets = [s for s in ALL_SECRETS if s != "INFISICAL_CLIENT_SECRET"]
    variables = {k: v for k, v in _without_reviewer().items() if k != "INFISICAL_PROJECT_SLUG"}
    result = _review(callers, secrets=secrets, variables=variables)
    assert result.state == "OFF"
    assert "secret INFISICAL_CLIENT_SECRET not found: add it" in result.detail
    assert "variable INFISICAL_PROJECT_SLUG not set: add it" in result.detail


def test_a_failed_variables_read_stays_unknown_for_the_unset_default(callers):
    fake = FakeGh(callers, fail={f"repos/{REPO}/actions/variables": 403})
    assert _states(status(REPO, fake))["review"] == "UNKNOWN"


def _review_caller(*jobs: str) -> dict[str, str]:
    return {f"{WORKFLOWS}/claude-code-review.yml": "name: r\non: pull_request\njobs:\n" + "".join(jobs)}


SHARED_REVIEW = "datacrew-space/ci-workflows/.github/workflows/claude-code-review.yml@bf6614864af505d3f3a7f8a61814cca637b3fbb8"  # pragma: allowlist secret


def _review_job(gate: str) -> str:
    return (
        f"  review:\n    if: ${{{{ {gate} }}}}\n    uses: {SHARED_REVIEW}\n"
        "    secrets:\n      INFISICAL_CLIENT_ID: ${{ secrets.INFISICAL_CLIENT_ID }}\n"
        "      INFISICAL_CLIENT_SECRET: ${{ secrets.INFISICAL_CLIENT_SECRET }}\n"
    )


def _notice_job(gate: str) -> str:
    return f"  review-off-notice:\n    if: ${{{{ {gate} }}}}\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo off\n"


@pytest.mark.parametrize("order", ["notice-first", "notice-last", "no-notice"])
@pytest.mark.parametrize(
    ("gate", "notice", "unset_state"),
    [
        ("vars.CI_CODE_REVIEWER_ENABLED != 'false'", "vars.CI_CODE_REVIEWER_ENABLED == 'false'", "ON"),
        ("vars.CI_CODE_REVIEWER_ENABLED == 'true'", "vars.CI_CODE_REVIEWER_ENABLED != 'true'", "CALLER PRESENT, OFF"),
    ],
)
def test_the_gate_is_read_only_from_the_job_that_calls_the_shared_review(order, gate, notice, unset_state):
    review, off = _review_job(gate), _notice_job(notice)
    jobs = {"notice-first": (off, review), "notice-last": (review, off), "no-notice": (review,)}[order]
    result = _review(_review_caller(*jobs), variables=_without_reviewer())
    assert result.state == unset_state


def test_the_notice_alone_gives_no_gate_to_read():
    caller = _review_caller(_notice_job("vars.CI_CODE_REVIEWER_ENABLED == 'false'"))
    assert {r.app: r.state for r in status(REPO, FakeGh(caller))}["review"] == "NO CALLER"
