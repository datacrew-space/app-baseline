"""Instantiating the scaffold: variants are selectable and the result is exactly the chosen blocks."""

from pathlib import Path

import instantiate_scaffold
import pytest
from instantiate_scaffold import DestinationNotEmptyError, NoVariantError, instantiate

ROOT = Path(__file__).resolve().parents[1]


def _ci(dest: Path) -> str:
    return (dest / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")


def test_python_only_has_the_shared_job_and_no_node_job(tmp_path):
    instantiate(tmp_path / "a", python=True, node=False)
    ci = _ci(tmp_path / "a")
    assert "python-ci.yml@" in ci
    assert "setup-node" not in ci
    assert "needs.node" not in ci


def test_node_only_has_the_node_job_and_no_shared_python_job(tmp_path):
    instantiate(tmp_path / "a", python=False, node=True)
    ci = _ci(tmp_path / "a")
    assert "setup-node" in ci
    assert "python-ci.yml" not in ci
    assert "needs.python" not in ci


def test_both_has_both_jobs_in_the_gate(tmp_path):
    instantiate(tmp_path / "a", python=True, node=True)
    ci = _ci(tmp_path / "a")
    assert "needs.python.result" in ci
    assert "needs.node.result" in ci


def test_instance_has_no_marker_lines_and_always_has_the_review_caller(tmp_path):
    instantiate(tmp_path / "a", python=True, node=True)
    assert "scaffold:" not in _ci(tmp_path / "a")
    assert (tmp_path / "a" / ".github" / "workflows" / "claude-code-review.yml").is_file()


def test_no_variant_raises(tmp_path):
    with pytest.raises(NoVariantError):
        instantiate(tmp_path / "a", python=False, node=False)
    assert not (tmp_path / "a").exists()


def test_non_empty_destination_raises_and_is_untouched(tmp_path):
    (tmp_path / "keep.txt").write_text("mine", encoding="utf-8")
    with pytest.raises(DestinationNotEmptyError):
        instantiate(tmp_path, python=True, node=False)
    assert [p.name for p in tmp_path.iterdir()] == ["keep.txt"]


def test_existing_empty_destination_is_allowed(tmp_path):
    instantiate(tmp_path, python=True, node=False)
    assert (tmp_path / ".github" / "workflows" / "ci.yml").is_file()


def test_cli_selects_variants_and_reports_the_files(tmp_path, capsys):
    assert instantiate_scaffold.main([str(tmp_path / "a"), "--python"]) == 0
    assert "ci.yml" in capsys.readouterr().out
    assert "setup-node" not in _ci(tmp_path / "a")


def test_cli_without_a_variant_exits_2(tmp_path, capsys):
    assert instantiate_scaffold.main([str(tmp_path / "a")]) == 2
    assert "variant" in capsys.readouterr().err
