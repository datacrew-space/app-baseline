"""Every shared library the scaffold depends on is listed in docs/patterns/libraries.md."""

import json
import re
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
INDEX = ROOT / "docs" / "patterns" / "libraries.md"
SHARED = re.compile(r"^(@datacrew-space/|crew-|app-baseline-|domain-state$)")
PACKAGE_JSON_GROUPS = ("dependencies", "devDependencies", "peerDependencies", "optionalDependencies")


def _python_name(requirement: str) -> str:
    return re.split(r"[\s<>=!~;\[(]", requirement, maxsplit=1)[0]


def scaffold_libraries(scaffold: Path) -> set[str]:
    names: set[str] = set()
    for path in scaffold.rglob("package.json"):
        if "node_modules" in path.parts:
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        for group in PACKAGE_JSON_GROUPS:
            names.update(data.get(group, {}))
    for path in scaffold.rglob("pyproject.toml"):
        if "node_modules" in path.parts:
            continue
        data = tomllib.loads(path.read_text(encoding="utf-8"))
        project = data.get("project", {})
        requirements = list(project.get("dependencies", []))
        for group in project.get("optional-dependencies", {}).values():
            requirements.extend(group)
        for group in data.get("dependency-groups", {}).values():
            requirements.extend(req for req in group if isinstance(req, str))
        names.update(_python_name(req) for req in requirements)
    return {name for name in names if SHARED.match(name)}


def missing_from_index(libraries: set[str], index: str) -> list[str]:
    return sorted(name for name in libraries if f"`{name}`" not in index)


def test_the_scaffold_uses_shared_libraries() -> None:
    assert scaffold_libraries(ROOT / "scaffold")


def test_every_scaffold_library_is_indexed() -> None:
    missing = missing_from_index(scaffold_libraries(ROOT / "scaffold"), INDEX.read_text(encoding="utf-8"))
    assert not missing, f"not in docs/patterns/libraries.md: {missing}"


def test_a_library_missing_from_the_index_is_caught(tmp_path: Path) -> None:
    (tmp_path / "package.json").write_text('{"dependencies": {"@datacrew-space/not-indexed": "1.0.0"}}')
    (tmp_path / "pyproject.toml").write_text(
        '[project]\nname = "x"\ndependencies = ["crew-unlisted>=1"]\n'
        '[project.optional-dependencies]\nextra = ["app-baseline-unlisted"]\n'
        '[dependency-groups]\ndev = ["domain-state>=1", {include-group = "other"}]\n'
    )
    found = scaffold_libraries(tmp_path)
    assert found == {"@datacrew-space/not-indexed", "crew-unlisted", "app-baseline-unlisted", "domain-state"}
    index = INDEX.read_text(encoding="utf-8")
    assert missing_from_index(found, index) == ["@datacrew-space/not-indexed", "app-baseline-unlisted", "crew-unlisted"]
