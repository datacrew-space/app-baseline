"""This repo's own callers: they conform to the scaffold, and the checks the scaffold check does not cover."""

import os
import re
import subprocess
from pathlib import Path

import instantiate_scaffold
import pytest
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
    assert "vars.CI_CODE_REVIEWER_ENABLED == 'true'" in review["jobs"]["review"]["if"]


def _responder_problem(directory: Path) -> str | None:
    """The shared workflow leaves the responder off when `push-runs-on` is missing or equals `runs-on`."""
    text = (directory / ".github" / "workflows" / "claude-code-review.yml").read_text(encoding="utf-8")
    value = yaml.safe_load(text)["jobs"]["review"]["with"].get("push-runs-on")
    if value is None:
        return "push-runs-on is not set"
    if re.fullmatch(r'"ubuntu-\d\d\.\d\d"', value) is None:
        return f"push-runs-on is {value!r}, not a versioned GitHub-hosted label"
    return None


def test_review_caller_turns_the_responder_on():
    assert _responder_problem(ROOT) is None


@pytest.mark.parametrize("value", [None, '"ubuntu-latest"', "${{ needs.runner.outputs.runs-on }}"])
def test_responder_check_fails_when_the_responder_would_stay_off(tmp_path, value):
    workflow = yaml.safe_load((WORKFLOWS / "claude-code-review.yml").read_text(encoding="utf-8"))
    inputs = workflow["jobs"]["review"]["with"]
    del inputs["push-runs-on"]
    if value is not None:
        inputs["push-runs-on"] = value
    target = tmp_path / ".github" / "workflows"
    target.mkdir(parents=True)
    (target / "claude-code-review.yml").write_text(yaml.safe_dump(workflow), encoding="utf-8")
    assert _responder_problem(tmp_path) is not None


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


GATE_CONDITION = (
    "${{ needs.runner.result != 'success' || contains(needs.*.result, 'failure')"
    " || contains(needs.*.result, 'cancelled') }}"
)


def _gate_step_problems(gate: dict) -> list[str]:
    """What is wrong with the gate step: its condition, continue-on-error, or the exit code it ends in."""
    (step,) = gate["steps"]
    problems = []
    if " ".join(str(step["if"]).split()) != GATE_CONDITION:
        problems.append("condition is not exactly the failure-or-cancelled test")
    if step.get("continue-on-error"):
        problems.append("continue-on-error")
    reached = subprocess.run(
        ["bash", "-c", step["run"]],
        env={"NEEDS": "{}", "PATH": os.environ["PATH"]},
        capture_output=True,
        text=True,
    )
    if reached.returncode != 1:
        problems.append(f"exits {reached.returncode} when reached")
    return problems


def test_gate_step_fails_when_reached_and_is_reached_only_on_failure_or_cancel():
    gate = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))["jobs"]["ci-ok"]
    assert _gate_step_problems(gate) == []


def test_gate_step_check_rejects_and_exit_0_and_continue_on_error():
    gate = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))["jobs"]["ci-ok"]
    (step,) = gate["steps"]
    cases = {
        "and": {**step, "if": step["if"].replace("||", "&&")},
        "exit0": {**step, "run": step["run"].replace("exit 1", "exit 0")},
        "continue": {**step, "continue-on-error": True},
    }
    for name, broken in cases.items():
        assert _gate_step_problems({"steps": [broken]}), name


def test_this_repo_and_each_scaffold_carry_one_pin_each():
    commit = re.compile(r"datacrew-space/ci-workflows/\.github/workflows/[\w.-]+@([0-9a-f]{40})")

    def pins(directory: Path) -> set[str]:
        found: set[str] = set()
        for path in (directory / ".github" / "workflows").glob("*.yml"):
            found.update(commit.findall(path.read_text(encoding="utf-8")))
        return found

    # Each side carries one commit; they need not be the same one (Renovate bumps this repo's callers).
    assert len(pins(ROOT)) == 1
    assert len(pins(ROOT / "scaffold" / "app")) == 1
    assert len(pins(ROOT / "scaffold" / "library")) == 1


