"""The Pydantic models and the JSON Schemas describe the same documents and cannot drift apart."""

from collections.abc import Iterator
from typing import Any

import pytest
from entitlements import models
from entitlements.schemas import SCHEMA_NAMES, Example, bad_examples, good_examples, load_schema, validator_for
from pydantic import BaseModel, ValidationError

MODEL_FOR: dict[str, type[BaseModel]] = {
    "manifest": models.Manifest,
    "grant": models.Grant,
    "grants-response": models.GrantsResponse,
    "principals-response": models.PrincipalsResponse,
}


def test_every_schema_has_a_model() -> None:
    assert set(MODEL_FOR) == set(SCHEMA_NAMES)


@pytest.mark.parametrize("example", good_examples(), ids=lambda e: e.id)
def test_a_model_accepts_every_good_example(example: Example) -> None:
    MODEL_FOR[example.schema].model_validate(example.document)


@pytest.mark.parametrize("example", bad_examples(), ids=lambda e: e.id)
def test_a_model_rejects_every_bad_example(example: Example) -> None:
    with pytest.raises(ValidationError):
        MODEL_FOR[example.schema].model_validate(example.document)


def _shape(node: dict[str, Any], root: dict[str, Any], is_model: bool) -> Any:
    """Reduce a schema to names, required fields and enums, which both sides must agree on."""
    if "$ref" in node:
        ref = node["$ref"]
        if ref.startswith("#/$defs/"):
            return _shape(root["$defs"][ref.rsplit("/", 1)[1]], root, is_model)
        if "common#" in ref:
            return _shape(load_schema("common")["$defs"][ref.rsplit("/", 1)[1]], root, is_model)
        return _shape(load_schema(ref.rsplit(":", 1)[1]), root, is_model)
    if "const" in node:
        return ("enum", (node["const"],))
    if "enum" in node:
        return ("enum", tuple(node["enum"]))
    if node.get("type") == "array":
        return ("array", _shape(node["items"], root, is_model))
    if node.get("type") == "object":
        props = node.get("properties", {})
        return (
            "object",
            {name: _shape(value, root, is_model) for name, value in props.items()},
            tuple(sorted(node.get("required", []))),
        )
    return (node["type"],)


@pytest.mark.parametrize("name", sorted(MODEL_FOR))
def test_model_and_schema_have_the_same_shape(name: str) -> None:
    schema = load_schema(name)
    model_schema = MODEL_FOR[name].model_json_schema()
    assert _shape(schema, schema, False) == _shape(model_schema, model_schema, True)


def test_an_email_field_is_rejected_anywhere() -> None:
    principal = {"issuer": "https://issuer.example.test", "subject": "u-1", "type": "person", "email": "a@example.test"}
    with pytest.raises(ValidationError):
        models.Principal.model_validate(principal)
    with pytest.raises(ValidationError):
        models.Grant.model_validate({"principal": principal, "kind": "doc", "resource": "d", "level": "read"})


def test_models_are_frozen_and_hashable() -> None:
    grant = models.Grant(
        principal=models.Principal(issuer="i", subject="s", type="person"), kind="k", resource="r", level="read"
    )
    assert grant in {grant}
    with pytest.raises(ValidationError):
        grant.level = "write"  # type: ignore[misc]


def _patterns(schema: dict[str, Any]) -> set[str]:
    found: set[str] = set()
    for node in _walk(schema):
        if "pattern" in node:
            found.add(node["pattern"])
    return found


def _walk(node: Any) -> Iterator[dict[str, Any]]:
    if isinstance(node, dict):
        yield node
        for value in node.values():
            yield from _walk(value)
    elif isinstance(node, list):
        for item in node:
            yield from _walk(item)


def _expanded(name: str) -> dict[str, Any]:
    return {"self": load_schema(name), "common": load_schema("common")}


@pytest.mark.parametrize("name", sorted(MODEL_FOR))
def test_every_model_pattern_is_a_schema_pattern(name: str) -> None:
    assert _patterns(MODEL_FOR[name].model_json_schema()) <= _patterns(_expanded(name))


@pytest.mark.parametrize(
    "subject",
    ["abc\n", "\nabc", "a b", "a@b", "a\uff20b", "a\ufe6bb", "", "tab\t"],
)
def test_schema_and_model_agree_on_bad_subjects(subject: str) -> None:
    document = {"issuer": "i", "subject": subject, "type": "person"}
    assert not validator_for("grants-response").is_valid(
        {"grants": [{"principal": document, "kind": "k", "resource": "r", "level": "l"}], "revision": 0}
    )
    with pytest.raises(ValidationError):
        models.Principal.model_validate(document)


@pytest.mark.parametrize("kind_id", ["doc\n", "Doc", "1doc", "", "a b"])
def test_schema_and_model_agree_on_bad_kind_ids(kind_id: str) -> None:
    kind = {"id": kind_id, "label": "L", "principals": ["person"], "levels": ["read"]}
    manifest = {"contract": "1", "app": "a", "revision": 0, "entry": {"mode": "app"}, "kinds": [kind]}
    assert not validator_for("manifest").is_valid(manifest)
    with pytest.raises(ValidationError):
        models.Manifest.model_validate(manifest)


def test_duplicate_kind_ids_are_rejected_by_both() -> None:
    kind = {"id": "doc", "label": "L", "principals": ["person"], "levels": ["read"]}
    manifest = {
        "contract": "1",
        "app": "a",
        "revision": 0,
        "entry": {"mode": "app"},
        "kinds": [kind, {**kind, "label": "M"}],
    }
    assert not validator_for("manifest").is_valid(manifest)
    with pytest.raises(ValidationError):
        models.Manifest.model_validate(manifest)


def test_schema_patterns_are_exactly_the_model_constants() -> None:
    assert _patterns(load_schema("common")) == {models.SUBJECT_PATTERN}
    assert _patterns(load_schema("manifest")) == {models.KIND_ID_PATTERN}
