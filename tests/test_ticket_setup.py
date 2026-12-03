"""An instantiated repo carries the ticket setup: docs/agents, the Agent skills block and the label script."""

import os
import re
import shutil
import subprocess
from pathlib import Path

import pytest
from instantiate_scaffold import instantiate

TRIAGE_LABELS = ("needs-triage", "needs-info", "ready-for-agent", "ready-for-human", "wontfix")
DOCS = ("issue-tracker.md", "triage-labels.md", "domain.md", "ensure-triage-labels.sh")
SH = shutil.which("sh")
needs_sh = pytest.mark.skipif(SH is None, reason="no POSIX sh on PATH")

FAKE_GH = """#!/bin/sh
# Fake gh: labels live one per line in $FAKE_GH_STATE; $FAKE_GH_DENY makes every call fail.
[ -n "${FAKE_GH_DENY:-}" ] && { echo "HTTP 403: no access" >&2; exit 1; }
echo "$@" >> "$FAKE_GH_STATE.calls"
case "$1 $2" in
  "label list") cat "$FAKE_GH_STATE" ;;
  "label create") echo "$3" >> "$FAKE_GH_STATE" ;;
  *) exit 9 ;;
esac
"""


@pytest.fixture(params=[(True, False), (False, True), (True, True)], ids=["python", "node", "both"])
def instance(request, tmp_path) -> Path:
    python, node = request.param
    dest = tmp_path / "app"
    instantiate(dest, python=python, node=node, vendor=dict)
    return dest


def test_every_variant_gets_the_docs_and_script(instance):
    for name in DOCS:
        assert (instance / "docs" / "agents" / name).is_file(), name


def test_agents_block_links_resolve_in_every_variant(instance):
    text = (instance / "AGENTS.md").read_text(encoding="utf-8")
    assert "## Agent skills" in text
    assert "scaffold:" not in text
    links = re.findall(r"`(docs/agents/[\w.-]+)`", text.replace("\n", " "))
    assert {"docs/agents/issue-tracker.md", "docs/agents/triage-labels.md", "docs/agents/domain.md"} <= set(links)
    for link in links:
        assert (instance / link).is_file(), link


def test_triage_doc_and_script_list_the_same_labels(instance):
    docs = instance / "docs" / "agents"
    table = (docs / "triage-labels.md").read_text(encoding="utf-8")
    script = (docs / "ensure-triage-labels.sh").read_text(encoding="utf-8")
    for label in TRIAGE_LABELS:
        assert f"`{label}`" in table
        assert re.search(rf"^{label}\|", script, re.MULTILINE)


def test_upstream_credit_is_in_each_adapted_doc(instance):
    for name in ("issue-tracker.md", "triage-labels.md", "domain.md"):
        assert "mattpocock/skills" in (instance / "docs" / "agents" / name).read_text(encoding="utf-8")


@pytest.fixture
def fake_gh(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    fake = bin_dir / "gh"
    fake.write_text(FAKE_GH, encoding="utf-8", newline="\n")
    fake.chmod(0o755)
    state = tmp_path / "labels.txt"
    state.write_text("", encoding="utf-8")
    return bin_dir, state


def _run(instance: Path, bin_dir: Path, state: Path, *, deny: bool = False, path: str | None = None):
    env = {
        **os.environ,
        "FAKE_GH_STATE": state.as_posix(),
        "PATH": path or f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
    }
    env.pop("FAKE_GH_DENY", None)
    if deny:
        env["FAKE_GH_DENY"] = "1"
    return subprocess.run(  # noqa: S603 - fixed program and a script from the scaffold
        [SH, "docs/agents/ensure-triage-labels.sh"], cwd=instance, env=env, capture_output=True, text=True, check=False
    )


@needs_sh
def test_script_creates_only_the_missing_labels(tmp_path, fake_gh):
    bin_dir, state = fake_gh
    state.write_text("needs-triage\nbug\n", encoding="utf-8")
    instance = tmp_path / "app"
    instantiate(instance, python=True, node=False)
    done = _run(instance, bin_dir, state)
    assert done.returncode == 0, done.stderr
    assert state.read_text(encoding="utf-8").split() == ["needs-triage", "bug", *TRIAGE_LABELS[1:]]
    assert "exists  needs-triage" in done.stdout
    assert "created wontfix" in done.stdout


@needs_sh
def test_second_run_changes_nothing(tmp_path, fake_gh):
    bin_dir, state = fake_gh
    instance = tmp_path / "app"
    instantiate(instance, python=True, node=False)
    assert _run(instance, bin_dir, state).returncode == 0
    after_first = state.read_text(encoding="utf-8")
    calls = Path(f"{state}.calls").read_text(encoding="utf-8").count("label create")
    done = _run(instance, bin_dir, state)
    assert done.returncode == 0
    assert state.read_text(encoding="utf-8") == after_first
    assert Path(f"{state}.calls").read_text(encoding="utf-8").count("label create") == calls == 5
    assert "created" not in done.stdout


@needs_sh
def test_script_fails_clearly_without_access(tmp_path, fake_gh):
    bin_dir, state = fake_gh
    instance = tmp_path / "app"
    instantiate(instance, python=True, node=False)
    done = _run(instance, bin_dir, state, deny=True)
    assert done.returncode == 1
    assert "cannot list the labels" in done.stderr
    assert state.read_text(encoding="utf-8") == ""


@needs_sh
def test_script_fails_clearly_without_gh(tmp_path, fake_gh):
    bin_dir, state = fake_gh
    empty = tmp_path / "empty"
    empty.mkdir()
    instance = tmp_path / "app"
    instantiate(instance, python=True, node=False)
    done = _run(instance, bin_dir, state, path=str(empty))
    assert done.returncode == 1
    assert "gh CLI is not installed" in done.stderr
