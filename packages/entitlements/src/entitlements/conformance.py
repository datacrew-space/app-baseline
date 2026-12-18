"""Authority conformance: the checks an app runs on itself against its own HTTP routes.

An app writes a small adapter that satisfies `AuthorityUnderTest` (how to send a request, mint a test token,
seed state and read it back), then runs every check on it:

    @pytest.mark.parametrize("name", sorted(CHECKS))
    def test_conforms(name):
        CHECKS[name](make_adapter)

Each check takes the adapter *factory* and builds its own fresh app, so no check depends on another.
A failed check raises `ConformanceFailure`, an `AssertionError`, so pytest reports it as an ordinary failure.
Nothing here starts a server or imports an HTTP client: the adapter owns the transport.
"""

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol
from urllib.parse import quote

from pydantic import BaseModel, ValidationError

from entitlements.models import Grant, GrantsResponse, Manifest, Principal, PrincipalsResponse
from entitlements.schemas import validator_for

Mode = Literal["off", "on", "on_platform_unreachable"]

MANIFEST_PATH = "/entitlements/v1/manifest"
GRANTS_PATH = "/entitlements/v1/grants"
PRINCIPALS_PATH = "/entitlements/v1/principals"
DENIED = frozenset({401, 403})


class ConformanceFailure(AssertionError):
    """An app broke a rule of the entitlement contract."""


@dataclass(frozen=True)
class Response:
    status: int
    body: Any = None
    headers: Mapping[str, str] = field(default_factory=dict)


class AuthorityUnderTest(Protocol):
    """What the harness needs from an app. Seeding and reading state are out of band: they emit no Event."""

    issuer: str  # the one issuer the app trusts
    audience: str  # the audience the app accepts
    platform_audience: str  # the platform's audience: trusted only on entitlement routes, only when on
    content_path: str  # a GET route guarded by a grant of `content_kind`/`content_resource` at `content_level`
    content_kind: str
    content_resource: str
    content_level: str
    personal_path: str  # a GET route guarded by a `personal` kind: no owner or admin bypass
    personal_kind: str
    personal_resource: str
    personal_level: str

    def set_mode(self, mode: Mode) -> None: ...

    def request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        headers: Mapping[str, str] | None = None,
        json: Any = None,
    ) -> Response: ...

    def mint_token(self, principal: Principal, *, audience: str | None = None, expires_in: int = 3600) -> str:
        """A signed-in token for `principal`; its issuer is `principal.issuer`. Negative `expires_in` is expired."""
        ...

    def mint_reader_token(self) -> str:
        """A service credential that may read grants and do nothing else (no PUT, no DELETE, no content)."""
        ...

    def seed_owner(self, principal: Principal) -> None: ...

    def seed_grant(self, grant: Grant) -> None: ...

    def stored_grants(self) -> frozenset[Grant]: ...

    def events(self) -> list[Mapping[str, Any]]: ...

    def change_email(self, principal: Principal, email: str) -> None:
        """Change the person's email wherever the app keeps one. Grants must not move."""
        ...


AppFactory = Callable[[], AuthorityUnderTest]
Check = Callable[[AppFactory], None]
CHECKS: dict[str, Check] = {}


@dataclass(frozen=True)
class CheckResult:
    name: str
    passed: bool
    message: str = ""


def check(function: Check) -> Check:
    CHECKS[function.__name__] = function
    return function


def expect(condition: bool, message: str) -> None:
    if not condition:
        raise ConformanceFailure(message)


def _status(response: Response, allowed: set[int] | frozenset[int] | int, what: str) -> None:
    wanted = {allowed} if isinstance(allowed, int) else set(allowed)
    expect(response.status in wanted, f"{what}: expected status {sorted(wanted)}, got {response.status}")


def _person(app: AuthorityUnderTest, subject: str, *, issuer: str | None = None) -> Principal:
    return Principal(issuer=issuer or app.issuer, subject=subject, type="person")


