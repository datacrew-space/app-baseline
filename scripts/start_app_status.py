"""Report where `start-app` stands for a folder, and the next step. Read-only: it writes nothing.

Prints `key: value` lines (plugin, scaffold, guides, next) and exits 0. Exit 3 when the `mattpocock-skills`
plugin is not installed, with install instructions on stderr. Exit 2 when the folder is not a directory.

The plugin is found by name under `<plugins>/cache/*/mattpocock-skills/<version>/`, newest version first.
`<plugins>` is `--plugins-dir`, else `$APP_BASELINE_PLUGINS_DIR`, else `$CLAUDE_CONFIG_DIR/plugins`, else
`~/.claude/plugins`. A tracker holds the spec and the tickets, so the owner of the run says whether those are
done (`--spec-done`, `--tickets-done`) after checking the tracker.

Next steps, in order: install-plugin, scaffold, ticket-guides, grill, to-spec, to-tickets, ci-flows.
"""

import argparse
import os
import re
import sys
from collections.abc import Sequence
from pathlib import Path

PLUGIN = "mattpocock-skills"
REQUIRED_SKILLS = (
    "grill-with-docs",
    "to-spec",
    "to-tickets",
    "setup-matt-pocock-skills",
    "grilling",
    "domain-modeling",
)
SCAFFOLD_FILES = ("AGENTS.md", ".github/workflows/ci.yml")
GUIDE_FILES = ("docs/agents/issue-tracker.md", "docs/agents/triage-labels.md", "docs/agents/domain.md")
INSTALL = (
    f"The {PLUGIN} plugin is not installed. Install it from the mattpocock/skills repository in your agent tool\n"
    "(for Claude Code: add that repository as a marketplace, then install the plugin), start a new session, and\n"
    "run this again. start-app reads its grill-with-docs, to-spec and to-tickets skills as installed, never a copy.\n"
)


class PluginMissingError(Exception):
    """The mattpocock-skills plugin is not installed where the plugin folder says."""


def plugins_dir(given: Path | None) -> Path:
    if given is not None:
        return given
    if os.environ.get("APP_BASELINE_PLUGINS_DIR"):
        return Path(os.environ["APP_BASELINE_PLUGINS_DIR"])
    config = os.environ.get("CLAUDE_CONFIG_DIR")
    return (Path(config) if config else Path.home() / ".claude") / "plugins"


def _version_key(name: str) -> tuple[int, ...]:
    numbers = re.findall(r"\d+", name)
    return tuple(int(n) for n in numbers)


def find_plugin(root: Path) -> tuple[str, Path]:
    """The newest installed version and its folder, among versions that hold every skill start-app reads."""
    candidates = [path for path in sorted(root.glob(f"cache/*/{PLUGIN}/*")) if path.is_dir()]
    complete = [
        path for path in candidates if all(any(path.glob(f"skills/*/{skill}/SKILL.md")) for skill in REQUIRED_SKILLS)
    ]
    if not complete:
        raise PluginMissingError(f"no complete {PLUGIN} under {root / 'cache'}")
    newest = max(complete, key=lambda path: _version_key(path.name))
    return newest.name, newest


def next_step(*, scaffold: bool, guides: bool, spec_done: bool, tickets_done: bool) -> str:
    if not scaffold:
        return "scaffold"
    if not guides:
        return "ticket-guides"
    if tickets_done:
        return "ci-flows"
    if spec_done:
        return "to-tickets"
    return "grill"


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=Path)
    parser.add_argument("--plugins-dir", type=Path)
    parser.add_argument("--spec-done", action="store_true", help="the spec is on the tracker")
    parser.add_argument("--tickets-done", action="store_true", help="the tickets are on the tracker")
    args = parser.parse_args(argv)
    if not args.folder.is_dir():
        sys.stderr.write(f"{args.folder} is not a directory\n")
        return 2
    try:
        version, path = find_plugin(plugins_dir(args.plugins_dir))
    except PluginMissingError as error:
        sys.stdout.write("plugin: missing\nnext: install-plugin\n")
        sys.stderr.write(f"{error}\n{INSTALL}")
        return 3
    scaffold = all((args.folder / name).is_file() for name in SCAFFOLD_FILES)
    guides = all((args.folder / name).is_file() for name in GUIDE_FILES)
    step = next_step(
        scaffold=scaffold, guides=guides, spec_done=args.spec_done or args.tickets_done, tickets_done=args.tickets_done
    )
    sys.stdout.write(
        f"plugin: {PLUGIN} {version}\nplugin-path: {path}\nscaffold: {'present' if scaffold else 'missing'}\n"
        f"guides: {'present' if guides else 'missing'}\nspec: {'done' if args.spec_done or args.tickets_done else 'not recorded'}\n"
        f"next: {step}\n"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
