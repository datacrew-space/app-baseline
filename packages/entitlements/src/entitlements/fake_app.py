"""An in-memory reference app that satisfies the contract, with named flaws for mutation tests.

`FakeApp()` passes every conformance check. `FakeApp(flaws=frozenset({name}))` drops exactly one rule, and the
mutation tests prove the harness notices. It speaks the contract's routes through `request`, with no network.
"""

import itertools
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import parse_qs, urlsplit

from pydantic import ValidationError

from entitlements.conformance import Mode, Response
from entitlements.models import Grant, GrantsResponse, Manifest, Principal, PrincipalsResponse

FLAWS = frozenset(
    {
        "routes_always_on",
        "platform_audience_on_content",
        "agents_may_write",
        "anyone_may_write",
        "default_allow",
        "ignores_issuer",
        "ignores_audience",
        "ignores_expiry",
        "caches_grants",
        "ignores_if_match",
        "keys_on_email",
        "double_event",
        "event_on_failed_write",
        "off_deletes_grants",
        "platform_down_breaks_content",
        "email_in_responses",
        "on_by_default",
        "anyone_may_read",
        "reader_may_write",
        "personal_owner_bypass",
        "personal_implied_grants",
    }
)

_PREFIX = "/entitlements/v1/"


@dataclass(frozen=True)
class _Claims:
    issuer: str
    subject: str
    type: str
    audience: str
    email: str
    expires_at: float
    scope: str = ""


