"""Copy `scaffold/app/` into a new directory, keeping only the blocks of the chosen variants.

A scaffold file marks a block with `# scaffold:begin:<variant>` and `# scaffold:end:<variant>` on lines
of their own; any other comment that starts with `# scaffold` raises. A block is kept when its variant is
chosen; the marker lines are always dropped.
The variants are `python` and `node`; at least one must be chosen.

With `library=True` (`--library`) the files of `scaffold/library/` replace the app ones (`ci.yml`,
`claude-code-review.yml`, `ready-when-green.yml`): no runner selector, no `pull_request_target`, GitHub-hosted
runners only, for a repository that takes fork pull requests. It also writes `.github/ci-app-deviations.yml` with
`profile: library`, so the profile is stated and never inferred.

`publish.yml` (`PYTHON_ONLY`) is the same file for an app and a library; a node-only instance has none.

The node variant is an npm-workspaces app. Its files sit at the top level names in `NODE_ONLY`; a python-only
instance has none of them. Nothing is published, so the node variant also packs `ui-kit`, `browser-checks` and
`design-tooling` from this repository (`npm pack`) and writes them, unpacked, to `vendor/<name>/` with a
`vendor/README.md`; the app depends on `file:vendor/<name>`. Files that are not UTF-8 text are copied as bytes.
Folders named `.git`, `node_modules`, `.next` and `dist` in the scaffold are never copied.
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
import uuid
from collections.abc import Callable, Sequence
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
SCAFFOLD_DIR = ROOT / "scaffold" / "app"
LIBRARY_DIR = ROOT / "scaffold" / "library"
LIBRARY_PROFILE_FILE = ".github/ci-app-deviations.yml"
LIBRARY_PROFILE = (
    "# State of this repository's CI callers against scaffold/app/ of app-baseline: the library profile (hosted\n"
    "# runners unless ci.yml uses the runner selector, no pull_request_target). Each deviation is {workflow, field, value, reason}.\n"
    "# See docs/adopting-ci.md.\n"
    "profile: library\n"
    "deviations: []\n"
)
PACKAGES_DIR = ROOT / "packages"
VENDORED = ("ui-kit", "browser-checks", "design-tooling")
NODE_ONLY = (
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
PYTHON_ONLY = (".github/workflows/publish.yml",)  # publishes a Python package; nothing to do in a node-only app
SKIPPED_FOLDERS = frozenset({".git", "node_modules", ".next", "dist"})
NPM_TIMEOUT_SECONDS = 600
MARKER = re.compile(r"^\s*#\s*scaffold:(begin|end):(\w+)\s*$")
MARKER_LIKE = re.compile(r"^\s*#\s*scaffold")
VARIANTS = ("python", "node")


class ScaffoldError(Exception):
    """Base class for scaffold instantiation failures."""


class NoVariantError(ScaffoldError):
    """Neither the python nor the node variant was chosen."""


class DestinationNotEmptyError(ScaffoldError):
    """The destination exists and holds files; the scaffold never overwrites."""


class DestinationNotADirectoryError(ScaffoldError):
    """The destination exists and is not a directory."""


class ScaffoldMarkerError(ScaffoldError):
    """A scaffold file has an unknown, unbalanced or nested marker."""


class NpmNotFoundError(ScaffoldError):
    """The node variant needs npm to pack the app-baseline packages, and npm is not on PATH."""


class WriteFailedError(ScaffoldError):
    """Writing the instance failed (disk full, path too long, no permission); nothing was left behind."""


class PackFailedError(ScaffoldError):
    """`npm ci` or `npm pack` failed, or its tarball was not what a package should contain."""


def _render(text: str, chosen: set[str], name: str) -> str:
    kept: list[str] = []
    open_variant: str | None = None
    for number, line in enumerate(text.splitlines(keepends=True), start=1):
        marker = MARKER.match(line)
        if marker is None:
            if MARKER_LIKE.match(line):
                raise ScaffoldMarkerError(f"{name}:{number}: malformed scaffold marker {line.strip()!r}")
            if open_variant is None or open_variant in chosen:
                kept.append(line)
            continue
        kind, variant = marker.groups()
        if variant not in VARIANTS:
            raise ScaffoldMarkerError(f"{name}:{number}: unknown variant {variant!r}")
        if kind == "begin":
            if open_variant is not None:
                raise ScaffoldMarkerError(f"{name}:{number}: block {variant!r} opened inside {open_variant!r}")
            open_variant = variant
        else:
            if open_variant != variant:
                raise ScaffoldMarkerError(f"{name}:{number}: end of {variant!r} without its begin")
            open_variant = None
    if open_variant is not None:
        raise ScaffoldMarkerError(f"{name}: block {open_variant!r} is never closed")
    return "".join(kept)


def _npm(npm: str, args: list[str], cwd: Path, name: str) -> str:
    try:
        done = subprocess.run(  # noqa: S603 - the program is the npm found on PATH, the arguments are literals
            [npm, *args], cwd=cwd, capture_output=True, text=True, timeout=NPM_TIMEOUT_SECONDS, check=False
        )
    except subprocess.TimeoutExpired as error:
        raise PackFailedError(f"{name}: `npm {' '.join(args)}` did not finish in {NPM_TIMEOUT_SECONDS} s") from error
    if done.returncode != 0:
        tail = "\n".join((done.stdout + done.stderr).strip().splitlines()[-15:])
        raise PackFailedError(f"{name}: `npm {' '.join(args)}` exited {done.returncode}\n{tail}")
    return done.stdout


def _tarball_files(tarball: Path, name: str) -> dict[str, bytes]:
    """The files of an npm tarball, keyed by path with the leading `package/` removed."""
    files: dict[str, bytes] = {}
    with tarfile.open(tarball) as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            path = PurePosixPath(member.name)
            if path.parts[0] != "package" or ".." in path.parts or path.is_absolute():
                raise PackFailedError(f"{name}: tarball member {member.name!r} is outside package/")
            files[PurePosixPath(*path.parts[1:]).as_posix()] = archive.extractfile(member).read()  # type: ignore[union-attr]
    return files


def _runtime_manifest(data: bytes) -> bytes:
    """The package's manifest without `devDependencies` and `scripts`: the app installs what the package needs to run."""
    manifest = json.loads(data)
    for key in ("devDependencies", "scripts"):
        manifest.pop(key, None)
    return f"{json.dumps(manifest, indent=2)}\n".encode()


