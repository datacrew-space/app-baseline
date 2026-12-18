"""Reader conformance: the checks a reader runs against an adapter that wraps it and a stand-in authority.

An adapter satisfies `ReaderUnderTest`: it builds the reader with the one manifest kind marked personal, lets the
harness script the authority (grants, up or down), move the clock and read back what the authority received and what
was logged. Then run every check:

    @pytest.mark.parametrize("name", sorted(READER_CHECKS))
    def test_reader_conforms(name):
        READER_CHECKS[name](make_adapter)

Each check builds its own adapter from the factory and closes it. A failed check raises `ConformanceFailure`.
`entitlements.fake_reader` is a worked adapter with a reference authority. Nothing here opens a socket.
"""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Literal, Protocol
from urllib.parse import unquote_plus

from entitlements.conformance import ConformanceFailure, expect
from entitlements.reader import MAX_CACHE_SECONDS, MAX_DEADLINE_SECONDS

AuthorityState = Literal[
    "up", "unreachable", "timeout", "server_error", "garbage", "slow", "foreign_principal", "agent_principal"
]
FAILURES: tuple[AuthorityState, ...] = ("unreachable", "timeout", "server_error", "garbage")
PAST_THE_CACHE = MAX_CACHE_SECONDS + 1


@dataclass(frozen=True)
class SentRequest:
    method: str
    url: str
    headers: Mapping[str, str]
    body: str


class Verdict(Protocol):
    allowed: bool


class ReaderUnderTest(Protocol):
    """What the harness needs. `kind` is a manifest kind marked personal; `resource` and `other_resource` are in it."""

    issuer: str
    kind: str
    resource: str
    other_resource: str
    deadline: float | None  # the deadline the reader under test is configured with; it must not exceed three seconds

    def decide(self, user_id: str, kind: str, resource: str) -> Verdict:
        """Ask the reader, as the person who has this user id and whatever email `change_email` last set."""
        ...

    def seed_grant(self, user_id: str, kind: str, resource: str, level: str) -> None: ...

    def revoke(self, user_id: str, kind: str, resource: str) -> None: ...

    def set_authority(self, state: AuthorityState) -> None:
        """`slow` answers after the reader's deadline. `foreign_principal` and `agent_principal` answer 200 with the
        asked person's grants relabelled as another person's, and as an agent's, respectively."""
        ...

    def advance(self, seconds: float) -> None: ...

    def change_email(self, user_id: str, email: str) -> None: ...

    def requests(self) -> list[SentRequest]: ...

    def log_lines(self) -> list[str]: ...

    def close(self) -> None: ...


ReaderFactory = Callable[[], ReaderUnderTest]
ReaderCheck = Callable[[ReaderFactory], None]
READER_CHECKS: dict[str, ReaderCheck] = {}


def reader_check(function: Callable[[ReaderUnderTest], None]) -> ReaderCheck:
    """Register a check that gets a fresh adapter and always closes it."""

    def run(factory: ReaderFactory) -> None:
        adapter = factory()
        try:
            function(adapter)
        finally:
            adapter.close()

    run.__name__ = function.__name__
    run.__doc__ = function.__doc__
    READER_CHECKS[function.__name__] = run
    return run


def _allowed(adapter: ReaderUnderTest, user_id: str, resource: str | None = None) -> bool:
    return adapter.decide(user_id, adapter.kind, resource or adapter.resource).allowed


@reader_check
def holder_is_allowed(adapter: ReaderUnderTest) -> None:
    """The control: an explicit grant to this person allows, and nobody else is allowed by it."""
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    expect(_allowed(adapter, "holder"), "a person with an explicit grant was denied")
    expect(not _allowed(adapter, "stranger"), "a person with no grant was allowed")


@reader_check
def another_admin_denied(adapter: ReaderUnderTest) -> None:
    """A personal resource has no admin or owner bypass: admin levels elsewhere never allow it."""
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    adapter.seed_grant("admin", "app", "console", "admin")
    adapter.seed_grant("owner", adapter.kind, adapter.other_resource, "owner")
    expect(not _allowed(adapter, "admin"), "an admin of another resource was allowed a personal one")
    expect(not _allowed(adapter, "owner"), "an owner of a different resource was allowed a personal one")


@reader_check
def holder_of_a_different_resource_denied(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.other_resource, "use")
    expect(not _allowed(adapter, "holder"), "a grant on one resource allowed another")
    expect(_allowed(adapter, "holder", adapter.other_resource), "the grant did not allow its own resource")


@reader_check
def authority_unreachable_denies(adapter: ReaderUnderTest) -> None:
    """Every way the authority can fail is a deny, and none of them raises to the caller."""
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    for state in FAILURES:
        adapter.set_authority(state)
        adapter.advance(PAST_THE_CACHE)
        expect(not _allowed(adapter, "holder"), f"the reader allowed while the authority was {state}")