SCAFFOLD = ROOT / "scaffold" / "app"
NOT_SUCCESS = re.compile(r"needs\.(\w+)\.result != '(\w+)'")
ANY_RESULT = re.compile(r"contains\(needs\.\*\.result, '(\w+)'\)")


def _gate_reached(gate: dict, results: dict[str, str]) -> bool:
    """Evaluate the gate step's `if:`, a list of `||` clauses, over job results; an unknown clause raises."""
    (step,) = gate["steps"]
    expression = str(step["if"]).strip().removeprefix("${{").removesuffix("}}")
    for clause in (part.strip() for part in expression.split("||")):
        if (m := NOT_SUCCESS.fullmatch(clause)) and results[m.group(1)] != m.group(2):
            return True
        if (m := ANY_RESULT.fullmatch(clause)) and m.group(1) in results.values():
            return True
        if not (NOT_SUCCESS.fullmatch(clause) or ANY_RESULT.fullmatch(clause)):
            raise AssertionError(f"unexpected gate clause {clause!r}")
    return False


def _gate_run(gate: dict, results: dict[str, str]) -> int:
    """Exit code of the gate job: its step runs only when the `if:` holds."""
    if not _gate_reached(gate, results):
        return 0
    (step,) = gate["steps"]
    return subprocess.run(
        ["bash", "-c", step["run"]],
        env={"NEEDS": "{}", "PATH": os.environ["PATH"]},
        capture_output=True,
        text=True,
    ).returncode


@pytest.mark.parametrize(
    ("runner", "other", "expected"),
    [
        ("success", "success", 0),
        ("success", "skipped", 0),
        ("success", "failure", 1),
        ("success", "cancelled", 1),
        ("failure", "success", 1),
        ("cancelled", "success", 1),
        ("skipped", "skipped", 1),
        ("skipped", "success", 1),
    ],
)
def test_gate_outcome_for_each_runner_and_job_result(runner, other, expected):
    gate = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))["jobs"]["ci-ok"]
    assert (
        _gate_run(
            gate,
            {
                "runner": runner,
                "python": other,
                "design-tooling": other,
                "ui-kit": other,
                "browser-checks": other,
                "starter": other,
            },
        )
        == expected
    )


APP_CALLER_FILES = ("dispatch-ready-issues.yml", "ready-when-green.yml", "auto-merge.yml", "pr-title.yml")


def jobs_text(text: str) -> list[str]:
    return [line for line in text.splitlines() if not line.lstrip().startswith("#")]


def _wiring_problems(directory: Path) -> list[str]:
    """With CI_RUNS_ON and CI_TRUSTED_ACTORS unset, where each job would run, and what is not the selector."""
    problems: list[str] = []
    for path in sorted((directory / ".github" / "workflows").glob("*.yml")):
        text = path.read_text(encoding="utf-8")
        jobs = yaml.safe_load(text)["jobs"]
        if path.name in APP_CALLER_FILES:
            # Holds a write token (pr-title: reads only the title): a fixed GitHub-hosted label, never the selector.
            for name, job in jobs.items():
                where = job["with"].get("runs-on")
                if where not in ('"ubuntu-24.04"', '"ubuntu-latest"') or "runner" in str(job.get("needs")):
                    problems.append(f"{path.name}: job {name} runs on {where!r}")
            if any("CI_RUNS_ON" in line or "self-hosted" in line for line in jobs_text(text)):
                problems.append(f"{path.name}: names the runner variable")
            continue
        selector = jobs["runner"]["with"]
        if selector["trusted-runs-on"] != "${{ vars.CI_RUNS_ON }}":
            problems.append(f"{path.name}: trusted-runs-on is not the variable alone")
        if selector["trusted-actors"] != "${{ vars.CI_TRUSTED_ACTORS || '[]' }}":
            problems.append(f"{path.name}: trusted-actors does not default to an empty list")
        for name, job in jobs.items():
            if name == "runner" or (name == "review-off-notice" and job["runs-on"] == "ubuntu-24.04"):
                continue
            where = job.get("runs-on") or job["with"].get("runs-on")
            if name == "ci-ok":
                ok = where in ("ubuntu-latest", "${{ fromJSON(needs.runner.outputs.runs-on || '\"ubuntu-latest\"') }}")
            else:
                ok = where in (
                    "${{ needs.runner.outputs.runs-on }}",
                    "${{ fromJSON(needs.runner.outputs.runs-on) }}",
                ) and "runner" in str(job.get("needs"))
            if not ok:
                problems.append(f"{path.name}: job {name} runs on {where!r}")
        code = "\n".join(
            line
            for line in text.replace("trusted-runs-on: ${{ vars.CI_RUNS_ON }}", "")
            .replace("select-runs-on: ${{ vars.CI_RUNS_ON }}", "")
            .splitlines()
            if not line.lstrip().startswith("#")
        )
        if "CI_RUNS_ON" in code or "self-hosted" in code:
            problems.append(f"{path.name}: names the runner variable or a self-hosted label outside the selector")
    return problems


