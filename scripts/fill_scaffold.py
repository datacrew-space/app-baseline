"""Add the scaffold files a folder lacks, and change nothing that is already there.

`instantiate_scaffold.py` refuses a folder that holds files. This script renders the scaffold into a scratch
folder with it, then copies each file the target does not have. A file that exists (even an empty one or a
dangling link) is never read, changed or reported as added. Prints `added <path>` per copied file and
`kept <n> existing files`. Exit codes: 0 done, 2 nothing chosen, target is a file, or the scaffold failed.
"""

import argparse
import shutil
import sys
import tempfile
from collections.abc import Callable, Sequence
from pathlib import Path

from instantiate_scaffold import ScaffoldError, instantiate


def fill_missing(
    dest: Path,
    *,
    python: bool,
    node: bool,
    render: Callable[..., list[Path]] = instantiate,
) -> tuple[list[Path], int]:
    """Copy the missing scaffold files into `dest`; return (added paths, count of files kept)."""
    dest = Path(dest)
    if dest.exists() and not dest.is_dir():
        raise NotADirectoryError(f"{dest} exists and is not a directory")
    added: list[Path] = []
    kept = 0
    with tempfile.TemporaryDirectory(prefix="fill-scaffold-") as scratch:
        staged = Path(scratch) / "app"
        for relative in render(staged, python=python, node=node):
            target = dest / relative
            if target.exists() or target.is_symlink():
                kept += 1
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(staged / relative, target)
            added.append(relative)
    return added, kept


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dest", type=Path, help="new or existing folder")
    parser.add_argument("--python", action="store_true", help="include the shared Python CI job")
    parser.add_argument("--node", action="store_true", help="include the Next.js starter app and its Node CI job")
    args = parser.parse_args(argv)
    try:
        added, kept = fill_missing(args.dest, python=args.python, node=args.node)
    except (ScaffoldError, NotADirectoryError) as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for relative in added:
        sys.stdout.write(f"added {relative.as_posix()}\n")
    sys.stdout.write(f"kept {kept} existing files\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
