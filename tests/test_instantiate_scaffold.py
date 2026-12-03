"""Instantiating the scaffold: variants are selectable and the result is exactly the chosen blocks."""

from pathlib import Path

import instantiate_scaffold
import pytest
import yaml
from instantiate_scaffold import (
    DestinationNotADirectoryError,
    DestinationNotEmptyError,
    NoVariantError,
    ScaffoldMarkerError,
    instantiate,
)

ROOT = Path(__file__).resolve().parents[1]


def _ci(dest: Path) -> str:
    return (dest / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")


def test_python_only_has_the_shared_job_and_no_node_job(tmp_path):
    instantiate(tmp_path / "a", python=True, node=False)
    ci = _ci(tmp_path / "a")
    assert "python-ci.yml@" in ci
    assert "setup-node" not in ci
    assert yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"] == ["runner", "python"]


def test_node_only_has_the_node_job_and_no_shared_python_job(tmp_path):
    instantiate(tmp_path / "a", python=False, node=True)
    ci = _ci(tmp_path / "a")
    assert "setup-node" in ci
    assert "python-ci.yml" not in ci
    assert yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"] == ["runner", "node"]


def test_both_has_both_jobs_in_the_gate(tmp_path):
    instantiate(tmp_path / "a", python=True, node=True)
    ci = _ci(tmp_path / "a")
    needs = yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"]
    assert needs == ["runner", "python", "node"]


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


def _scaffold(tmp_path: Path, text: str) -> Path:
    source = tmp_path / "scaffold"
    source.mkdir()
    (source / "f.yml").write_text(text, encoding="utf-8", newline="\n")
    return source


def test_marker_without_a_space_is_matched(tmp_path):
    source = _scaffold(tmp_path, "a\n#scaffold:begin:node\nnode-only\n#scaffold:end:node\nz\n")
    instantiate(tmp_path / "out", python=True, node=False, scaffold_dir=source)
    assert (tmp_path / "out" / "f.yml").read_text(encoding="utf-8") == "a\nz\n"


@pytest.mark.parametrize("line", ["# scaffold:begin", "# scaffold: begin:node", "# scaffold:begin:node extra"])
def test_malformed_marker_raises_instead_of_being_kept(tmp_path, line):
    source = _scaffold(tmp_path, f"{line}\nx\n")
    with pytest.raises(ScaffoldMarkerError, match="f.yml:1"):
        instantiate(tmp_path / "out", python=True, node=False, scaffold_dir=source)


def test_file_as_destination_raises_a_named_error(tmp_path):
    file = tmp_path / "file"
    file.write_text("x", encoding="utf-8")
    with pytest.raises(DestinationNotADirectoryError):
        instantiate(file, python=True, node=False)
    assert instantiate_scaffold.main([str(file), "--python"]) == 2


def test_cli_selects_variants_and_reports_the_files(tmp_path, capsys):
    assert instantiate_scaffold.main([str(tmp_path / "a"), "--python"]) == 0
    assert "ci.yml" in capsys.readouterr().out
    assert "setup-node" not in _ci(tmp_path / "a")


def test_cli_without_a_variant_exits_2(tmp_path, capsys):
    assert instantiate_scaffold.main([str(tmp_path / "a")]) == 2
    assert "variant" in capsys.readouterr().err
