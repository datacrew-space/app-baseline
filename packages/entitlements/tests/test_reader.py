"""The reader client: fail closed, cache only definite answers, never send an email, never write."""

import asyncio
import inspect
from collections.abc import Callable

import httpx
import pytest
from entitlements.reader import (
    MAX_CACHE_SECONDS,
    MAX_DEADLINE_SECONDS,
    Decision,
    EntitlementReader,
    InsecureAuthorityError,
    InvalidPrincipalError,
    Reason,
)

ISSUER = "https://issuer.example.test"
BASE = "https://authority.example.test"


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def grants_body(*grants: tuple[str, str, str], subject: str = "user-1", kind_type: str = "person") -> dict:
    return {
        "grants": [
            {
                "principal": {"issuer": ISSUER, "subject": subject, "type": kind_type},
                "kind": kind,
                "resource": resource,
                "level": level,
            }
            for kind, resource, level in grants
        ],
        "revision": 1,
    }


class Server:
    """A scripted authority behind an httpx mock transport that records every request."""

    def __init__(self, behaviour: Callable[[httpx.Request], httpx.Response] | None = None) -> None:
        self.requests: list[httpx.Request] = []
        self.behaviour = behaviour or (lambda request: httpx.Response(200, json=grants_body()))

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.behaviour(request)


def make_reader(server: Server, clock: Clock | None = None, **options: object) -> EntitlementReader:
    return EntitlementReader(
        BASE,
        credential="read-only-credential",
        transport=httpx.MockTransport(server.handler),
        clock=clock or Clock(),
        **options,
    )


def decide(reader: EntitlementReader, kind: str = "model", resource: str = "alpha", subject: str = "user-1"):
    return asyncio.run(reader.decide(ISSUER, subject, kind, resource))


def test_an_explicit_matching_grant_allows() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    decision = decide(make_reader(server))
    assert decision == Decision(allowed=True, reason=Reason.GRANTED, level="use", cached=False, personal=False)
    (request,) = server.requests
    assert request.method == "GET"
    assert request.url.path == "/entitlements/v1/grants"
    assert dict(request.url.params) == {"issuer": ISSUER, "subject": "user-1"}
    assert request.headers["authorization"] == "Bearer read-only-credential"


def test_a_missing_grant_denies() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "gamma", "use"))))
    decision = decide(make_reader(server))
    assert (decision.allowed, decision.reason) == (False, Reason.NO_GRANT)


def test_a_grant_for_another_principal_does_not_allow() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"), subject="user-2")))
    assert decide(make_reader(server)).allowed is False


@pytest.mark.parametrize(
    ("behaviour", "reason"),
    [
        (lambda _: httpx.Response(500, json=grants_body(("model", "alpha", "use"))), Reason.AUTHORITY_ERROR),
        (lambda _: httpx.Response(404), Reason.AUTHORITY_ERROR),
        (lambda _: httpx.Response(204), Reason.AUTHORITY_ERROR),
        (lambda _: (_ for _ in ()).throw(httpx.ConnectError("down")), Reason.AUTHORITY_ERROR),
        (lambda _: (_ for _ in ()).throw(httpx.ReadTimeout("slow")), Reason.TIMEOUT),
        (lambda _: httpx.Response(200, content=b"not json"), Reason.BAD_RESPONSE),
        (lambda _: httpx.Response(200, json={"grants": "nope", "revision": 1}), Reason.BAD_RESPONSE),
        (lambda _: httpx.Response(200, json={"grants": [], "revision": 1, "email": "a@b.c"}), Reason.BAD_RESPONSE),
        (lambda _: httpx.Response(200, json=[]), Reason.BAD_RESPONSE),
    ],
)
def test_every_failure_denies_without_raising(behaviour, reason: Reason) -> None:
    decision = decide(make_reader(Server(behaviour)))
    assert (decision.allowed, decision.reason) == (False, reason)


def test_a_slow_authority_times_out_at_the_deadline() -> None:
    async def slow(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5)
        return httpx.Response(200, json=grants_body(("model", "alpha", "use")))

    reader = EntitlementReader(BASE, credential="c", transport=httpx.MockTransport(slow), deadline=0.05)
    decision = decide(reader)
    assert (decision.allowed, decision.reason) == (False, Reason.TIMEOUT)


def test_the_default_deadline_is_three_seconds() -> None:
    assert make_reader(Server()).deadline == 3.0