def test_with_no_variables_set_every_job_of_this_repo_is_hosted():
    """Unset trusted-runs-on gives the selector's hosted answer, and every job takes the selector's answer."""
    assert _wiring_problems(ROOT) == []


def test_with_no_variables_set_every_job_of_the_scaffold_is_hosted():
    assert _wiring_problems(SCAFFOLD) == []


@pytest.mark.parametrize(("python", "node"), [(True, False), (False, True), (True, True)])
def test_with_no_variables_set_every_job_of_each_instance_is_hosted(tmp_path, python, node):
    instantiate_scaffold.instantiate(tmp_path / "app", python=python, node=node, vendor=dict)
    assert _wiring_problems(tmp_path / "app") == []


def test_selector_in_the_review_caller_runs_only_when_the_review_does():
    jobs = yaml.safe_load((WORKFLOWS / "claude-code-review.yml").read_text(encoding="utf-8"))["jobs"]
    assert jobs["runner"]["if"] == jobs["review"]["if"]
    assert jobs["review"]["needs"] == "runner"


def test_ui_kit_job_is_gated_and_runs_the_package_checks():
    workflow = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
    assert "ui-kit" in workflow["jobs"]["ci-ok"]["needs"]
    job = workflow["jobs"]["ui-kit"]
    assert job["defaults"]["run"]["working-directory"] == "packages/ui-kit"
    commands = [step["run"] for step in job["steps"] if "run" in step]
    assert commands == ["npm ci", "npm run typecheck", "npm test", "npm run build", "npm run test:next"]


def test_browser_checks_job_is_gated_and_runs_the_package_tests():
    workflow = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
    assert "browser-checks" in workflow["jobs"]["ci-ok"]["needs"]
    job = workflow["jobs"]["browser-checks"]
    assert job["defaults"]["run"]["working-directory"] == "packages/browser-checks"
    commands = [step["run"] for step in job["steps"] if "run" in step]
    assert commands == ["npm ci", "npx playwright-core install ffmpeg", "npm test", "npm run test:apps"]


def test_starter_job_is_gated_and_runs_the_instantiated_app():
    workflow = yaml.safe_load((WORKFLOWS / "ci.yml").read_text(encoding="utf-8"))
    assert "starter" in workflow["jobs"]["ci-ok"]["needs"]
    steps = workflow["jobs"]["starter"]["steps"]
    commands = [step["run"] for step in steps if "run" in step]
    assert commands == [
        "uv sync",
        'uv run python scripts/instantiate_scaffold.py "$RUNNER_TEMP/starter" --node',
        "npm ci",
        "npm run lint",
        "npm test",
        "npm run build",
        "npm run check",
        'uv run python scripts/ci_conformance.py "$RUNNER_TEMP/starter" --require-ci-apps',
    ]
    npm_steps = [step for step in steps if str(step.get("run", "")).startswith("npm")]
    assert {step["working-directory"] for step in npm_steps} == {"${{ runner.temp }}/starter"}


