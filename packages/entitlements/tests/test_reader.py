"""The reader client: fail closed, cache only definite answers, never send an email, never write."""

import asyncio
import inspect
import json
import logging
from collections.abc import Callable

import httpx
import pytest
from entitlements.reader import (
    MAX_CACHE_SECONDS,
    Decision,
    EntitlementReader,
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


def make_reader(
    server: Server, clock: Clock | None = None, **options: object
) -> EntitlementReader:
    return EntitlementReader(
        BASE,
        credential="read-only-credential",
        transport=httpx.MockTransport(server.handler),
        clock=clock or Clock(),
        **options,
    )


def decide(reader: EntitlementReader, kind: str = "model", resource: str = "sonnet", subject: str = "user-1"):
    return asyncio.run(reader.decide(ISSUER, subject, kind, resource))


def test_an_explicit_matching_grant_allows() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
    decision = decide(make_reader(server))
    assert decision == Decision(allowed=True, reason=Reason.GRANTED, level="use", cached=False, personal=False)
    (request,) = server.requests
    assert request.method == "GET"
    assert request.url.path == "/entitlements/v1/grants"
    assert dict(request.url.params) == {"issuer": ISSUER, "subject": "user-1"}
    assert request.headers["authorization"] == "Bearer read-only-credential"


def test_a_missing_grant_denies() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "haiku", "use"))))
    decision = decide(make_reader(server))
    assert (decision.allowed, decision.reason) == (False, Reason.NO_GRANT)


def test_a_grant_for_another_principal_does_not_allow() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"), subject="user-2")))
    assert decide(make_reader(server)).allowed is False


@pytest.mark.parametrize(
    ("behaviour", "reason"),
    [
        (lambda _: httpx.Response(500, json=grants_body(("model", "sonnet", "use"))), Reason.AUTHORITY_ERROR),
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
        return httpx.Response(200, json=grants_body(("model", "sonnet", "use")))

    reader = EntitlementReader(BASE, credential="c", transport=httpx.MockTransport(slow), deadline=0.05)
    decision = decide(reader)
    assert (decision.allowed, decision.reason) == (False, Reason.TIMEOUT)


def test_the_default_deadline_is_three_seconds() -> None:
    assert make_reader(Server()).deadline == 3.0


def test_a_definite_answer_is_cached_for_the_ttl_only() -> None:
    clock = Clock()
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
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
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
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
        return httpx.Response(200, json=grants_body(("model", "sonnet", "use")))

    server = Server(behaviour)
    reader = make_reader(server)
    assert decide(reader).allowed is False
    state["up"] = True
    assert decide(reader).allowed is True
    assert len(server.requests) == 2


def test_a_cached_allow_never_answers_another_resource() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
    reader = make_reader(server)
    assert decide(reader, resource="sonnet").allowed is True
    other = decide(reader, resource="opus")
    assert (other.allowed, other.cached) == (False, False)
    assert decide(reader, kind="tool", resource="sonnet").allowed is False


def test_the_cache_is_per_principal() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
    reader = make_reader(server)
    decide(reader)
    other = decide(reader, subject="user-2")
    assert other.cached is False
    assert len(server.requests) == 2


def test_an_email_subject_is_rejected_before_any_request(caplog: pytest.LogCaptureFixture) -> None:
    server = Server()
    reader = make_reader(server)
    with caplog.at_level(logging.DEBUG), pytest.raises(InvalidPrincipalError):
        asyncio.run(reader.decide(ISSUER, "someone@example.test", "model", "sonnet"))
    assert server.requests == []
    assert "someone@example.test" not in caplog.text


def test_no_log_line_carries_the_credential_or_a_subject_that_looks_like_an_email(
    caplog: pytest.LogCaptureFixture,
) -> None:
    server = Server(lambda _: httpx.Response(500))
    reader = make_reader(server)
    with caplog.at_level(logging.DEBUG):
        decide(reader)
        with pytest.raises(InvalidPrincipalError):
            decide(reader, subject="someone@example.test")
    assert "someone@example.test" not in caplog.text
    assert "read-only-credential" not in caplog.text
    assert caplog.records, "a denial is logged"
    assert all("@" not in str(request.url) for request in server.requests)


def test_a_personal_resource_has_no_admin_or_owner_bypass() -> None:
    body = grants_body(("model", "opus", "owner"), ("app", "console", "admin"), ("model", "haiku", "admin"))
    server = Server(lambda _: httpx.Response(200, json=body))
    reader = make_reader(server, personal_kinds={"model"})
    denied = decide(reader, "model", "sonnet")
    assert (denied.allowed, denied.reason, denied.personal) == (False, Reason.NO_GRANT, True)
    assert decide(reader, "app", "settings").allowed is False
    assert decide(reader, "model", "opus").allowed is True


def test_a_role_claim_has_no_way_in() -> None:
    parameters = set(inspect.signature(EntitlementReader.decide).parameters)
    assert parameters == {"self", "issuer", "user_id", "kind", "resource"}


def test_a_grant_allows_a_personal_resource() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
    decision = decide(make_reader(server, personal_kinds={"model"}))
    assert (decision.allowed, decision.personal) == (True, True)


def test_the_reader_has_no_write_method() -> None:
    public = {name for name, _ in inspect.getmembers(EntitlementReader, inspect.isfunction) if not name.startswith("_")}
    assert public == {"decide", "aclose", "is_personal"}
    assert not any(word in name.lower() for name in public for word in ("put", "delete", "write", "grant"))


def test_only_get_ever_reaches_the_transport() -> None:
    server = Server(lambda _: httpx.Response(200, json=grants_body(("model", "sonnet", "use"))))
    reader = make_reader(server, cache_seconds=0)
    for resource in ("sonnet", "opus"):
        decide(reader, resource=resource)
    assert {r.method for r in server.requests} == {"GET"}
    assert len(server.requests) == 2
