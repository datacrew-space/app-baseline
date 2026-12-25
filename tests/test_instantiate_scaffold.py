"""Instantiating the scaffold: variants are selectable and the result is exactly the chosen blocks."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import instantiate_scaffold
import pytest
import yaml
from instantiate_scaffold import (
    DestinationNotADirectoryError,
    DestinationNotEmptyError,
    NoVariantError,
    NpmNotFoundError,
    PackFailedError,
    ScaffoldMarkerError,
    WriteFailedError,
    instantiate,
    vendor_packages,
)

ROOT = Path(__file__).resolve().parents[1]
NODE_FILES = (
    "package.json",
    "package-lock.json",
    "eslint.config.mjs",
    "tokens.json",
    "web",
    "host",
    "packages",
    "scripts",
    "checks",
    "test",
)


def no_vendor() -> dict[str, bytes]:
    """Stands in for the real pack step, which runs npm; the vendoring tests below run it on tiny packages."""
    return {}


def _ci(dest: Path) -> str:
    return (dest / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")


def test_python_only_has_the_shared_job_and_no_node_job(tmp_path):
    instantiate(tmp_path / "a", python=True, node=False)
    ci = _ci(tmp_path / "a")
    assert "python-ci.yml@" in ci
    assert "setup-node" not in ci
    assert yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"] == ["runner", "python"]


def test_node_only_has_the_node_job_and_no_shared_python_job(tmp_path):
    instantiate(tmp_path / "a", python=False, node=True, vendor=no_vendor)
    ci = _ci(tmp_path / "a")
    assert "setup-node" in ci
    assert "python-ci.yml" not in ci
    assert yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"] == ["runner", "node"]


def test_both_has_both_jobs_in_the_gate(tmp_path):
    instantiate(tmp_path / "a", python=True, node=True, vendor=no_vendor)
    ci = _ci(tmp_path / "a")
    needs = yaml.safe_load(ci)["jobs"]["ci-ok"]["needs"]
    assert needs == ["runner", "python", "node"]


def test_instance_has_no_marker_lines_and_always_has_the_review_caller(tmp_path):
    instantiate(tmp_path / "a", python=True, node=True, vendor=no_vendor)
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


def test_binary_file_is_copied_byte_for_byte(tmp_path):
    source = _scaffold(tmp_path, "text\n")
    blob = b"\x89PNG\r\n\x1a\n\x00\xff\xfe# scaffold:begin:node\r\n"
    (source / "logo.png").write_bytes(blob)
    instantiate(tmp_path / "out", python=True, node=False, scaffold_dir=source)
    assert (tmp_path / "out" / "logo.png").read_bytes() == blob


def test_vcs_dependency_and_build_folders_are_never_copied(tmp_path):
    source = _scaffold(tmp_path, "keep\n")
    for folder in (".git", "node_modules", ".next", "dist", "web/dist", "packages/pages/node_modules"):
        (source / folder).mkdir(parents=True)
        (source / folder / "junk.js").write_text("x", encoding="utf-8")
    instantiate(tmp_path / "out", python=True, node=False, scaffold_dir=source)
    assert [p.relative_to(tmp_path / "out").as_posix() for p in (tmp_path / "out").rglob("*") if p.is_file()] == [
        "f.yml"
    ]


def test_python_only_has_no_node_files_and_never_runs_npm(tmp_path):
    def vendor() -> dict[str, bytes]:
        raise AssertionError("python-only must not vendor")

    instantiate(tmp_path / "a", python=True, node=False, vendor=vendor)
    for name in (*NODE_FILES, "vendor"):
        assert not (tmp_path / "a" / name).exists(), name
    gitignore = (tmp_path / "a" / ".gitignore").read_text(encoding="utf-8")
    assert "node_modules" not in gitignore


@pytest.mark.parametrize("python", [False, True])
def test_node_variants_have_the_app_and_its_vendored_packages(tmp_path, python):
    instantiate(tmp_path / "a", python=python, node=True, vendor=lambda: {"vendor/ui-kit/package.json": b"{}\n"})
    for name in NODE_FILES:
        assert (tmp_path / "a" / name).exists(), name
    assert (tmp_path / "a" / "vendor" / "ui-kit" / "package.json").read_bytes() == b"{}\n"
    assert "node_modules" in (tmp_path / "a" / ".gitignore").read_text(encoding="utf-8")
    assert "scaffold:" not in (tmp_path / "a" / "README.md").read_text(encoding="utf-8")


def test_non_empty_destination_is_not_overwritten_and_nothing_is_packed(tmp_path):
    (tmp_path / "package.json").write_text("mine", encoding="utf-8")

    def vendor() -> dict[str, bytes]:
        raise AssertionError("must not pack into a destination that is refused")

    with pytest.raises(DestinationNotEmptyError):
        instantiate(tmp_path, python=False, node=True, vendor=vendor)
    assert [p.name for p in tmp_path.iterdir()] == ["package.json"]
    assert (tmp_path / "package.json").read_text(encoding="utf-8") == "mine"


def test_failed_vendoring_leaves_no_destination(tmp_path):
    def vendor() -> dict[str, bytes]:
        raise PackFailedError("boom")

    with pytest.raises(PackFailedError):
        instantiate(tmp_path / "a", python=False, node=True, vendor=vendor)
    assert not (tmp_path / "a").exists()


@pytest.mark.parametrize("existing", [False, True])
def test_failed_write_leaves_nothing_and_the_retry_works(tmp_path, monkeypatch, existing):
    dest = tmp_path / "a"
    if existing:
        dest.mkdir()
    real = instantiate_scaffold._render
    calls = []

    def failing(text, chosen, name):
        calls.append(name)
        if len(calls) == 3:
            raise OSError("disk full")
        return real(text, chosen, name)

    monkeypatch.setattr(instantiate_scaffold, "_render", failing)
    with pytest.raises(WriteFailedError, match="disk full"):
        instantiate(dest, python=True, node=False)
    assert dest.exists() is existing
    assert sorted(p.name for p in tmp_path.iterdir()) == (["a"] if existing else [])
    assert not any(dest.iterdir()) if existing else True
    monkeypatch.setattr(instantiate_scaffold, "_render", real)
    instantiate(dest, python=True, node=False)
    assert (dest / ".github" / "workflows" / "ci.yml").is_file()
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a"]


def test_cli_reports_a_failed_write_without_a_traceback(tmp_path, monkeypatch, capsys):
    def failing(text, chosen, name):
        raise OSError("path too long")

    monkeypatch.setattr(instantiate_scaffold, "_render", failing)
    assert instantiate_scaffold.main([str(tmp_path / "a"), "--python"]) == 2
    assert "path too long" in capsys.readouterr().err
    assert list(tmp_path.iterdir()) == []


def test_python_only_readme_names_no_command_that_cannot_run(tmp_path):
    instantiate(tmp_path / "a", python=True, node=False)
    readme = (tmp_path / "a" / "README.md").read_text(encoding="utf-8")
    assert not (tmp_path / "a" / "pyproject.toml").exists()
    assert "uv sync" not in readme and "uv run" not in readme and "npm" not in readme


def _packages(tmp_path: Path, names=("one", "two")) -> Path:
    packages = tmp_path / "packages"
    for name in names:
        folder = packages / name
        (folder / "src").mkdir(parents=True)
        (folder / "package.json").write_text(
            json.dumps(
                {
                    "name": f"@x/{name}",
                    "version": "1.2.3",
                    "files": ["src"],
                    "dependencies": {"dep": "^1"},
                    "devDependencies": {"dev-only": "^1"},
                    "scripts": {"test": "echo"},
                }
            ),
            encoding="utf-8",
        )
        (folder / "src" / "index.js").write_bytes(b"export {};\n")
        (folder / "src" / "blob.bin").write_bytes(b"\x00\xff\x01")
    return packages


def test_vendor_packs_each_package_into_a_folder_and_records_version_and_commit(tmp_path):
    files = vendor_packages(packages_dir=_packages(tmp_path), names=("one", "two"), commit="abc123")
    assert files["vendor/one/package.json"].startswith(b"{")
    assert files["vendor/two/src/index.js"] == b"export {};\n"
    assert files["vendor/one/src/blob.bin"] == b"\x00\xff\x01"
    readme = files["vendor/README.md"].decode("utf-8")
    assert "@x/one" in readme and "1.2.3" in readme and "abc123" in readme
    assert not any(name.startswith("vendor/one/package/") for name in files)


def test_vendor_readme_says_when_the_packages_have_uncommitted_changes(tmp_path):
    packages = _packages(tmp_path)
    clean = vendor_packages(packages_dir=packages, names=("one",), commit="abc123", dirty=False)
    dirty = vendor_packages(packages_dir=packages, names=("one",), commit="abc123", dirty=True)
    assert "uncommitted" not in clean["vendor/README.md"].decode("utf-8")
    assert "`abc123` (with uncommitted changes)" in dirty["vendor/README.md"].decode("utf-8")


def test_packages_dirty_follows_git(tmp_path):
    def git(*args):
        subprocess.run(
            ["git", "-C", str(tmp_path), "-c", "user.name=t", "-c", "user.email=t@t", *args],
            check=True,
            capture_output=True,
        )

    git("init", "-q")
    _packages(tmp_path, names=("one",))
    git("add", "-A")
    git("commit", "-q", "-m", "x")
    assert instantiate_scaffold._packages_dirty(tmp_path) is False
    (tmp_path / "packages" / "one" / "src" / "index.js").write_bytes(b"changed\n")
    assert instantiate_scaffold._packages_dirty(tmp_path) is True


def test_vendored_manifest_keeps_dependencies_but_drops_dev_dependencies_and_scripts(tmp_path):
    files = vendor_packages(packages_dir=_packages(tmp_path), names=("one",), commit="abc123")
    manifest = json.loads(files["vendor/one/package.json"])
    assert manifest["dependencies"] == {"dep": "^1"}
    assert manifest["version"] == "1.2.3"
    assert "devDependencies" not in manifest
    assert "scripts" not in manifest


@pytest.mark.skipif(shutil.which("npm") is None, reason="needs npm")
def test_failed_pack_raises_a_named_error(tmp_path):
    packages = _packages(tmp_path)
    (packages / "two" / "package.json").unlink()
    with pytest.raises(PackFailedError, match="two"):
        vendor_packages(packages_dir=packages, names=("one", "two"), commit="abc123")


def test_missing_npm_raises_a_named_error(tmp_path, monkeypatch):
    monkeypatch.setattr(instantiate_scaffold.shutil, "which", lambda name: None)
    with pytest.raises(NpmNotFoundError):
        vendor_packages(packages_dir=_packages(tmp_path), names=("one",), commit="abc123")
    assert instantiate_scaffold.main([str(tmp_path / "a"), "--node"]) == 2
    assert not (tmp_path / "a").exists()


def test_committed_lockfile_matches_the_packages_it_vendors():
    """`npm ci` after instantiation needs the lock to agree with the vendored packages' versions and dependencies."""
    lock = json.loads((ROOT / "scaffold" / "app" / "package-lock.json").read_text(encoding="utf-8"))["packages"]
    for name in instantiate_scaffold.VENDORED:
        manifest = json.loads((ROOT / "packages" / name / "package.json").read_text(encoding="utf-8"))
        entry = lock[f"vendor/{name}"]
        assert entry["version"] == manifest["version"], name
        assert entry.get("dependencies", {}) == manifest.get("dependencies", {}), name
        assert entry.get("peerDependencies", {}) == manifest.get("peerDependencies", {}), name
        assert "devDependencies" not in entry, name


