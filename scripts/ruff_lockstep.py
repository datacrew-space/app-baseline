"""Check that the ruff pre-commit hook and the ruff dev dependency are the same version.

`check(repo_path)` returns one line per difference; an empty list means they match. The hook's `rev` is
`v<version>`, the dev pin is `ruff==<version>`; the leading `v` is ignored. Exit codes of the command: 0 equal,
1 different, 2 a pin could not be found.
"""

import argparse
import re
import sys
import tomllib
from collections.abc import Sequence
from pathlib import Path

import yaml

HOOK_REPO = "astral-sh/ruff-pre-commit"
DEV_PIN = re.compile(r"^ruff==(\S+)$")


class MissingPinError(Exception):
    """The hook or the dev pin of ruff is not in the checkout."""


def _hook_rev(repo: Path) -> str:
    config = yaml.safe_load((repo / ".pre-commit-config.yaml").read_text(encoding="utf-8")) or {}
    for entry in config.get("repos") or []:
        if isinstance(entry, dict) and HOOK_REPO in str(entry.get("repo", "")):
            return str(entry["rev"]).removeprefix("v")
    raise MissingPinError(f"no {HOOK_REPO} hook in .pre-commit-config.yaml")


def _dev_pin(repo: Path) -> str:
    project = tomllib.loads((repo / "pyproject.toml").read_text(encoding="utf-8"))
    groups = project.get("dependency-groups") or {}
    for requirements in groups.values():
        for requirement in requirements:
            if isinstance(requirement, str) and (match := DEV_PIN.match(requirement.replace(" ", ""))):
                return match.group(1)
    raise MissingPinError("no `ruff==<version>` in the dependency groups of pyproject.toml")


def check(repo_path: Path) -> list[str]:
    repo = Path(repo_path)
    hook, pin = _hook_rev(repo), _dev_pin(repo)
    if hook == pin:
        return []
    return [f"the ruff-pre-commit rev is {hook} but pyproject.toml pins ruff=={pin}; make them equal"]


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("repo", type=Path, nargs="?", default=Path.cwd())
    args = parser.parse_args(argv)
    try:
        problems = check(args.repo)
    except (MissingPinError, FileNotFoundError) as error:
        sys.stderr.write(f"{error}\n")
        return 2
    for line in problems:
        sys.stdout.write(f"{line}\n")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
