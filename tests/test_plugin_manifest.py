"""The plugin manifest is valid JSON, has the required fields and declares no skills yet."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / ".claude-plugin" / "plugin.json"


def test_manifest_is_valid_json_with_required_fields():
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    for field in ("name", "version", "description", "repository"):
        assert data[field], f"plugin.json is missing {field}"
    assert data["name"] == "app-baseline"


def test_no_skills_yet():
    assert not list((ROOT / "skills").glob("*/SKILL.md"))