def _git(root: Path, *args: str) -> str:
    try:
        done = subprocess.run(  # noqa: S603, S607 - fixed arguments
            ["git", "-C", str(root), *args], capture_output=True, text=True, check=True
        )
    except (OSError, subprocess.CalledProcessError) as error:
        raise PackFailedError(f"cannot read the app-baseline git state of {root}: {error}") from error
    return done.stdout.strip()


def _app_baseline_commit(root: Path = ROOT) -> str:
    return _git(root, "rev-parse", "HEAD")


def _packages_dirty(root: Path = ROOT) -> bool:
    """Whether `packages/` has changes that the commit does not hold, so the vendored copy is not that commit's."""
    return bool(_git(root, "status", "--porcelain", "--untracked-files=all", "--", "packages"))


def vendor_packages(
    *,
    packages_dir: Path = PACKAGES_DIR,
    names: Sequence[str] = VENDORED,
    commit: str | None = None,
    dirty: bool | None = None,
) -> dict[str, bytes]:
    """Pack each package with `npm pack` and return `vendor/<name>/<file>` -> bytes, plus `vendor/README.md`.

    A package whose `prepack` builds it gets `npm ci` first when it has no `node_modules`. Nothing is written
    to the destination here, so a failure leaves no half-written app. `vendor/README.md` names the commit, and says
    "(with uncommitted changes)" when `packages/` differs from it (`dirty`, found with git when not given).
    """
    npm = shutil.which("npm")
    if npm is None:
        raise NpmNotFoundError("the node variant packs the app-baseline packages with npm, which is not on PATH")
    commit = commit or _app_baseline_commit()
    if dirty is None:
        dirty = _packages_dirty()
    source = f"`{commit}`" + (" (with uncommitted changes)" if dirty else "")
    vendored: dict[str, bytes] = {}
    rows: list[str] = []
    with tempfile.TemporaryDirectory(prefix="scaffold-pack-") as scratch:
        for name in names:
            folder = packages_dir / name
            manifest_path = folder / "package.json"
            if not manifest_path.is_file():
                raise PackFailedError(f"{name}: {manifest_path} does not exist")
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            if "prepack" in manifest.get("scripts", {}) and not (folder / "node_modules").is_dir():
                _npm(npm, ["ci", "--no-audit", "--no-fund"], folder, name)
            out = Path(scratch) / name
            out.mkdir()
            listed = _npm(npm, ["pack", str(folder), "--pack-destination", str(out), "--silent"], folder, name)
            tarball = out / listed.strip().splitlines()[-1]
            for path, data in _tarball_files(tarball, name).items():
                if path == "package.json":
                    data = _runtime_manifest(data)
                vendored[f"vendor/{name}/{path}"] = data
            rows.append(f"| `{manifest['name']}` | {manifest['version']} | `vendor/{name}/` |")
    table = "\n".join(rows)
    vendored["vendor/README.md"] = (
        "# vendor\n\n"
        "Packages from app-baseline that this app depends on as `file:vendor/<name>`, because none is published.\n"
        f"They were packed (`npm pack`) from app-baseline commit {source}, with `devDependencies` and `scripts`\n"
        "removed from each `package.json`.\n\n"
        f"| Package | Version | Folder |\n| --- | --- | --- |\n{table}\n\n"
        "## Refresh\n\n"
        "1. In an app-baseline checkout at the commit you want, run\n"
        "   `uv run python scripts/instantiate_scaffold.py <new-folder> --node`.\n"
        "2. Replace this folder with `<new-folder>/vendor/`, and update the commit above.\n"
        "3. Run `npm install` to refresh `package-lock.json`, then `npm run lint`, `npm test`, `npm run build` and\n"
        "   `npm run check`.\n"
    ).encode()
    return vendored


