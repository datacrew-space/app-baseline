"""The real reader against the reference authority: the two halves of the contract agree."""

import asyncio

import httpx
from entitlements.fake_app import FakeApp
from entitlements.models import Grant, Principal
from entitlements.reader import EntitlementReader, Reason


def _reader_for(app: FakeApp) -> EntitlementReader:
    token = app.mint_reader_token()

    async def authority(request: httpx.Request) -> httpx.Response:
        bearer = request.headers["authorization"].removeprefix("Bearer ")
        path = request.url.raw_path.decode()
        answer = app.request(request.method, path, token=bearer)
        return httpx.Response(answer.status, json=answer.body)

    return EntitlementReader(
        "https://authority.example.test",
        credential=token,
        transport=httpx.MockTransport(authority),
        personal_kinds={app.personal_kind},
    )


def _person(app: FakeApp, subject: str) -> Principal:
    return Principal(issuer=app.issuer, subject=subject, type="person")


def test_the_reader_allows_only_an_explicit_grant_on_a_personal_kind() -> None:
    app = FakeApp()
    app.set_mode("on")
    owner, holder = _person(app, "owner-1"), _person(app, "holder-1")
    app.seed_owner(owner)
    app.seed_grant(Grant(principal=holder, kind=app.personal_kind, resource=app.personal_resource, level="use"))

    async def ask(subject: str) -> bool:
        reader = _reader_for(app)
        decision = await reader.decide(app.issuer, subject, app.personal_kind, app.personal_resource)
        await reader.aclose()
        return decision.allowed

    assert asyncio.run(ask("holder-1")) is True
    assert asyncio.run(ask("owner-1")) is False  # an owner with no grant gets nothing
    assert asyncio.run(ask("stranger-1")) is False


def test_the_reader_denies_when_advertising_is_off() -> None:
    app = FakeApp()  # off by default: every route is a 404
    holder = _person(app, "holder-1")
    app.seed_grant(Grant(principal=holder, kind=app.personal_kind, resource=app.personal_resource, level="use"))

    async def ask() -> Reason:
        reader = _reader_for(app)
        decision = await reader.decide(app.issuer, "holder-1", app.personal_kind, app.personal_resource)
        await reader.aclose()
        return decision.reason

    assert asyncio.run(ask()) is Reason.AUTHORITY_ERROR
