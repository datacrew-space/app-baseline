"""Pydantic models for the contract's documents.

`tests/test_models.py` proves they accept and reject exactly what the JSON Schemas do, so the two cannot drift.
Every model forbids extra fields, which is what keeps an email out of every document.
"""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

WRITE_LEVELS = frozenset({"write", "admin", "owner"})

# `(?![\s\S])` is end of text. Python's `$` also matches before a trailing newline, so it is not used.
# The excluded characters are `@`, fullwidth `\uff20` and small `\ufe6b`, and whitespace: an email never fits.
SUBJECT_PATTERN = "^[^@\uff20\ufe6b\\s]+(?![\\s\\S])"
KIND_ID_PATTERN = "^[a-z][a-z0-9_-]*(?![\\s\\S])"

PrincipalType = Literal["person", "agent"]
EntryMode = Literal["app", "signin", "public"]
Text = Annotated[str, StringConstraints(min_length=1)]


class _Document(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, frozen=True, regex_engine="python-re")


class Principal(_Document):
    """Who holds a grant: the sign-in issuer and the stable subject there. Never an email."""

    issuer: Text
    subject: Annotated[str, StringConstraints(pattern=SUBJECT_PATTERN)]
    type: PrincipalType


class Grant(_Document):
    principal: Principal
    kind: Text
    resource: Text
    level: Text

    @model_validator(mode="after")
    def _agents_never_hold_a_write_level(self) -> "Grant":
        if self.principal.type == "agent" and self.level in WRITE_LEVELS:
            raise ValueError(f"an agent cannot hold the {self.level!r} level")
        return self


class GrantsResponse(_Document):
    grants: list[Grant]
    revision: Annotated[int, Field(ge=0)]


class PrincipalsResponse(_Document):
    principals: list[Principal]


class Entry(_Document):
    mode: EntryMode


class Kind(_Document):
    id: Annotated[str, StringConstraints(pattern=KIND_ID_PATTERN)]
    label: Text
    principals: Annotated[list[PrincipalType], Field(min_length=1)]
    levels: Annotated[list[Text], Field(min_length=1)]
    personal: bool = False

    @model_validator(mode="after")
    def _kinds_open_to_agents_have_no_write_level(self) -> "Kind":
        if len(set(self.principals)) != len(self.principals) or len(set(self.levels)) != len(self.levels):
            raise ValueError("principals and levels must not repeat")
        if "agent" in self.principals and WRITE_LEVELS & set(self.levels):
            raise ValueError("a kind open to agents cannot list a write level")
        return self


class Manifest(_Document):
    contract: Literal["1"]
    app: Text
    revision: Annotated[int, Field(ge=0)]
    entry: Entry
    kinds: Annotated[list[Kind], Field(min_length=1)]

    @model_validator(mode="after")
    def _kind_ids_are_unique(self) -> "Manifest":
        ids = [kind.id for kind in self.kinds]
        if len(set(ids)) != len(ids):
            raise ValueError("kind ids must be unique")
        return self