def _is_node_only(relative: Path) -> bool:
    return relative.parts[0] in NODE_ONLY


def _is_unchosen(relative: Path, chosen: set[str]) -> bool:
    return (_is_node_only(relative) and "node" not in chosen) or (
        relative.as_posix() in PYTHON_ONLY and "python" not in chosen
    )


def instantiate(
    dest: Path,
    *,
    python: bool,
    node: bool,
    scaffold_dir: Path = SCAFFOLD_DIR,
    vendor: Callable[[], dict[str, bytes]] = vendor_packages,
    library: bool = False,
    library_dir: Path = LIBRARY_DIR,
) -> list[Path]:
    """Write the scaffold for the chosen variants into `dest`; return the written paths, relative to `dest`.

    `vendor` returns the packed packages as `path -> bytes`; it runs only for the node variant, before anything
    is written. With `library`, each file under `library_dir` replaces the scaffold file of the same path.
    """
    chosen = {name for name, on in (("python", python), ("node", node)) if on}
    if not chosen:
        raise NoVariantError("choose at least one variant: python, node")
    dest = Path(dest)
    if dest.exists() and not dest.is_dir():
        raise DestinationNotADirectoryError(f"{dest} exists and is not a directory")
    if dest.exists() and any(dest.iterdir()):
        raise DestinationNotEmptyError(f"{dest} is not empty")
    vendored = vendor() if "node" in chosen else {}
    if library:
        vendored = {**vendored, LIBRARY_PROFILE_FILE: LIBRARY_PROFILE.encode()}
    # Write beside `dest`, then move the result in, so a failed write leaves nothing behind and the retry is not refused.
    try:
        dest.parent.mkdir(parents=True, exist_ok=True)
        staging = _make_staging(dest)
    except OSError as error:
        raise WriteFailedError(f"cannot write beside {dest}: {error}") from error
    try:
        written = _write(staging, chosen, scaffold_dir, vendored, library_dir if library else None)
        _move_in(staging, dest)
    except OSError as error:
        raise WriteFailedError(f"cannot write {dest}: {error}; nothing was left behind") from error
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return written