class FakeApp:
    issuer = "https://issuer.example.test"
    audience = "fake-app"
    platform_audience = "platform"
    content_path = "/content/doc-1"
    content_kind = "doc"
    content_resource = "doc-1"
    content_level = "read"
    personal_path = "/content/private-1"
    personal_kind = "private"
    personal_resource = "private-1"
    personal_level = "use"

    def __init__(self, flaws: frozenset[str] = frozenset()) -> None:
        unknown = flaws - FLAWS
        if unknown:
            raise ValueError(f"unknown flaws: {sorted(unknown)}")
        self.flaws = flaws
        self.mode: Mode = "on" if "on_by_default" in flaws else "off"
        self._grants: dict[tuple[str, str, str, str], Grant] = {}
        self._owners: set[tuple[str, str]] = set()
        self._revisions: dict[tuple[str, str], int] = {}
        self._events: list[Mapping[str, Any]] = []
        self._tokens: dict[str, _Claims] = {}
        self._emails: dict[tuple[str, str], str] = {}
        self._decisions: dict[tuple[tuple[str, str], str], bool] = {}
        self._counter = itertools.count(1)
        self.manifest = Manifest.model_validate(
            {
                "contract": "1",
                "app": "fake-app",
                "revision": 1,
                "entry": {"mode": "app"},
                "kinds": [
                    {"id": "doc", "label": "Document", "principals": ["person", "agent"], "levels": ["read"]},
                    {
                        "id": "private",
                        "label": "Private",
                        "principals": ["person"],
                        "levels": ["use"],
                        "personal": True,
                    },
                ],
            }
        )

    # -- adapter surface -------------------------------------------------------------------------------------

    def set_mode(self, mode: Mode) -> None:
        self.mode = mode
        if mode == "off" and "off_deletes_grants" in self.flaws:
            self._grants.clear()

    def mint_token(self, principal: Principal, *, audience: str | None = None, expires_in: int = 3600) -> str:
        token = f"token-{next(self._counter)}"
        self._tokens[token] = _Claims(
            issuer=principal.issuer,
            subject=principal.subject,
            type=principal.type,
            audience=audience or self.audience,
            email=self._email(principal.issuer, principal.subject),
            expires_at=time.time() + expires_in,
        )
        return token

    def mint_reader_token(self) -> str:
        token = f"token-{next(self._counter)}"
        self._tokens[token] = _Claims(
            issuer=self.issuer,
            subject="reader-service",
            type="agent",
            audience=self.audience,
            email="",
            expires_at=time.time() + 3600,
            scope="grants:read",
        )
        return token

    def seed_owner(self, principal: Principal) -> None:
        self._owners.add((principal.issuer, principal.subject))

    def seed_grant(self, grant: Grant) -> None:
        self._store(grant)

    def stored_grants(self) -> frozenset[Grant]:
        return frozenset(self._grants.values())

    def events(self) -> list[Mapping[str, Any]]:
        return list(self._events)

    def change_email(self, principal: Principal, email: str) -> None:
        self._emails[(principal.issuer, principal.subject)] = email

    # -- storage ---------------------------------------------------------------------------------------------

    def _email(self, issuer: str, subject: str) -> str:
        return self._emails.get((issuer, subject), f"{subject}@example.test")

    def _key(self, grant: Grant) -> tuple[str, str, str, str]:
        who = (
            self._email(grant.principal.issuer, grant.principal.subject)
            if "keys_on_email" in self.flaws
            else grant.principal.subject
        )
        return (grant.principal.issuer, who, grant.kind, grant.resource)

    def _store(self, grant: Grant) -> None:
        self._grants[self._key(grant)] = grant

    def _held(self, principal: Principal) -> list[Grant]:
        return [
            g
            for g in self._grants.values()
            if g.principal.issuer == principal.issuer and g.principal.subject == principal.subject
        ]

    def _revision(self, principal: Principal) -> int:
        return self._revisions.get((principal.issuer, principal.subject), 0)

    # -- tokens ----------------------------------------------------------------------------------------------

    def _verify(self, token: str | None, audiences: set[str]) -> _Claims | None:
        claims = self._tokens.get(token or "")
        if claims is None:
            return None
        if self.mode == "on_platform_unreachable" and "platform_down_breaks_content" in self.flaws:
            return None
        if "ignores_issuer" not in self.flaws and claims.issuer != self.issuer:
            return None
        if "ignores_audience" not in self.flaws and claims.audience not in audiences:
            return None
        if "ignores_expiry" not in self.flaws and claims.expires_at < time.time():
            return None
        if claims.audience == self.platform_audience and self.mode == "on_platform_unreachable":
            return None
        return claims

    def _principal(self, claims: _Claims) -> Principal:
        return Principal(issuer=claims.issuer, subject=claims.subject, type=claims.type)  # type: ignore[arg-type]

    # -- routes ----------------------------------------------------------------------------------------------

    def request(
        self,
        method: str,
        path: str,
        *,
        token: str | None = None,
        headers: Mapping[str, str] | None = None,
        json: Any = None,
    ) -> Response:
        url = urlsplit(path)
        if url.path.startswith(_PREFIX):
            if self.mode == "off" and "routes_always_on" not in self.flaws:
                return Response(404)
            return self._entitlements(method, url.path[len(_PREFIX) :], parse_qs(url.query), token, headers or {}, json)
        if url.path in {self.content_path, self.personal_path} and method == "GET":
            return self._content(url.path, token)
        return Response(404)

    def _content(self, path: str, token: str | None) -> Response:
        personal = path == self.personal_path
        kind, resource, level = (
            (self.personal_kind, self.personal_resource, self.personal_level)
            if personal
            else (self.content_kind, self.content_resource, self.content_level)
        )
        audiences = {self.audience}
        if "platform_audience_on_content" in self.flaws:
            audiences.add(self.platform_audience)
        claims = self._verify(token, audiences)
        if claims is None:
            return Response(401)
        key = (
            claims.issuer,
            self._email(claims.issuer, claims.subject) if "keys_on_email" in self.flaws else claims.subject,
        )
        if "caches_grants" in self.flaws and (key, path) in self._decisions:
            return Response(200 if self._decisions[(key, path)] else 403)
        held = any(
            (g.kind, g.resource) == (kind, resource) and g.level == level
            for g in self._grants.values()
            if (
                g.principal.issuer,
                self._email(g.principal.issuer, g.principal.subject)
                if "keys_on_email" in self.flaws
                else g.principal.subject,
            )
            == key
        )
        # An owner is implicitly allowed on an ordinary kind. A personal kind has no such bypass.
        owner_bypass = (claims.issuer, claims.subject) in self._owners and (
            not personal or "personal_owner_bypass" in self.flaws
        )
        allowed = held or owner_bypass or "default_allow" in self.flaws
        self._decisions[(key, path)] = allowed
        return Response(200 if allowed else 403)

    def _entitlements(
        self,
        method: str,
        route: str,
        query: dict[str, list[str]],
        token: str | None,
        headers: Mapping[str, str],
        body: Any,
    ) -> Response:
        claims = self._verify(token, {self.audience, self.platform_audience})
        if claims is None:
            return Response(401)
        caller = self._principal(claims)
        if method == "GET" and route == "manifest":
            return Response(200, self.manifest.model_dump(mode="json"))
        if method == "GET" and route == "principals":
            if not self._may_list(caller, claims):
                return Response(403)
            known = {
                (g.principal.issuer, g.principal.subject, g.principal.type): g.principal for g in self._grants.values()
            }
            known |= {(caller.issuer, caller.subject, caller.type): caller}
            payload = PrincipalsResponse(principals=list(known.values())).model_dump(mode="json")
            return Response(200, payload)
        if route != "grants":
            return Response(404)
        if method == "GET":
            return self._read_grants(caller, claims, query)
        if method in {"PUT", "DELETE"}:
            return self._write_grants(method, caller, claims, headers, body)
        return Response(405)

    def _read_grants(self, caller: Principal, claims: _Claims, query: dict[str, list[str]]) -> Response:
        try:
            subject_of = Principal(issuer=query["issuer"][0], subject=query["subject"][0], type="person")
        except (KeyError, ValidationError):
            return Response(400)
        is_owner = (caller.issuer, caller.subject) in self._owners
        is_self = (caller.issuer, caller.subject) == (subject_of.issuer, subject_of.subject)
        is_reader = claims.audience == self.platform_audience or claims.scope == "grants:read"
        if not (is_owner or is_self or is_reader or "anyone_may_read" in self.flaws):
            return Response(403)
        return self._grants_response(subject_of)

    def _may_list(self, caller: Principal, claims: _Claims) -> bool:
        is_owner = (caller.issuer, caller.subject) in self._owners
        is_reader = claims.audience == self.platform_audience or claims.scope == "grants:read"
        return is_owner or is_reader or "anyone_may_read" in self.flaws

    def _grants_response(self, principal: Principal) -> Response:
        held = sorted(self._held(principal), key=lambda g: (g.kind, g.resource))
        if "personal_implied_grants" in self.flaws and (principal.issuer, principal.subject) in self._owners:
            implied = Grant(
                principal=principal, kind=self.personal_kind, resource=self.personal_resource, level=self.personal_level
            )
            held = [*held, *([] if implied in held else [implied])]
        payload = GrantsResponse(grants=held, revision=self._revision(principal)).model_dump(mode="json")
        if "email_in_responses" in self.flaws:
            for grant in payload["grants"]:
                grant["principal"]["email"] = self._email(principal.issuer, principal.subject)
        revision = payload["revision"]
        return Response(200, payload, {"ETag": f'"{revision}"'})

    def _record(self, action: str, caller: Principal, grant: Grant) -> None:
        event = {"action": action, "actor": caller.model_dump(mode="json"), "grant": grant.model_dump(mode="json")}
        self._events.append(event)
        if "double_event" in self.flaws:
            self._events.append(event)

    def _write_grants(
        self, method: str, caller: Principal, claims: _Claims, headers: Mapping[str, str], body: Any
    ) -> Response:
        reader = claims.scope == "grants:read"
        if reader and "reader_may_write" not in self.flaws:
            return Response(403)
        if not reader:
            if caller.type == "agent" and "agents_may_write" not in self.flaws:
                return Response(403)
            if (caller.issuer, caller.subject) not in self._owners and "anyone_may_write" not in self.flaws:
                return Response(403)
        try:
            grant = Grant.model_validate(body)
        except ValidationError:
            return Response(422)
        kinds = {kind.id: kind for kind in self.manifest.kinds}
        if grant.kind not in kinds or grant.level not in kinds[grant.kind].levels:
            return Response(422)
        if "event_on_failed_write" in self.flaws:
            self._record("grant." + method.lower(), caller, grant)
        if "ignores_if_match" not in self.flaws:
            expected = headers.get("If-Match")
            if expected is None:
                return Response(428)
            if expected != f'"{self._revision(grant.principal)}"':
                return Response(412)
        if method == "DELETE" and self._key(grant) not in self._grants:
            return Response(404)
        if method == "PUT":
            self._store(grant)
        else:
            del self._grants[self._key(grant)]
        self._revisions[(grant.principal.issuer, grant.principal.subject)] = self._revision(grant.principal) + 1
        if "event_on_failed_write" not in self.flaws:
            self._record("grant." + method.lower(), caller, grant)
        return self._grants_response(grant.principal)
