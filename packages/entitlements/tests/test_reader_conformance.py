"""The reference reader passes every reader check, and a reader missing any one rule fails the check that catches it."""

from functools import partial

import pytest
from entitlements.conformance import ConformanceFailure
from entitlements.fake_reader import FLAWS, ReferenceReaderAdapter
from entitlements.reader_conformance import (
    READER_CHECKS,
    assert_reader_conforms,
    run_reader_conformance,
)

CAUGHT_BY = {
    "caches_errors": "errors_not_cached",
    "fails_open_on_timeout": "authority_unreachable_denies",
    "fails_open_on_server_error": "authority_unreachable_denies",
    "keys_cache_by_email": "changed_email_changes_nothing",
    "serves_one_resource_for_another": "cached_allow_not_served_for_another_resource",
    "sends_put": "reader_only_reads",
    "admin_bypass": "another_admin_denied",
    "caches_too_long": "cache_never_outlives_sixty_seconds",
    "email_on_the_wire": "changed_email_changes_nothing",
    "logs_the_email": "changed_email_changes_nothing",
    "email_in_header": "changed_email_changes_nothing",
    "email_in_body": "changed_email_changes_nothing",
    "ignores_response_principal": "response_for_another_principal_denied",
    "ignores_principal_type": "response_for_another_principal_denied",
    "no_deadline": "slow_authority_denied_at_the_deadline",
    "deadline_too_long": "slow_authority_denied_at_the_deadline",
    "denies_everything": "holder_is_allowed",
    "ignores_resource": "holder_of_a_different_resource_denied",
    "cache_never_expires": "revoked_grant_denied_after_cache_expiry",
}


def test_the_registry_covers_the_rules() -> None:
    assert set(READER_CHECKS) == {
        "holder_is_allowed",
        "another_admin_denied",
        "holder_of_a_different_resource_denied",
        "authority_unreachable_denies",
        "revoked_grant_denied_after_cache_expiry",
        "changed_email_changes_nothing",
        "cached_allow_not_served_for_another_resource",
        "errors_not_cached",
        "cache_never_outlives_sixty_seconds",
        "reader_only_reads",
        "response_for_another_principal_denied",
        "slow_authority_denied_at_the_deadline",
    }


@pytest.mark.parametrize("name", sorted(READER_CHECKS))
def test_the_reference_reader_passes(name: str) -> None:
    READER_CHECKS[name](ReferenceReaderAdapter)


def test_run_reports_every_check_as_passed() -> None:
    assert [r for r in run_reader_conformance(ReferenceReaderAdapter) if not r[1]] == []
    assert_reader_conforms(ReferenceReaderAdapter)


def test_every_flaw_is_mapped() -> None:
    assert set(CAUGHT_BY) == set(FLAWS)
    assert set(CAUGHT_BY.values()) == set(READER_CHECKS)


@pytest.mark.parametrize("flaw", sorted(CAUGHT_BY))
def test_a_reader_with_one_flaw_fails_that_check(flaw: str) -> None:
    factory = partial(ReferenceReaderAdapter, flaw=flaw)
    with pytest.raises(ConformanceFailure):
        READER_CHECKS[CAUGHT_BY[flaw]](factory)
    failed = {name for name, passed, _ in run_reader_conformance(factory) if not passed}
    assert CAUGHT_BY[flaw] in failed
    with pytest.raises(ConformanceFailure):
        assert_reader_conforms(factory)