def _make_staging(dest: Path) -> Path:
    """A new folder beside `dest` with the default mode (`tempfile.mkdtemp` would make it 0700, and it may become `dest`)."""
    while True:
        staging = dest.parent / f".{dest.name}.{uuid.uuid4().hex[:8]}.partial"
        try:
            staging.mkdir()
        except FileExistsError:
            continue
        return staging


def _move_in(staging: Path, dest: Path) -> None:
    """Make `staging` the folder `dest`. An existing empty `dest` is kept (it may be the working directory): the
    entries move into it, and on a failure only the entries moved so far are removed, so it is empty again."""
    if not dest.exists():
        os.replace(staging, dest)
        return
    moved: list[Path] = []
    try:
        for entry in sorted(staging.iterdir()):
            target = dest / entry.name
            os.replace(entry, target)
            moved.append(target)
    except OSError:
        for target in moved:
            if target.is_dir() and not target.is_symlink():
                shutil.rmtree(target, ignore_errors=True)
            else:
                target.unlink(missing_ok=True)
        raise


def _sources(scaffold_dir: Path, library_dir: Path | None) -> dict[Path, Path]:
    """Relative path -> the file to copy; a file of `library_dir` replaces the scaffold's, and must replace one."""
    sources = {p.relative_to(scaffold_dir): p for p in scaffold_dir.rglob("*") if p.is_file()}
    if library_dir is not None:
        for variant in (p for p in library_dir.rglob("*") if p.is_file()):
            relative = variant.relative_to(library_dir)
            if relative not in sources:
                raise ScaffoldMarkerError(f"library file {relative.as_posix()} replaces no scaffold file")
            sources[relative] = variant
    return sources


def _write(
    out: Path, chosen: set[str], scaffold_dir: Path, vendored: dict[str, bytes], library_dir: Path | None = None
) -> list[Path]:
    written: list[Path] = []
    for relative, source in sorted(_sources(scaffold_dir, library_dir).items()):
        if SKIPPED_FOLDERS.intersection(relative.parts) or _is_unchosen(relative, chosen):
            continue
        target = out / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        data = source.read_bytes()
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            text = None
        if text is None or "\0" in text:
            target.write_bytes(data)
        else:
            target.write_text(_render(text, chosen, relative.as_posix()), encoding="utf-8", newline="\n")
        written.append(relative)
    for name, data in sorted(vendored.items()):
        target = out / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        written.append(Path(name))
    return written


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dest", type=Path, help="empty or new directory to write into")
    parser.add_argument("--python", action="store_true", help="include the shared Python CI job")
    parser.add_argument("--node", action="store_true", help="include the Next.js starter app and its Node CI job")
    parser.add_argument(
        "--library",
        action="store_true",
        help="use the ready-when-green caller without pull_request_target (hosted runners only), for libraries",
    )
    args = parser.parse_args(argv)
    try:
        written = instantiate(args.dest, python=args.python, node=args.node, library=args.library)
    except NoVariantError:
        sys.stderr.write("choose at least one variant: --python, --node\n")
        return 2
    except ScaffoldError as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for relative in written:
        sys.stdout.write(f"{relative.as_posix()}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