def test_instance_node_job_builds_and_runs_the_browser_check():
    instance = yaml.safe_load((SCAFFOLD / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    commands = [step["run"] for step in instance["jobs"]["node"]["steps"] if "run" in step]
    assert commands == ["npm ci", "npm run lint", "npm test", "npm run build", "npm run check"]


# --- the CI-app callers of the scaffold --------------------------------------------------------------------------


def _scaffold_workflow(name: str) -> dict:
    return yaml.safe_load((SCAFFOLD / ".github" / "workflows" / name).read_text(encoding="utf-8"))


def test_scaffold_dispatcher_is_off_unless_its_variable_is_true():
    job = _scaffold_workflow("dispatch-ready-issues.yml")["jobs"]["dispatch"]
    assert job["if"].startswith("${{ vars.ISSUE_DISPATCH_ENABLED == 'true' && (")


def test_scaffold_ready_when_green_is_off_unless_its_variable_is_true():
    job = _scaffold_workflow("ready-when-green.yml")["jobs"]["sweep"]
    assert job["if"].startswith("${{ vars.READY_WHEN_GREEN_ENABLED == 'true' &&")


def test_scaffold_ready_when_green_never_checks_out_pull_request_code():
    text = (SCAFFOLD / ".github" / "workflows" / "ready-when-green.yml").read_text(encoding="utf-8")
    workflow = yaml.safe_load(text)
    assert "pull_request_target" in workflow[True]
    assert "checkout" not in "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
    assert all("steps" not in job for job in workflow["jobs"].values())
    assert workflow[True]["workflow_run"]["workflows"] == [_scaffold_workflow("ci.yml")["name"]]
    assert workflow["jobs"]["sweep"]["with"]["ci-check"] == "ci-ok"


@pytest.mark.parametrize("name", ["dispatch-ready-issues.yml", "ready-when-green.yml"])
def test_scaffold_app_callers_read_infisical_coordinates_from_variables(name):
    (job,) = _scaffold_workflow(name)["jobs"].values()
    assert job["with"]["secret-source"] == "infisical"
    assert job["with"]["infisical-domain"] == "${{ vars.INFISICAL_DOMAIN }}"
    assert job["with"]["infisical-project-slug"] == "${{ vars.INFISICAL_PROJECT_SLUG }}"
    assert job["with"]["runs-on"] == '"ubuntu-24.04"'
    assert "needs" not in job


def test_scaffold_dispatcher_gets_the_agent_and_publish_identities_and_only_the_narrow_node_tools():
    job = _scaffold_workflow("dispatch-ready-issues.yml")["jobs"]["dispatch"]
    assert set(job["secrets"]) == {
        "INFISICAL_AGENT_CLIENT_ID",
        "INFISICAL_AGENT_CLIENT_SECRET",
        "INFISICAL_CLIENT_ID",
        "INFISICAL_CLIENT_SECRET",
    }
    assert job["with"]["setup-command"] == "npm ci"
    assert job["with"]["extra-allowed-tools"] == "Bash(npm test),Bash(npm run lint),Bash(npm run build)"
    assert "*" not in job["with"]["extra-allowed-tools"]


def test_scaffold_names_the_infisical_secret_names_and_folder():
    for name, secrets in (
        ("dispatch-ready-issues.yml", ("IMPLEMENTER_APP_ID", "IMPLEMENTER_APP_PRIVATE_KEY", "CLAUDE_CODE_OAUTH_TOKEN")),
        ("ready-when-green.yml", ("READY_APP_ID", "READY_APP_PRIVATE_KEY")),
    ):
        text = (SCAFFOLD / ".github" / "workflows" / name).read_text(encoding="utf-8")
        assert "/github" in text
        assert all(secret in text for secret in secrets)


def test_scaffold_review_caller_allows_the_two_app_bots():
    job = _scaffold_workflow("claude-code-review.yml")["jobs"]["review"]
    assert job["with"]["allowed-bots"] == "ci-implementer,ci-review-orchestrator"


def test_scaffold_pins_the_commit_with_the_on_by_default_reviewer():
    text = (SCAFFOLD / ".github" / "workflows" / "claude-code-review.yml").read_text(encoding="utf-8")
    pins = set(re.findall(r"[0-9a-f]{40}", text))
    assert len(pins) == 1
    assert text.count(pins.pop()) == 4


def test_scaffold_app_callers_stay_off_unless_true():
    for name, variable in (
        ("dispatch-ready-issues.yml", "ISSUE_DISPATCH_ENABLED"),
        ("ready-when-green.yml", "READY_WHEN_GREEN_ENABLED"),
    ):
        for job in _scaffold_workflow(name)["jobs"].values():
            assert f"vars.{variable} == 'true'" in job["if"]


def test_scaffold_off_notice_only_prints_and_is_not_a_failing_check():
    workflow = _scaffold_workflow("claude-code-review.yml")
    job = workflow["jobs"]["review-off-notice"]
    assert job["if"] == "${{ vars.CI_CODE_REVIEWER_ENABLED == 'false' && github.event.action != 'edited' }}"
    assert job["permissions"] == {}
    assert job["runs-on"] == "ubuntu-24.04"
    (step,) = job["steps"]
    assert "uses" not in step and "secrets" not in job and "needs" not in job
    assert "::warning title=CI code reviewer is off::" in step["run"]
    assert "GITHUB_STEP_SUMMARY" in step["run"]
    assert "exit" not in step["run"] and not step.get("continue-on-error")


def test_scaffold_off_notice_is_the_opposite_of_the_review_job():
    """The notice runs exactly when the review does not, and never on a title or body edit."""
    jobs = _scaffold_workflow("claude-code-review.yml")["jobs"]
    assert "vars.CI_CODE_REVIEWER_ENABLED != 'false'" in jobs["review"]["if"]
    assert "vars.CI_CODE_REVIEWER_ENABLED != 'false'" in jobs["runner"]["if"]
    assert "== 'false'" in jobs["review-off-notice"]["if"]
    assert "github.event.action != 'edited'" in jobs["review-off-notice"]["if"]


@pytest.mark.parametrize(("python", "node"), [(True, False), (False, True), (True, True)])
def test_instance_carries_the_dotfolders_with_the_app_callers_and_the_agent_prompt(tmp_path, python, node):
    instantiate_scaffold.instantiate(tmp_path / "app", python=python, node=node, vendor=dict)
    app = tmp_path / "app"
    for name in ("dispatch-ready-issues.yml", "ready-when-green.yml"):
        assert (app / ".github" / "workflows" / name).is_file()
    prompt = (app / ".agents" / "agents" / "ticket-implementer.md").read_text(encoding="utf-8")
    assert "## CI contract" in prompt and "pr-body.md" in prompt
    assert "scaffold:" not in prompt
    assert ("npm test" in prompt) is node
    assert ("uv run pytest" in prompt) is python
    workflow = yaml.safe_load((app / ".github" / "workflows" / "dispatch-ready-issues.yml").read_text(encoding="utf-8"))
    assert ("setup-command" in workflow["jobs"]["dispatch"]["with"]) is node


def test_agent_prompt_keeps_the_ci_contract_of_the_shared_example():
    text = (SCAFFOLD / ".agents" / "agents" / "ticket-implementer.md").read_text(encoding="utf-8")
    for line in (
        "- Commit locally with `git add` and `git commit`. Do not push, open a PR, comment or change labels:",
        "- Write the PR body to `$RUNNER_TEMP/out/pr-body.md`: a Summary, what you ran and saw as Evidence, and",
        "- If you made no commit, write in that file what blocked you. The issue then goes to a human.",
    ):
        assert line in text
