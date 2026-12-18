"""The plugin manifest is valid JSON, has the required fields and declares no skill list (skills load from `skills/`)."""

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / ".claude-plugin" / "plugin.json"


def test_manifest_is_valid_json_with_required_fields():
    data = json.loads(MANIFEST.read_text(encoding="utf-8"))
    for field in ("name", "version", "description", "repository"):
        assert data[field], f"plugin.json is missing {field}"
    assert data["name"] == "app-baseline"


def test_start_app_skill_is_where_the_plugin_loads_skills():
    skill = ROOT / "skills" / "start-app" / "SKILL.md"
    head = skill.read_text(encoding="utf-8").split("---")[1]
    assert "name: start-app" in head
    assert "disable-model-invocation" not in head
    assert "skills" not in json.loads(MANIFEST.read_text(encoding="utf-8"))


def test_read_an_app_skill_names_its_inputs_and_steps():
    skill = ROOT / "skills" / "read-an-app" / "SKILL.md"
    text = skill.read_text(encoding="utf-8")
    head = text.split("---")[1]
    assert "name: read-an-app" in head
    assert "disable-model-invocation" not in head
    for needle in ("Base URL", "Credential", "/llms.txt", "/openapi.json", "/docs", "If `/llms.txt` is missing"):
        assert needle in text, f"read-an-app is missing {needle}"