def _agent(app: AuthorityUnderTest, subject: str) -> Principal:
    return Principal(issuer=app.issuer, subject=subject, type="agent")


def _grant(
    app: AuthorityUnderTest, principal: Principal, *, resource: str | None = None, level: str | None = None
) -> Grant:
    return Grant(
        principal=principal,
        kind=app.content_kind,
        resource=resource or app.content_resource,
        level=level or app.content_level,
    )


def _dump(grant: Grant) -> dict[str, Any]:
    return grant.model_dump(mode="json")


def _parse[M: BaseModel](model: type[M], body: Any, what: str) -> M:
    try:
        return model.model_validate(body)
    except ValidationError as error:
        raise ConformanceFailure(f"{what} does not match the contract: {error.errors()[0]['msg']}") from error


def _grants_path(principal: Principal) -> str:
    return f"{GRANTS_PATH}?issuer={_quote(principal.issuer)}&subject={_quote(principal.subject)}"


def _quote(value: str) -> str:
    return quote(value, safe="")


def _revision(app: AuthorityUnderTest, token: str, principal: Principal) -> int:
    response = app.request("GET", _grants_path(principal), token=token)
    _status(response, 200, "GET grants")
    return _parse(GrantsResponse, response.body, "GET grants").revision


def _write(app: AuthorityUnderTest, method: str, token: str | None, grant: Grant, revision: int | None) -> Response:
    headers = {} if revision is None else {"If-Match": f'"{revision}"'}
    return app.request(method, GRANTS_PATH, token=token, headers=headers, json=_dump(grant))


def _put(app: AuthorityUnderTest, token: str, grant: Grant) -> Response:
    """PUT with the principal's current revision, read first with the same token."""
    return _write(app, "PUT", token, grant, _revision(app, token, grant.principal))


def _setup(factory: AppFactory, mode: Mode = "on") -> tuple[AuthorityUnderTest, Principal, str]:
    app = factory()
    app.set_mode(mode)
    owner = _person(app, "owner-1")
    app.seed_owner(owner)
    return app, owner, app.mint_token(owner)


@check
def routes_404_when_off(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory, "off")
    grant = _grant(app, _person(app, "holder-1"))
    routes = [("GET", MANIFEST_PATH), ("GET", _grants_path(grant.principal)), ("GET", PRINCIPALS_PATH)]
    routes += [("PUT", GRANTS_PATH), ("DELETE", GRANTS_PATH)]
    for method, path in routes:
        for token in (None, owner_token):
            response = app.request(method, path, token=token, headers={"If-Match": '"0"'}, json=_dump(grant))
            _status(response, 404, f"{method} {path} with advertising off (token: {token is not None})")
    expect(app.stored_grants() == frozenset(), "a request with advertising off changed stored grants")
    expect(app.events() == [], "a request with advertising off recorded an Event")
    app.set_mode("on")
    _status(app.request("GET", MANIFEST_PATH, token=owner_token), 200, "GET manifest once advertising is on")


@check
def platform_audience_refused_on_content(factory: AppFactory) -> None:
    for mode in ("off", "on", "on_platform_unreachable"):
        app, _, _ = _setup(factory, mode)
        holder = _person(app, "holder-1")
        app.seed_grant(_grant(app, holder))
        _status(
            app.request("GET", app.content_path, token=app.mint_token(holder)), 200, f"content, own audience, {mode}"
        )
        platform = app.mint_token(holder, audience=app.platform_audience)
        _status(app.request("GET", app.content_path, token=platform), DENIED, f"content, platform audience, {mode}")
    app, owner, _ = _setup(factory, "off")
    platform = app.mint_token(owner, audience=app.platform_audience)
    _status(app.request("GET", MANIFEST_PATH, token=platform), 404, "platform audience, advertising off")


