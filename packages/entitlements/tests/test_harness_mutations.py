"""A fake app missing any one check fails the harness, and fails the check that is meant to catch it."""

from functools import partial

import pytest
from entitlements.conformance import CHECKS, ConformanceFailure, assert_conforms, run_conformance
from entitlements.fake_app import FLAWS, FakeApp

# Each flaw is one missing check; this table names the check that must notice it.
CAUGHT_BY = {
    "routes_always_on": "routes_404_when_off",
    "platform_audience_on_content": "platform_audience_refused_on_content",
    "agents_may_write": "put_and_delete_refuse_agents",
    "anyone_may_write": "owner_only_edits_deny_by_default",
    "default_allow": "owner_only_edits_deny_by_default",
    "ignores_issuer": "wrong_issuer_denied",
    "ignores_audience": "wrong_audience_denied",
    "ignores_expiry": "expired_token_denied",
    "caches_grants": "removed_grant_denied_next_request",
    "ignores_if_match": "stale_revision_gets_412",
    "keys_on_email": "changed_email_changes_nothing",
    "double_event": "one_event_per_change",
    "event_on_failed_write": "one_event_per_change",
    "off_deletes_grants": "four_modes_identical",
    "platform_down_breaks_content": "four_modes_identical",
    "email_in_responses": "documents_match_the_schemas",
    "on_by_default": "routes_404_by_default",
    "anyone_may_read": "grants_readable_only_by_principal_or_reader",
    "reader_may_write": "reader_credential_read_only",
    "personal_owner_bypass": "personal_kind_has_no_implied_grants",
    "personal_implied_grants": "personal_kind_has_no_implied_grants",
}


def test_every_flaw_is_mapped_and_every_check_is_exercised() -> None:
    assert set(CAUGHT_BY) == set(FLAWS)
    assert set(CAUGHT_BY.values()) == set(CHECKS)


@pytest.mark.parametrize("flaw", sorted(CAUGHT_BY))
def test_a_fake_missing_one_check_fails_that_check(flaw: str) -> None:
    factory = partial(FakeApp, flaws=frozenset({flaw}))
    with pytest.raises(ConformanceFailure):
        CHECKS[CAUGHT_BY[flaw]](factory)
    failed = {r.name for r in run_conformance(factory) if not r.passed}
    assert CAUGHT_BY[flaw] in failed
    with pytest.raises(ConformanceFailure):
        assert_conforms(factory)
