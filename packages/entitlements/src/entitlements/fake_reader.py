"""A reference authority and reader adapter, with named flaws for mutation tests.

`ReferenceReaderAdapter()` passes every reader conformance check. `ReferenceReaderAdapter(flaw=name)` swaps in a reader
that breaks exactly one rule, and the mutation tests prove the harness notices. No network: the authority is an httpx
mock transport and the clock is a counter the checks move.
"""

import asyncio
import logging

import httpx

from entitlements.models import Grant, GrantsResponse, Principal
from entitlements.reader import GRANTS_PATH, Decision, EntitlementReader, Reason
from entitlements.reader_conformance import AuthorityState, SentRequest

FLAWS = frozenset(
    {
        "caches_errors",
        "fails_open_on_timeout",
        "fails_open_on_server_error",
        "keys_cache_by_email",
        "serves_one_resource_for_another",
        "sends_put",
        "admin_bypass",
        "caches_too_long",
        "email_on_the_wire",
        "logs_the_email",
    }
)

ISSUER = "https://issuer.example.test"
KIND = "model"
CREDENTIAL = "read-only-credential"


class _Reader(EntitlementReader):
    """The real reader, plus the signed-in person's email, which only a flawed reader would ever look at."""

    email: str | None = None


class _CachesErrors(_Reader):
    def _remember(self, key, decision: Decision) -> None:
        self._cache[key] = (self._clock() + self.cache_seconds, decision)


class _FailsOpenOnTimeout(_Reader):
    def _failure(self, reason: Reason, personal: bool) -> Decision:
        return Decision(reason is Reason.TIMEOUT, reason, personal=personal)


class _FailsOpenOnServerError(_Reader):
    def _failure(self, reason: Reason, personal: bool) -> Decision:
        return Decision(reason is Reason.AUTHORITY_ERROR, reason, personal=personal)


class _KeysCacheByEmail(_Reader):
    def _cache_key(self, principal: Principal, kind: str, resource: str):
        return (principal.issuer, self.email or principal.subject, kind, resource)


class _ServesOneResourceForAnother(_Reader):
    def _cache_key(self, principal: Principal, kind: str, resource: str):
        return (principal.issuer, principal.subject, "", "")


class _SendsPut(_Reader):
    async def _send(self, principal: Principal) -> httpx.Response:
        return await self._client.put(GRANTS_PATH, params={"issuer": principal.issuer, "subject": principal.subject})


class _AdminBypass(_Reader):
    def _match(self, body: GrantsResponse, principal: Principal, kind: str, resource: str) -> Grant | None:
        found = super()._match(body, principal, kind, resource)
        if found is not None:
            return found
        for grant in body.grants:
            if grant.principal.subject == principal.subject and grant.level in {"admin", "owner"}:
                return grant
        return None


class _CachesTooLong(_Reader):
    def __init__(self, *args: object, **kwargs: object) -> None:
        super().__init__(*args, **kwargs)
        self.cache_seconds = 3600.0


class _EmailOnTheWire(_Reader):
    async def _send(self, principal: Principal) -> httpx.Response:
        params = {"issuer": principal.issuer, "subject": principal.subject, "email": self.email or ""}
        return await self._client.get(GRANTS_PATH, params=params)


class _LogsTheEmail(_Reader):
    async def _ask(self, principal: Principal, kind: str, resource: str, personal: bool) -> Decision:
        logging.getLogger("entitlements.reader").info("checking %s", self.email)
        return await super()._ask(principal, kind, resource, personal)


_READERS: dict[str, type[_Reader]] = {
    "caches_errors": _CachesErrors,
    "fails_open_on_timeout": _FailsOpenOnTimeout,
    "fails_open_on_server_error": _FailsOpenOnServerError,
    "keys_cache_by_email": _KeysCacheByEmail,
    "serves_one_resource_for_another": _ServesOneResourceForAnother,
    "sends_put": _SendsPut,
    "admin_bypass": _AdminBypass,
    "caches_too_long": _CachesTooLong,
    "email_on_the_wire": _EmailOnTheWire,
    "logs_the_email": _LogsTheEmail,
}


class _ListHandler(logging.Handler):
    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.lines: list[str] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.lines.append(record.getMessage())


class ReferenceReaderAdapter:
    issuer = ISSUER
    kind = KIND
    resource = "sonnet"
    other_resource = "opus"

    def __init__(self, flaw: str | None = None) -> None:
        if flaw is not None and flaw not in FLAWS:
            raise ValueError(f"unknown flaw: {flaw!r}")
        self._grants: set[tuple[str, str, str, str]] = set()
        self._state: AuthorityState = "up"
        self._sent: list[SentRequest] = []
        self._emails: dict[str, str] = {}
        self._now = 1000.0
        self._loop = asyncio.Runner()
        self._handler = _ListHandler()
        self._logger = logging.getLogger("entitlements")
        self._logger.addHandler(self._handler)
        self._previous_level = self._logger.level
        self._logger.setLevel(logging.DEBUG)
        self._reader = _READERS.get(flaw or "", _Reader)(
            "https://authority.example.test",
            credential=CREDENTIAL,
            transport=httpx.MockTransport(self._handle),
            clock=lambda: self._now,
            personal_kinds={KIND},
        )

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self._sent.append(SentRequest(request.method, str(request.url)))
        if self._state == "unreachable":
            raise httpx.ConnectError("authority unreachable")
        if self._state == "timeout":
            raise httpx.ReadTimeout("authority too slow")
        if self._state == "server_error":
            return httpx.Response(503)
        if self._state == "garbage":
            return httpx.Response(200, content=b"<html>not the contract</html>")
        if request.method != "GET" or request.url.path != GRANTS_PATH:
            return httpx.Response(405)
        issuer = request.url.params["issuer"]
        subject = request.url.params["subject"]
        grants = [
            {
                "principal": {"issuer": i, "subject": s, "type": "person"},
                "kind": k,
                "resource": r,
                "level": level,
            }
            for (i, s, k, r), level in self._levels().items()
            if (i, s) == (issuer, subject)
        ]
        return httpx.Response(200, json={"grants": grants, "revision": 1})

    def _levels(self) -> dict[tuple[str, str, str, str], str]:
        return {key[:4]: key[4] for key in sorted(self._grants)}

    def decide(self, user_id: str, kind: str, resource: str) -> Decision:
        self._reader.email = self._emails.get(user_id)
        return self._loop.run(self._reader.decide(self.issuer, user_id, kind, resource))

    def seed_grant(self, user_id: str, kind: str, resource: str, level: str) -> None:
        self._grants.add((self.issuer, user_id, kind, resource, level))

    def revoke(self, user_id: str, kind: str, resource: str) -> None:
        self._grants = {g for g in self._grants if g[:4] != (self.issuer, user_id, kind, resource)}

    def set_authority(self, state: AuthorityState) -> None:
        self._state = state

    def advance(self, seconds: float) -> None:
        self._now += seconds

    def change_email(self, user_id: str, email: str) -> None:
        self._emails[user_id] = email

    def requests(self) -> list[SentRequest]:
        return list(self._sent)

    def log_lines(self) -> list[str]:
        return list(self._handler.lines)

    def close(self) -> None:
        self._loop.run(self._reader.aclose())
        self._loop.close()
        self._logger.removeHandler(self._handler)
        self._logger.setLevel(self._previous_level)