def test_dot_destination_is_an_empty_current_directory_that_is_kept(tmp_path):
    here = tmp_path / "app"
    here.mkdir()
    script = ROOT / "scripts" / "instantiate_scaffold.py"
    done = subprocess.run(  # noqa: S603 - the interpreter running the tests and a repo script
        [sys.executable, str(script), ".", "--python"], cwd=here, capture_output=True, text=True, check=False
    )
    assert done.returncode == 0, done.stderr
    assert (here / ".github" / "workflows" / "ci.yml").is_file()
    assert sorted(p.name for p in tmp_path.iterdir()) == ["app"]


def test_failure_part_way_through_the_moves_leaves_an_existing_destination_empty(tmp_path, monkeypatch):
    dest = tmp_path / "a"
    dest.mkdir()
    real = os.replace
    moves = []

    def failing(source, target):
        if Path(target).parent == dest:
            moves.append(target)
            if len(moves) == 2:
                raise OSError("cannot move")
        real(source, target)

    monkeypatch.setattr(instantiate_scaffold.os, "replace", failing)
    with pytest.raises(WriteFailedError, match="cannot move"):
        instantiate(dest, python=True, node=False)
    assert len(moves) == 2
    assert dest.is_dir() and list(dest.iterdir()) == []
    assert sorted(p.name for p in tmp_path.iterdir()) == ["a"]
    monkeypatch.setattr(instantiate_scaffold.os, "replace", real)
    instantiate(dest, python=True, node=False)
    assert (dest / ".github" / "workflows" / "ci.yml").is_file()


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX permission bits")
@pytest.mark.parametrize("existing", [False, True])
def test_created_folder_has_the_default_mode_not_the_staging_folders_0700(tmp_path, existing):
    dest = tmp_path / "a"
    if existing:
        dest.mkdir()
    umask = os.umask(0)
    os.umask(umask)
    instantiate(dest, python=True, node=False)
    assert dest.stat().st_mode & 0o777 == 0o777 & ~umask


@pytest.mark.parametrize("library", [False, True])
def test_only_a_python_instance_has_the_publish_caller(tmp_path, library):
    publish = Path(".github/workflows/publish.yml")
    for python, node in ((True, False), (True, True), (False, True)):
        dest = tmp_path / f"{python}-{node}"
        written = instantiate(dest, python=python, node=node, vendor=dict, library=library)
        assert (publish in written) is python
        assert (dest / publish).is_file() is python