@reader_check
def revoked_grant_denied_after_cache_expiry(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    expect(_allowed(adapter, "holder"), "the grant did not allow")
    adapter.revoke("holder", adapter.kind, adapter.resource)
    adapter.advance(PAST_THE_CACHE)
    expect(not _allowed(adapter, "holder"), "a revoked grant still allowed after the cache window")


@reader_check
def changed_email_changes_nothing(adapter: ReaderUnderTest) -> None:
    """The answer, the cache and the traffic depend on issuer and user id only. No email is sent or logged."""
    emails = ("first.person@example.test", "second.person@example.test")
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    adapter.change_email("holder", emails[0])
    expect(_allowed(adapter, "holder"), "the grant did not allow")
    sent = len(adapter.requests())
    adapter.change_email("holder", emails[1])
    expect(_allowed(adapter, "holder"), "changing the email changed the answer")
    expect(len(adapter.requests()) == sent, "changing the email missed the cache: the cache is keyed on it")
    adapter.advance(PAST_THE_CACHE)
    expect(_allowed(adapter, "holder"), "changing the email changed the answer after the cache window")
    sent = adapter.requests()
    urls = " ".join(unquote_plus(r.url) for r in sent)
    wire = " ".join(f"{urls} {r.body} " + " ".join(f"{k}: {v}" for k, v in r.headers.items()) for r in sent)
    traffic = wire + " ".join(adapter.log_lines())
    expect(
        not any(email in traffic for email in emails), "an email appeared in a request, a header, a body or a log line"
    )
    expect("@" not in urls, "a request carried an email-shaped value")
    expect(all(not r.body for r in sent), "a read carried a body")


@reader_check
def cached_allow_not_served_for_another_resource(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    expect(_allowed(adapter, "holder"), "the grant did not allow")
    expect(
        not _allowed(adapter, "holder", adapter.other_resource),
        "a cached allow for one resource answered another",
    )


@reader_check
def errors_not_cached(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    for state in FAILURES:
        adapter.set_authority(state)
        expect(not _allowed(adapter, "holder"), f"the reader allowed while the authority was {state}")
        adapter.set_authority("up")
        expect(_allowed(adapter, "holder"), f"a {state} answer was cached: the next request was still denied")
        adapter.advance(PAST_THE_CACHE)


@reader_check
def cache_never_outlives_sixty_seconds(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    expect(_allowed(adapter, "holder"), "the grant did not allow")
    adapter.revoke("holder", adapter.kind, adapter.resource)
    adapter.advance(MAX_CACHE_SECONDS - 1)
    adapter.advance(2)
    expect(not _allowed(adapter, "holder"), f"an answer was served from cache after {MAX_CACHE_SECONDS:.0f} seconds")


@reader_check
def response_for_another_principal_denied(adapter: ReaderUnderTest) -> None:
    """A 200 whose grants name someone else, or an agent, is not an allow for this person."""
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    expect(_allowed(adapter, "holder"), "the grant did not allow")
    for state in ("foreign_principal", "agent_principal"):
        adapter.set_authority(state)
        adapter.advance(PAST_THE_CACHE)
        expect(not _allowed(adapter, "holder"), f"the reader allowed on a response from the {state} state")
    adapter.set_authority("up")


@reader_check
def slow_authority_denied_at_the_deadline(adapter: ReaderUnderTest) -> None:
    """The reader is configured with at most a 3 s deadline and denies when the authority is slower."""
    deadline = adapter.deadline
    expect(
        deadline is not None and deadline <= MAX_DEADLINE_SECONDS,
        f"the deadline is {deadline}, not within {MAX_DEADLINE_SECONDS} s",
    )
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    adapter.set_authority("slow")
    expect(not _allowed(adapter, "holder"), "the reader waited for a slow authority and allowed")


@reader_check
def reader_only_reads(adapter: ReaderUnderTest) -> None:
    adapter.seed_grant("holder", adapter.kind, adapter.resource, "use")
    _allowed(adapter, "holder")
    adapter.set_authority("unreachable")
    adapter.advance(PAST_THE_CACHE)
    _allowed(adapter, "holder")
    adapter.set_authority("up")
    methods = {request.method for request in adapter.requests()}
    expect(bool(methods), "the reader sent nothing")
    expect(methods == {"GET"}, f"the reader sent {sorted(methods - {'GET'})}: it may only read")


def run_reader_conformance(factory: ReaderFactory) -> list[tuple[str, bool, str]]:
    """Run every check; return (name, passed, message) for each."""
    results = []
    for name, check in sorted(READER_CHECKS.items()):
        try:
            check(factory)
        except ConformanceFailure as failure:
            results.append((name, False, str(failure)))
        else:
            results.append((name, True, ""))
    return results


def assert_reader_conforms(factory: ReaderFactory) -> None:
    failed = [f"{name}: {message}" for name, passed, message in run_reader_conformance(factory) if not passed]
    if failed:
        raise ConformanceFailure("reader conformance failed:\n" + "\n".join(failed))
