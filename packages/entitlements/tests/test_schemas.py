"""Every good example validates against its schema, every bad one fails, and no email is accepted anywhere."""

import pytest
from entitlements.schemas import SCHEMA_NAMES, Example, bad_examples, good_examples, load_schema, validator_for

GOOD = good_examples()
BAD = bad_examples()


def test_each_schema_has_good_and_bad_examples() -> None:
    assert {e.schema for e in GOOD} == set(SCHEMA_NAMES)
    assert {e.schema for e in BAD} == set(SCHEMA_NAMES)


@pytest.mark.parametrize("example", GOOD, ids=lambda e: e.id)
def test_good_example_validates(example: Example) -> None:
    errors = [error.message for error in validator_for(example.schema).iter_errors(example.document)]
    assert errors == []


@pytest.mark.parametrize("example", BAD, ids=lambda e: e.id)
def test_bad_example_fails(example: Example) -> None:
    assert not validator_for(example.schema).is_valid(example.document)


def test_the_listed_bad_cases_exist() -> None:
    names = {e.id for e in BAD}
    for wanted in (
        "grant/email-as-subject",
        "grant/missing-issuer",
        "grant/agent-with-write",
        "grant/email-field-in-principal",
        "manifest/unknown-mode",
        "manifest/unknown-contract-version",
    ):
        assert wanted in names


def test_a_schema_names_no_email_property() -> None:
    for name in SCHEMA_NAMES:
        assert "email" not in str(load_schema(name).get("properties", {}))
