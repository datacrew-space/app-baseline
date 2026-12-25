"""Every manifest says MIT, and every package carries the licence text that `npm pack` ships into an app."""

import json
import tomllib
from pathlib import Path

import instantiate_scaffold
import pytest

ROOT = Path(__file__).resolve().parents[1]
PACKAGES = sorted(path.parent for path in ROOT.glob("packages/*/package.json"))


def test_there_are_packages() -> None:
    assert PACKAGES


def test_the_licence_names_the_owner() -> None:
    text = (ROOT / "LICENSE").read_text(encoding="utf-8")
    assert text.startswith("MIT License\n")
    assert "DataCrew LLC" in text


def test_pyproject_and_plugin_say_mit() -> None:
    project = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    plugin = json.loads((ROOT / ".claude-plugin" / "plugin.json").read_text(encoding="utf-8"))
    assert (project["license"], plugin["license"]) == ("MIT", "MIT")


@pytest.mark.parametrize("package", PACKAGES, ids=lambda path: path.name)
def test_a_package_says_mit_and_carries_the_licence(package: Path) -> None:
    manifest = json.loads((package / "package.json").read_text(encoding="utf-8"))
    lock = json.loads((package / "package-lock.json").read_text(encoding="utf-8"))
    assert manifest["license"] == "MIT"
    assert lock["packages"][""]["license"] == "MIT"
    assert (package / "LICENSE").read_bytes() == (ROOT / "LICENSE").read_bytes()


@pytest.mark.parametrize("library", [False, True], ids=["app", "library"])
def test_a_new_repository_starts_with_the_same_licence(tmp_path: Path, library: bool) -> None:
    instantiate_scaffold.instantiate(tmp_path / "new", python=True, node=False, library=library)
    assert (tmp_path / "new" / "LICENSE").read_bytes() == (ROOT / "LICENSE").read_bytes()


def test_the_starter_lockfile_says_mit_for_the_vendored_packages() -> None:
    lock = json.loads((ROOT / "scaffold" / "app" / "package-lock.json").read_text(encoding="utf-8"))
    vendored = {key: entry["license"] for key, entry in lock["packages"].items() if key.startswith("vendor/")}
    assert vendored
    assert set(vendored.values()) == {"MIT"}
