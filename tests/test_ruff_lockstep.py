"""The ruff pre-commit hook and the ruff dev pin are one version: the check names a difference."""

from pathlib import Path

import pytest
from ruff_lockstep import MissingPinError, check

ROOT = Path(__file__).resolve().parents[1]


def _repo(tmp_path: Path, hook: str, pin: str) -> Path:
    (tmp_path / ".pre-commit-config.yaml").write_text(
        "repos:\n"
        "  - repo: https://github.com/astral-sh/ruff-pre-commit\n"
        f"    rev: {hook}\n"
        "    hooks:\n"
        "      - id: ruff-check\n",
        encoding="utf-8",
    )
    (tmp_path / "pyproject.toml").write_text(
        f'[dependency-groups]\ndev = ["pytest>=8", "ruff=={pin}"]\n', encoding="utf-8"
    )
    return tmp_path


def test_this_repo_hook_rev_equals_the_dev_pin():
    assert check(ROOT) == []


def test_equal_versions_pass_with_or_without_the_v_prefix(tmp_path):
    assert check(_repo(tmp_path, "v0.17.8", "0.17.8")) == []


def test_a_hook_rev_that_differs_from_the_dev_pin_is_named(tmp_path):
    problems = check(_repo(tmp_path, "v0.17.4", "0.17.8"))
    assert len(problems) == 1
    assert "0.17.4" in problems[0] and "0.17.8" in problems[0]


def test_a_missing_pin_raises(tmp_path):
    (tmp_path / ".pre-commit-config.yaml").write_text("repos: []\n", encoding="utf-8")
    (tmp_path / "pyproject.toml").write_text("[project]\nname = 'x'\n", encoding="utf-8")
    with pytest.raises(MissingPinError):
        check(tmp_path)
