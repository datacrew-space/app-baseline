"""The reference fake app passes every conformance check, and the registry is what the issue lists."""

import pytest
from entitlements.conformance import CHECKS, assert_conforms, run_conformance
from entitlements.fake_app import FakeApp


def test_the_registry_covers_the_contract() -> None:
    assert set(CHECKS) == {
        "routes_404_when_off",
        "platform_audience_refused_on_content",
        "put_and_delete_refuse_agents",
        "owner_only_edits_deny_by_default",
        "wrong_issuer_denied",
        "wrong_audience_denied",
        "expired_token_denied",
        "removed_grant_denied_next_request",
        "stale_revision_gets_412",
        "changed_email_changes_nothing",
        "one_event_per_change",
        "four_modes_identical",
        "documents_match_the_schemas",
        "routes_404_by_default",
        "grants_readable_only_by_principal_or_reader",
        "reader_credential_read_only",
        "personal_kind_has_no_implied_grants",
    }


@pytest.mark.parametrize("name", sorted(CHECKS))
def test_the_reference_app_passes(name: str) -> None:
    CHECKS[name](FakeApp)


def test_run_conformance_reports_every_check_as_passed() -> None:
    results = run_conformance(FakeApp)
    assert {r.name for r in results} == set(CHECKS)
    assert [r for r in results if not r.passed] == []
    assert_conforms(FakeApp)
