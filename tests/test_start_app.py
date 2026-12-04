"""start-app: links resolve, one pointer in the scaffold, plugin discovery, the next step, missing files only."""

import re
import subprocess
import sys
from pathlib import Path

import pytest
from fill_scaffold import fill_missing
from fill_scaffold import main as fill_main
from start_app_status import PluginMissingError, find_plugin, next_step
from start_app_status import main as status_main

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "skills" / "start-app" / "SKILL.md"
SKILLS = ("grill-with-docs", "to-spec", "to-tickets", "setup-matt-pocock-skills", "grilling", "domain-modeling")


def make_plugin(plugins: Path, version: str, *, skills=SKILLS, market: str = "m") -> Path:
    base = plugins / "cache" / market / "mattpocock-skills" / version
    for skill in skills:
        folder = base / "skills" / "engineering" / skill
        folder.mkdir(parents=True)
        (folder / "SKILL.md").write_text("x", encoding="utf-8")
    return base


def test_relative_links_resolve():
    text = SKILL.read_text(encoding="utf-8")
    targets = [t for t in re.findall(r"\]\(([^)\s]+)\)", text) if not re.match(r"[a-z][a-z0-9+.-]*:", t)]
    assert targets
    for target in targets:
        assert (SKILL.parent / target.split("#")[0]).exists(), target


def test_external_links_pin_one_ci_workflows_commit():
    shas = set(re.findall(r"datacrew-space/ci-workflows/blob/([0-9a-f]{40})/", SKILL.read_text(encoding="utf-8")))
    assert len(shas) == 1


def test_trigger_requires_app_baseline_and_not_start_project():
    head = SKILL.read_text(encoding="utf-8").split("---")[1]
    assert "app-baseline" in head
    assert "start-project" not in head


def test_scaffold_agents_has_exactly_one_setup_pointer():
    text = (ROOT / "scaffold" / "app" / "AGENTS.md").read_text(encoding="utf-8")
    assert text.count("datacrew-space/app-baseline/blob/main/AGENTS.md") == 1
    assert "skills/start-app/SKILL.md" in (ROOT / "AGENTS.md").read_text(encoding="utf-8")
    assert "set-up-tickets" not in text


def test_newest_complete_version_wins(tmp_path):
    make_plugin(tmp_path, "1.3.2")
    make_plugin(tmp_path, "1.10.0", market="other")
    make_plugin(tmp_path, "9.0.0", skills=("grilling",))  # incomplete: ignored
    assert find_plugin(tmp_path)[0] == "1.10.0"


def test_missing_plugin_stops_with_install_instructions(tmp_path, capsys):
    folder = tmp_path / "app"
    folder.mkdir()
    assert status_main([str(folder), "--plugins-dir", str(tmp_path / "none")]) == 3
    captured = capsys.readouterr()
    assert "next: install-plugin" in captured.out
    assert "mattpocock/skills" in captured.err
    assert not list(folder.iterdir())  # read-only


def test_find_plugin_raises_when_absent(tmp_path):
    with pytest.raises(PluginMissingError):
        find_plugin(tmp_path)


@pytest.mark.parametrize(
    ("kwargs", "expected"),
    [
        ({"scaffold": False, "guides": False, "spec_done": False, "tickets_done": False}, "scaffold"),
        ({"scaffold": True, "guides": False, "spec_done": False, "tickets_done": False}, "ticket-guides"),
        ({"scaffold": True, "guides": True, "spec_done": False, "tickets_done": False}, "grill"),
        ({"scaffold": True, "guides": True, "spec_done": True, "tickets_done": False}, "to-tickets"),
        ({"scaffold": True, "guides": True, "spec_done": True, "tickets_done": True}, "ci-flows"),
        ({"scaffold": False, "guides": True, "spec_done": True, "tickets_done": True}, "scaffold"),
    ],
)
def test_next_step(kwargs, expected):
    assert next_step(**kwargs) == expected


def test_status_progresses_with_the_folder(tmp_path, capsys):
    plugins = tmp_path / "plugins"
    make_plugin(plugins, "1.3.2")
    folder = tmp_path / "app"
    folder.mkdir()
    assert status_main([str(folder), "--plugins-dir", str(plugins)]) == 0
    assert "next: scaffold" in capsys.readouterr().out
    fill_missing(folder, python=True, node=False)
    status_main([str(folder), "--plugins-dir", str(plugins)])
    assert "next: ticket-guides" in capsys.readouterr().out
    for name in ("issue-tracker", "triage-labels", "domain"):
        (folder / "docs" / "agents").mkdir(parents=True, exist_ok=True)
        (folder / "docs" / "agents" / f"{name}.md").write_text("g", encoding="utf-8")
    status_main([str(folder), "--plugins-dir", str(plugins)])
    out = capsys.readouterr().out
    assert "next: grill" in out
    assert "plugin: mattpocock-skills 1.3.2" in out


def test_plugins_dir_comes_from_the_environment(tmp_path, monkeypatch, capsys):
    make_plugin(tmp_path / "p", "2.0.0")
    monkeypatch.setenv("APP_BASELINE_PLUGINS_DIR", str(tmp_path / "p"))
    assert status_main([str(tmp_path)]) == 0
    assert "mattpocock-skills 2.0.0" in capsys.readouterr().out


def test_fill_keeps_existing_files_and_adds_the_rest(tmp_path):
    (tmp_path / "AGENTS.md").write_text("mine", encoding="utf-8")
    (tmp_path / ".github" / "workflows").mkdir(parents=True)
    (tmp_path / ".github" / "workflows" / "ci.yml").write_bytes(b"")
    added, kept = fill_missing(tmp_path, python=True, node=False)
    assert (tmp_path / "AGENTS.md").read_text(encoding="utf-8") == "mine"
    assert (tmp_path / ".github" / "workflows" / "ci.yml").read_bytes() == b""
    assert kept == 2
    assert Path("AGENTS.md") not in added
    assert added
    assert fill_missing(tmp_path, python=True, node=False)[0] == []


def test_fill_cli_new_folder_and_nothing_chosen(tmp_path, capsys):
    assert fill_main([str(tmp_path / "new")]) == 2
    assert fill_main([str(tmp_path / "new"), "--python"]) == 0
    assert (tmp_path / "new" / "AGENTS.md").is_file()
    assert "kept 0 existing files" in capsys.readouterr().out


def test_fill_refuses_a_file_target(tmp_path):
    target = tmp_path / "f"
    target.write_text("x", encoding="utf-8")
    assert fill_main([str(target), "--python"]) == 2


def test_status_script_runs_as_a_program(tmp_path):
    done = subprocess.run(  # noqa: S603
        [
            sys.executable,
            "-I",
            str(ROOT / "scripts" / "start_app_status.py"),
            str(tmp_path),
            "--plugins-dir",
            str(tmp_path),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert done.returncode == 3
