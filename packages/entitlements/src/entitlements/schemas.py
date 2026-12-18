"""Load the contract's JSON Schemas and example documents, and build validators for them."""

import json
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache
from importlib.resources import files
from importlib.resources.abc import Traversable
from typing import Any

from jsonschema import Draft202012Validator, ValidationError, validators
from referencing import Registry, Resource
from referencing.jsonschema import DRAFT202012

SCHEMA_NAMES = ("manifest", "grant", "grants-response", "principals-response")
_PACKAGE = files("entitlements")


@dataclass(frozen=True)
class Example:
    """One example document and the schema it is meant to satisfy (good) or break (bad)."""

    schema: str
    name: str
    document: Any

    @property
    def id(self) -> str:
        return f"{self.schema}/{self.name}"


def load_schema(name: str) -> dict[str, Any]:
    """Read one schema, or `common`, the shared definitions. An unknown name raises FileNotFoundError."""
    return json.loads(_PACKAGE.joinpath("schemas", f"{name}.json").read_text(encoding="utf-8"))


@cache
def _registry() -> Registry:
    registry: Registry = Registry()
    for name in (*SCHEMA_NAMES, "common"):
        schema = load_schema(name)
        registry = registry.with_resource(schema["$id"], Resource.from_contents(schema, DRAFT202012))
    return registry


def _unique_by(validator: Any, field_name: str, instance: Any, schema: Any) -> Iterator[ValidationError]:
    """`x-uniqueBy`: the items of an array of objects must not repeat the named property.

    Draft 2020-12 has no keyword for this. Other validators ignore an unknown keyword, so the Pydantic model
    (and each app's own manifest check) is what enforces it there.
    """
    if not validator.is_type(instance, "array"):
        return
    seen = [item[field_name] for item in instance if isinstance(item, dict) and field_name in item]
    if len(set(seen)) != len(seen):
        yield ValidationError(f"items must have a unique {field_name!r}")


ContractValidator = validators.extend(Draft202012Validator, {"x-uniqueBy": _unique_by})


def validator_for(name: str) -> Draft202012Validator:
    """A draft 2020-12 validator for the named schema, with the other contract schemas resolvable."""
    return ContractValidator(load_schema(name), registry=_registry())


def _examples(verdict: str) -> list[Example]:
    root: Traversable = _PACKAGE.joinpath("examples", verdict)
    found: list[Example] = []
    for schema_dir in sorted(root.iterdir(), key=lambda item: item.name):
        for item in sorted(schema_dir.iterdir(), key=lambda entry: entry.name):
            found.append(Example(schema_dir.name, item.name.removesuffix(".json"), json.loads(item.read_text("utf-8"))))
    return found


def good_examples() -> list[Example]:
    return _examples("good")


def bad_examples() -> list[Example]:
    return _examples("bad")


def iter_documents(example_list: list[Example]) -> Iterator[Any]:
    for example in example_list:
        yield example.document