def test_a_definite_answer_is_cached_for_the_ttl_only() -> None:
    clock = Clock()
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    reader = make_reader(server, clock, cache_seconds=30)

    first = decide(reader)
    clock.now += 29
    second = decide(reader)
    assert (first.cached, second.cached, second.allowed) == (False, True, True)
    assert len(server.requests) == 1

    clock.now += 2
    third = decide(reader)
    assert third.cached is False
    assert len(server.requests) == 2


def test_no_grant_is_cached_too() -> None:
    server = Server()
    reader = make_reader(server)
    decide(reader)
    assert decide(reader).cached is True
    assert len(server.requests) == 1


def test_the_cache_is_capped_at_sixty_seconds() -> None:
    clock = Clock()
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    reader = make_reader(server, clock, cache_seconds=3600)
    assert reader.cache_seconds == MAX_CACHE_SECONDS == 60
    decide(reader)
    clock.now += 61
    decide(reader)
    assert len(server.requests) == 2


def test_errors_are_never_cached() -> None:
    state = {"up": False}

    def behaviour(request: httpx.Request) -> httpx.Response:
        if not state["up"]:
            raise httpx.ConnectError("down")
        return httpx.Response(200, json=grants_body(("model", "alpha", "use")))

    server = Server(behaviour)
    reader = make_reader(server)
    assert decide(reader).allowed is False
    state["up"] = True
    assert decide(reader).allowed is True
    assert len(server.requests) == 2


def test_a_cached_allow_never_answers_another_resource() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    reader = make_reader(server)
    assert decide(reader, resource="alpha").allowed is True
    other = decide(reader, resource="beta")
    assert (other.allowed, other.cached) == (False, False)
    assert decide(reader, kind="tool", resource="alpha").allowed is False


def test_the_cache_is_per_principal() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    reader = make_reader(server)
    decide(reader)
    other = decide(reader, subject="user-2")
    assert other.cached is False
    assert len(server.requests) == 2


class ListLog:
    def __init__(self) -> None:
        self.lines: list[str] = []

    async def warning(self, message: str, **fields: object) -> None:
        self.lines.append(f"{message} {fields}")


@pytest.mark.parametrize("subject", ["someone@example.test", "someone\uff20example.test", "a\ufe6bb", "abc\n", ""])
def test_an_email_like_subject_is_rejected_before_any_request(subject: str) -> None:
    server, log = Server(), ListLog()
    reader = make_reader(server, log=log)
    with pytest.raises(InvalidPrincipalError):
        asyncio.run(reader.decide(ISSUER, subject, "model", "alpha"))
    assert server.requests == []
    assert log.lines == []


def test_no_log_line_carries_the_credential_or_an_email_shaped_subject() -> None:
    server, log = Server(lambda _: httpx.Response(500)), ListLog()
    reader = make_reader(server, log=log)
    decide(reader)
    with pytest.raises(InvalidPrincipalError):
        decide(reader, subject="someone@example.test")
    text = " ".join(log.lines)
    assert log.lines, "a denial is logged"
    assert "someone@example.test" not in text
    assert "read-only-credential" not in text
    assert all("@" not in str(request.url) for request in server.requests)


def test_a_personal_resource_has_no_admin_or_owner_bypass() -> None:
    body = grants_body(("model", "beta", "owner"), ("app", "console", "admin"), ("model", "gamma", "admin"))
    server = Server(lambda _: httpx.Response(200, json=body))
    reader = make_reader(server, personal_kinds={"model"})
    denied = decide(reader, "model", "alpha")
    assert (denied.allowed, denied.reason, denied.personal) == (False, Reason.NO_GRANT, True)
    assert decide(reader, "app", "settings").allowed is False
    assert decide(reader, "model", "beta").allowed is True


def test_a_role_claim_has_no_way_in() -> None:
    parameters = set(inspect.signature(EntitlementReader.decide).parameters)
    assert parameters == {"self", "issuer", "user_id", "kind", "resource"}


def test_a_grant_allows_a_personal_resource() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    decision = decide(make_reader(server, personal_kinds={"model"}))
    assert (decision.allowed, decision.personal) == (True, True)


def test_the_reader_has_no_write_method() -> None:
    public = {name for name, _ in inspect.getmembers(EntitlementReader, inspect.isfunction) if not name.startswith("_")}
    assert public == {"decide", "aclose", "is_personal"}
    assert not any(word in name.lower() for name in public for word in ("put", "delete", "write", "grant"))


def test_only_get_ever_reaches_the_transport() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"))))
    reader = make_reader(server, cache_seconds=0)
    for resource in ("alpha", "beta"):
        decide(reader, resource=resource)
    assert {r.method for r in server.requests} == {"GET"}
    assert len(server.requests) == 2


