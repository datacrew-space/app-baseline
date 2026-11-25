"""Copy `scaffold/app/` into a new directory, keeping only the blocks of the chosen variants.

A scaffold file marks a block with `# scaffold:begin:<variant>` and `# scaffold:end:<variant>` on lines
of their own; any other comment that starts with `# scaffold` raises. A block is kept when its variant is
chosen; the marker lines are always dropped.
The variants are `python` and `node`; at least one must be chosen.
"""

import argparse
import re
import sys
from collections.abc import Sequence
from pathlib import Path

SCAFFOLD_DIR = Path(__file__).resolve().parents[1] / "scaffold" / "app"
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


def instantiate(dest: Path, *, python: bool, node: bool, scaffold_dir: Path = SCAFFOLD_DIR) -> list[Path]:
    """Write the scaffold for the chosen variants into `dest`; return the written paths, relative to `dest`."""
    chosen = {name for name, on in (("python", python), ("node", node)) if on}
    if not chosen:
        raise NoVariantError("choose at least one variant: python, node")
    dest = Path(dest)
    if dest.exists() and not dest.is_dir():
        raise DestinationNotADirectoryError(f"{dest} exists and is not a directory")
    if dest.exists() and any(dest.iterdir()):
        raise DestinationNotEmptyError(f"{dest} is not empty")
    written: list[Path] = []
    for source in sorted(p for p in scaffold_dir.rglob("*") if p.is_file()):
        relative = source.relative_to(scaffold_dir)
        target = dest / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        text = _render(source.read_text(encoding="utf-8"), chosen, relative.as_posix())
        target.write_text(text, encoding="utf-8", newline="\n")
        written.append(relative)
    return written


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("dest", type=Path, help="empty or new directory to write into")
    parser.add_argument("--python", action="store_true", help="include the shared Python CI job")
    parser.add_argument("--node", action="store_true", help="include the Node lint and test job")
    args = parser.parse_args(argv)
    try:
        written = instantiate(args.dest, python=args.python, node=args.node)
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