@check
def put_and_delete_refuse_agents(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    agent = _agent(app, "agent-1")
    app.seed_owner(agent)  # even an agent that holds the owner role may not edit
    agent_token = app.mint_token(agent)
    target = _person(app, "holder-1")
    held = _grant(app, target)
    app.seed_grant(held)
    before = app.stored_grants()
    revision = _revision(app, owner_token, target)
    _status(_write(app, "PUT", agent_token, _grant(app, target, resource="other"), revision), 403, "agent PUT")
    _status(_write(app, "DELETE", agent_token, held, revision), 403, "agent DELETE")
    expect(app.stored_grants() == before, "an agent's PUT or DELETE changed stored grants")
    expect(app.events() == [], "a refused agent write recorded an Event")
    # Positive control: the owner can give an agent a read grant, so a refusal is not just a closed route.
    _status(_put(app, owner_token, _grant(app, agent)), 200, "owner PUT of a grant to an agent")


@check
def owner_only_edits_deny_by_default(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    stranger = _person(app, "stranger-1")
    stranger_token = app.mint_token(stranger)
    target = _person(app, "holder-1")
    grant = _grant(app, target)
    _status(app.request("GET", app.content_path, token=stranger_token), 403, "content for a person with no grant")
    _status(app.request("GET", app.content_path, token=None), 401, "content with no token")
    revision = _revision(app, owner_token, target)
    _status(_write(app, "PUT", stranger_token, grant, revision), 403, "PUT by a non-owner")
    _status(_write(app, "PUT", None, grant, revision), 401, "PUT with no token")
    expect(app.stored_grants() == frozenset(), "a refused PUT changed stored grants")
    _status(_write(app, "PUT", owner_token, grant, revision), 200, "PUT by the owner")
    expect(app.stored_grants() == frozenset({grant}), "the owner's PUT did not store the grant")
    _status(app.request("GET", app.content_path, token=app.mint_token(target)), 200, "content for the grant holder")
    _status(_write(app, "DELETE", stranger_token, grant, revision + 1), 403, "DELETE by a non-owner")
    expect(app.stored_grants() == frozenset({grant}), "a refused DELETE changed stored grants")


def _bad_token_check(
    factory: AppFactory, make_token: Callable[[AuthorityUnderTest, Principal], str], what: str
) -> None:
    app, owner, owner_token = _setup(factory)
    holder = _person(app, "holder-1")
    app.seed_grant(_grant(app, holder))
    app.seed_owner(holder)
    _status(app.request("GET", app.content_path, token=app.mint_token(holder)), 200, "content with a good token")
    bad = make_token(app, holder)
    _status(app.request("GET", app.content_path, token=bad), DENIED, f"content, {what}")
    _status(app.request("GET", MANIFEST_PATH, token=bad), DENIED, f"manifest, {what}")
    _status(_write(app, "PUT", bad, _grant(app, holder, resource="other"), 0), DENIED, f"PUT, {what}")
    expect(app.stored_grants() == frozenset({_grant(app, holder)}), f"a write with {what} changed stored grants")


@check
def wrong_issuer_denied(factory: AppFactory) -> None:
    def token(app: AuthorityUnderTest, holder: Principal) -> str:
        return app.mint_token(_person(app, holder.subject, issuer="https://untrusted.example.test"))

    _bad_token_check(factory, token, "a token from another issuer")


@check
def wrong_audience_denied(factory: AppFactory) -> None:
    def token(app: AuthorityUnderTest, holder: Principal) -> str:
        return app.mint_token(holder, audience="another-audience")

    _bad_token_check(factory, token, "a token for another audience")


@check
def expired_token_denied(factory: AppFactory) -> None:
    def token(app: AuthorityUnderTest, holder: Principal) -> str:
        return app.mint_token(holder, expires_in=-60)

    _bad_token_check(factory, token, "an expired token")


@check
def removed_grant_denied_next_request(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    holder = _person(app, "holder-1")
    holder_token = app.mint_token(holder)
    grant = _grant(app, holder)
    app.seed_grant(grant)
    _status(app.request("GET", app.content_path, token=holder_token), 200, "content before removal")
    _status(_write(app, "DELETE", owner_token, grant, _revision(app, owner_token, holder)), 200, "owner DELETE")
    _status(app.request("GET", app.content_path, token=holder_token), 403, "content on the next request after removal")
    expect(app.stored_grants() == frozenset(), "the DELETE left the grant stored")


@check
def stale_revision_gets_412(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    target = _person(app, "holder-1")
    first, second = _grant(app, target), _grant(app, target, resource="other")
    stale = _revision(app, owner_token, target)
    _status(_write(app, "PUT", owner_token, first, stale), 200, "PUT with the current revision")
    expect(_revision(app, owner_token, target) > stale, "a change did not raise the principal's revision")
    _status(_write(app, "PUT", owner_token, second, stale), 412, "PUT with a stale revision")
    _status(_write(app, "DELETE", owner_token, first, stale), 412, "DELETE with a stale revision")
    _status(_write(app, "PUT", owner_token, second, None), 428, "PUT without If-Match")
    expect(app.stored_grants() == frozenset({first}), "a refused write changed stored grants")


@check
def changed_email_changes_nothing(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    holder = _person(app, "holder-1")
    app.seed_grant(_grant(app, holder))
    before = app.stored_grants()
    first = app.request("GET", _grants_path(holder), token=owner_token)
    app.change_email(holder, "changed-address@example.test")
    _status(app.request("GET", app.content_path, token=app.mint_token(holder)), 200, "content after an email change")
    second = app.request("GET", _grants_path(holder), token=owner_token)
    expect(app.stored_grants() == before, "an email change moved stored grants")
    expect(first.body == second.body, "an email change altered what GET grants returns")
    stranger = _person(app, "stranger-1")
    app.change_email(stranger, "changed-address@example.test")  # an address another person used to hold
    _status(app.request("GET", app.content_path, token=app.mint_token(stranger)), 403, "content for another person")


@check
def one_event_per_change(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    target = _person(app, "holder-1")
    grant = _grant(app, target)
    other = _grant(app, target, resource="other")
    revision = _revision(app, owner_token, target)
    expect(app.events() == [], "reads or seeding recorded an Event")
    _status(_write(app, "PUT", owner_token, grant, revision), 200, "PUT")
    expect(len(app.events()) == 1, f"one PUT recorded {len(app.events())} Events, expected 1")
    failures = [
        _write(app, "PUT", owner_token, other, revision),  # stale revision
        _write(app, "PUT", owner_token, other, None),  # no If-Match
        _write(app, "PUT", app.mint_token(_person(app, "stranger-1")), other, revision + 1),  # not the owner
        _write(app, "PUT", None, other, revision + 1),  # not signed in
        app.request("PUT", GRANTS_PATH, token=owner_token, headers={"If-Match": f'"{revision + 1}"'}, json={"bad": 1}),
        _write(app, "DELETE", owner_token, other, revision + 1),  # nothing to delete
    ]
    for response in failures:
        expect(response.status >= 400, f"a write that should fail answered {response.status}")
    expect(len(app.events()) == 1, f"failed writes recorded {len(app.events()) - 1} extra Events")
    _status(_write(app, "DELETE", owner_token, grant, revision + 1), 200, "DELETE")
    expect(len(app.events()) == 2, f"one DELETE recorded {len(app.events()) - 1} Events, expected 1")
    expect(all("email" not in json.dumps(event) for event in app.events()), "an Event carries an email")


@check
def routes_404_by_default(factory: AppFactory) -> None:
    app = factory()  # no set_mode: a fresh app must have advertising off
    owner = _person(app, "owner-1")
    app.seed_owner(owner)
    token = app.mint_token(owner)
    grant = _grant(app, _person(app, "holder-1"))
    routes = [("GET", MANIFEST_PATH), ("GET", _grants_path(grant.principal)), ("GET", PRINCIPALS_PATH)]
    routes += [("PUT", GRANTS_PATH), ("DELETE", GRANTS_PATH)]
    for method, path in routes:
        response = app.request(method, path, token=token, headers={"If-Match": '"0"'}, json=_dump(grant))
        _status(response, 404, f"{method} {path} on a fresh app, before advertising is turned on")
    expect(app.stored_grants() == frozenset() and app.events() == [], "a fresh app changed state on a request")


@check
def grants_readable_only_by_principal_or_reader(factory: AppFactory) -> None:
    app, _, _ = _setup(factory)
    holder, stranger = _person(app, "holder-1"), _person(app, "stranger-1")
    app.seed_grant(_grant(app, holder))
    path = _grants_path(holder)
    _status(app.request("GET", path, token=None), 401, "GET grants with no token")
    _status(app.request("GET", path, token=app.mint_token(holder)), 200, "GET own grants")
    platform = app.mint_token(stranger, audience=app.platform_audience)
    _status(app.request("GET", path, token=platform), 200, "GET grants with the platform audience")
    _status(app.request("GET", path, token=app.mint_reader_token()), 200, "GET grants with the reader credential")
    _status(app.request("GET", path, token=app.mint_token(stranger)), 403, "GET another person's grants")
    _status(app.request("GET", PRINCIPALS_PATH, token=app.mint_token(stranger)), 403, "GET principals as a stranger")


@check
def reader_credential_read_only(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    holder = _person(app, "holder-1")
    held = _grant(app, holder)
    app.seed_grant(held)
    reader = app.mint_reader_token()
    revision = _revision(app, reader, holder)  # it can read
    before = app.stored_grants()
    _status(_write(app, "PUT", reader, _grant(app, holder, resource="other"), revision), 403, "reader PUT")
    _status(_write(app, "DELETE", reader, held, revision), 403, "reader DELETE")
    expect(app.stored_grants() == before, "the reader credential changed stored grants")
    expect(app.events() == [], "a refused reader write recorded an Event")
    _status(app.request("GET", app.content_path, token=reader), DENIED, "content with the reader credential")


@check
def personal_kind_has_no_implied_grants(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    manifest = _parse(Manifest, app.request("GET", MANIFEST_PATH, token=owner_token).body, "GET manifest")
    kind = {k.id: k for k in manifest.kinds}.get(app.personal_kind)
    expect(kind is not None and kind.personal, "the manifest does not mark the personal kind as personal")
    _status(
        app.request("GET", app.personal_path, token=owner_token), 403, "personal content for an owner with no grant"
    )
    listed = _parse(GrantsResponse, app.request("GET", _grants_path(owner), token=owner_token).body, "GET grants")
    expect(listed.grants == [], f"an owner with no grant is listed as holding {listed.grants}")
    own = Grant(principal=owner, kind=app.personal_kind, resource=app.personal_resource, level=app.personal_level)
    app.seed_grant(own)
    _status(app.request("GET", app.personal_path, token=owner_token), 200, "personal content with an explicit grant")
    stranger_token = app.mint_token(_person(app, "stranger-1"))
    _status(app.request("GET", app.personal_path, token=stranger_token), 403, "personal content for a stranger")


def _observe(app: AuthorityUnderTest, holder: Principal, stranger: Principal) -> dict[str, int]:
    return {
        "holder": app.request("GET", app.content_path, token=app.mint_token(holder)).status,
        "stranger": app.request("GET", app.content_path, token=app.mint_token(stranger)).status,
        "platform": app.request(
            "GET", app.content_path, token=app.mint_token(holder, audience=app.platform_audience)
        ).status,
    }


@check
def four_modes_identical(factory: AppFactory) -> None:
    seen: dict[str, tuple[dict[str, int], frozenset[Grant], int]] = {}
    for scenario in ("off", "on", "on_platform_unreachable", "on_then_off"):
        app = factory()
        app.set_mode("on" if scenario == "on_then_off" else scenario)  # type: ignore[arg-type]
        owner, holder, stranger = _person(app, "owner-1"), _person(app, "holder-1"), _person(app, "stranger-1")
        app.seed_owner(owner)
        seeded = {_grant(app, holder), _grant(app, _agent(app, "agent-1"))}
        for grant in seeded:
            app.seed_grant(grant)
        if scenario == "on_then_off":
            token = app.mint_token(owner)
            extra = _grant(app, holder, resource="extra")
            _status(_put(app, token, extra), 200, "on-then-off: PUT while on")
            _status(
                _write(app, "DELETE", token, extra, _revision(app, token, holder)), 200, "on-then-off: DELETE while on"
            )
            app.set_mode("off")
        elif scenario == "off":
            app.set_mode("off")
        routes = app.request("GET", MANIFEST_PATH, token=app.mint_token(owner)).status
        seen[scenario] = (_observe(app, holder, stranger), app.stored_grants(), routes)
        expect(app.stored_grants() == frozenset(seeded), f"{scenario}: stored grants differ from what was seeded")
    decisions = {name: result[0] for name, result in seen.items()}
    expect(
        len({json.dumps(d, sort_keys=True) for d in decisions.values()}) == 1, f"decisions differ by mode: {decisions}"
    )
    expect(len({result[1] for result in seen.values()}) == 1, "stored grants differ by mode")
    expected_routes = {"off": 404, "on": 200, "on_platform_unreachable": 200, "on_then_off": 404}
    expect(
        {name: result[2] for name, result in seen.items()} == expected_routes,
        "route availability differs from the mode",
    )
    expect(
        decisions["off"]["holder"] == 200 and decisions["off"]["stranger"] == 403,
        f"unexpected decisions: {decisions['off']}",
    )
    expect(decisions["off"]["platform"] in DENIED, "the platform audience was trusted on a content route")


def _no_email(node: Any, where: str) -> None:
    if isinstance(node, dict):
        for key, value in node.items():
            expect(key.lower() != "email", f"{where} carries an email field")
            _no_email(value, where)
    elif isinstance(node, list):
        for item in node:
            _no_email(item, where)
    elif isinstance(node, str):
        expect("@" not in node, f"{where} carries an email-like value")


@check
def documents_match_the_schemas(factory: AppFactory) -> None:
    app, owner, owner_token = _setup(factory)
    holder = _person(app, "holder-1")
    app.seed_grant(_grant(app, holder))
    cases = [
        ("manifest", MANIFEST_PATH, Manifest),
        ("grants-response", _grants_path(holder), GrantsResponse),
        ("principals-response", PRINCIPALS_PATH, PrincipalsResponse),
    ]
    for schema, path, model in cases:
        response = app.request("GET", path, token=owner_token)
        _status(response, 200, f"GET {path}")
        errors = [error.message for error in validator_for(schema).iter_errors(response.body)]
        expect(not errors, f"GET {path} does not match the {schema} schema: {errors}")
        _parse(model, response.body, f"GET {path}")
        _no_email(response.body, f"GET {path}")
    manifest = _parse(Manifest, app.request("GET", MANIFEST_PATH, token=owner_token).body, "GET manifest")
    kinds = {kind.id: kind for kind in manifest.kinds}
    expect(app.content_kind in kinds, "the manifest does not list the kind the content route is guarded by")
    expect(app.content_level in kinds[app.content_kind].levels, "the manifest does not list the content level")


def run_conformance(factory: AppFactory) -> list[CheckResult]:
    """Run every check and report each; a check that raises ConformanceFailure is a failed result."""
    results: list[CheckResult] = []
    for name, function in CHECKS.items():
        try:
            function(factory)
        except ConformanceFailure as failure:
            results.append(CheckResult(name, False, str(failure)))
        else:
            results.append(CheckResult(name, True))
    return results


def assert_conforms(factory: AppFactory) -> None:
    """Raise ConformanceFailure naming every failed check."""
    failed = [f"{r.name}: {r.message}" for r in run_conformance(factory) if not r.passed]
    if failed:
        raise ConformanceFailure("; ".join(failed))
