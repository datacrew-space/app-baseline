"""Every relative link in docs/patterns resolves, and the index is linked from AGENTS.md and README.md."""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
PATTERNS = ROOT / "docs" / "patterns"
DOCS = sorted(PATTERNS.glob("*.md"))
LINK = re.compile(r"\]\(([^)\s]+)\)")


def relative_links(text: str) -> list[str]:
    targets = [target for target in LINK.findall(text) if not re.match(r"[a-z][a-z0-9+.-]*:", target)]
    return [target for target in targets if not target.startswith("#")]


def test_there_are_pattern_docs() -> None:
    assert (PATTERNS / "README.md") in DOCS


@pytest.mark.parametrize("doc", DOCS, ids=lambda path: path.name)
def test_relative_links_resolve(doc: Path) -> None:
    for target in relative_links(doc.read_text(encoding="utf-8")):
        path = target.split("#", 1)[0]
        assert (doc.parent / path).exists(), f"{doc.name}: {target} does not exist"


@pytest.mark.parametrize("name", ["AGENTS.md", "README.md"])
def test_the_index_is_linked(name: str) -> None:
    assert "docs/patterns/README.md" in (ROOT / name).read_text(encoding="utf-8")


def test_every_pattern_doc_is_in_the_index() -> None:
    index = (PATTERNS / "README.md").read_text(encoding="utf-8")
    for doc in DOCS:
        if doc.name != "README.md":
            assert f"]({doc.name})" in index, f"{doc.name} is not in the index"
