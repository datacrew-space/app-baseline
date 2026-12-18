"""The Pydantic models and the JSON Schemas describe the same documents and cannot drift apart."""

from typing import Any

import pytest
from entitlements import models
from entitlements.schemas import SCHEMA_NAMES, Example, bad_examples, good_examples, load_schema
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