def test_a_grant_to_an_agent_does_not_let_a_person_in() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "alpha", "use"), kind_type="agent")))
    decision = decide(make_reader(server))
    assert (decision.allowed, decision.reason) == (False, Reason.NO_GRANT)


@pytest.mark.parametrize("error", [OSError("reset"), RuntimeError("boom"), httpx.InvalidURL("bad")])
def test_any_transport_exception_denies(error: Exception) -> None:
    def raises(_: httpx.Request) -> httpx.Response:
        raise error

    decision = decide(make_reader(Server(raises)))
    assert (decision.allowed, decision.reason) == (False, Reason.AUTHORITY_ERROR)


@pytest.mark.parametrize(
    "url", ["http://authority.example.test", "ftp://authority.example.test", "authority.example.test"]
)
def test_a_url_that_is_not_https_is_refused(url: str) -> None:
    with pytest.raises(InsecureAuthorityError):
        EntitlementReader(url, credential="c")


@pytest.mark.parametrize(
    "url", ["http://localhost:8000", "http://127.0.0.1:8000", "http://[::1]:8000", "https://a.example.test"]
)
def test_https_and_loopback_urls_are_accepted(url: str) -> None:
    EntitlementReader(url, credential="c")


def test_the_deadline_is_capped_and_must_be_positive() -> None:
    assert EntitlementReader(BASE, credential="c", deadline=300).deadline == MAX_DEADLINE_SECONDS
    with pytest.raises(ValueError, match="positive"):
        EntitlementReader(BASE, credential="c", deadline=0)


def test_the_cache_is_bounded_and_drops_expired_entries_first() -> None:
    clock = Clock()
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "r0", "use"))))
    reader = make_reader(server, clock, max_entries=3, cache_seconds=30)
    decide(reader, resource="r0")
    clock.now += 31
    for name in ("r1", "r2", "r3"):
        decide(reader, resource=name)
    assert len(reader._cache) == 3
    assert ("https://issuer.example.test", "user-1", "model", "r0") not in reader._cache
    decide(reader, resource="r4")
    assert len(reader._cache) == 3


class Gate:
    """An authority whose answers a test releases one at a time, so slow and fast answers can cross."""

    def __init__(self) -> None:
        self.pending: list[tuple[asyncio.Event, list[httpx.Response]]] = []
        self.calls = 0

    async def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls += 1
        released = asyncio.Event()
        slot: list[httpx.Response] = []
        self.pending.append((released, slot))
        await released.wait()
        return slot[0]

    def answer(self, index: int, response: httpx.Response) -> None:
        released, slot = self.pending[index]
        slot.append(response)
        released.set()


async def _settle() -> None:
    for _ in range(5):
        await asyncio.sleep(0)


def test_an_older_request_never_replaces_a_newer_answer() -> None:
    clock = Clock()
    reader = make_reader(Server(), clock)
    key = (ISSUER, "user-1", "model", "alpha")
    deny, allow = Decision(False, Reason.NO_GRANT), Decision(True, Reason.GRANTED, level="use")
    reader._remember(key, deny, clock.now - 1)  # started later
    reader._remember(key, allow, clock.now - 5)  # started earlier, answered later
    assert reader._cache[key].decision == deny
    reader._remember(key, allow, clock.now)
    assert reader._cache[key].decision == allow


def test_an_answer_that_arrives_after_its_window_is_not_cached() -> None:
    allow = httpx.Response(200, json=grants_body(("model", "alpha", "use")))

    async def scenario() -> None:
        clock, gate = Clock(), Gate()
        reader = EntitlementReader(BASE, credential="c", transport=httpx.MockTransport(gate.handler), clock=clock)
        task = asyncio.create_task(reader.decide(ISSUER, "user-1", "model", "alpha"))
        await _settle()
        clock.now += 61
        gate.answer(0, allow)
        assert (await task).allowed is True
        assert reader._cache == {}
        await reader.aclose()

    asyncio.run(scenario())


def test_concurrent_calls_for_one_key_share_one_request() -> None:
    allow = httpx.Response(200, json=grants_body(("model", "alpha", "use")))

    async def scenario() -> int:
        gate = Gate()
        reader = EntitlementReader(BASE, credential="c", transport=httpx.MockTransport(gate.handler), clock=Clock())
        calls = [asyncio.create_task(reader.decide(ISSUER, "user-1", "model", "alpha")) for _ in range(5)]
        await _settle()
        gate.answer(0, allow)
        results = [await call for call in calls]
        assert all(result.allowed for result in results)
        await reader.aclose()
        return gate.calls

    assert asyncio.run(scenario()) == 1
