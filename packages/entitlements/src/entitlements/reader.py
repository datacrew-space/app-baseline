"""The reader: a service that holds no grants and asks an authority "does this person hold this resource?".

It sends the issuer and the user id, never an email, and allows only on an explicit grant for that principal in a
200, schema-valid `GET /entitlements/v1/grants` response. Every other outcome (no grant, a non-200, a timeout, a
connection error, a body that is not valid) is a deny, returned as a `Decision` with a named `Reason`. A reader never
raises for what the authority does; it raises `InvalidPrincipalError` only for a caller's own mistake.

A definite answer (granted, or no grant) is cached for at most 60 seconds per (issuer, user id, kind, resource).
An error is never cached. The reader has no role or level bypass: a manifest kind marked `personal` is allowed only
by a grant naming that principal and that resource, and the reader treats every kind that way, because it reads grants
and nothing else. It has no method that writes: PUT and DELETE stay with the authority's owner.

The credential is a read-only service credential, sent as a bearer token. It is never logged. The transport is
injectable, so tests use a fake with no network.
"""

import asyncio
import logging
import time
from collections.abc import Callable, Collection
from dataclasses import dataclass
from enum import StrEnum

import httpx
from pydantic import ValidationError

from entitlements.models import Grant, GrantsResponse, Principal

logger = logging.getLogger(__name__)

GRANTS_PATH = "/entitlements/v1/grants"
DEFAULT_DEADLINE_SECONDS = 3.0
MAX_CACHE_SECONDS = 60.0


class InvalidPrincipalError(ValueError):
    """The caller passed a principal the contract forbids, such as an email as the subject."""


class Reason(StrEnum):
    GRANTED = "granted"
    NO_GRANT = "no_grant"
    AUTHORITY_ERROR = "authority_error"
    TIMEOUT = "timeout"
    BAD_RESPONSE = "bad_response"


DEFINITE = frozenset({Reason.GRANTED, Reason.NO_GRANT})


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: Reason
    level: str | None = None
    cached: bool = False
    personal: bool = False


CacheKey = tuple[str, str, str, str]


class EntitlementReader:
    def __init__(
        self,
        base_url: str,
        *,
        credential: str,
        transport: httpx.AsyncBaseTransport | None = None,
        deadline: float = DEFAULT_DEADLINE_SECONDS,
        cache_seconds: float = MAX_CACHE_SECONDS,
        personal_kinds: Collection[str] = (),
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        if not credential:
            raise ValueError("a read-only service credential is required")
        self.deadline = deadline
        self.cache_seconds = min(max(cache_seconds, 0.0), MAX_CACHE_SECONDS)
        self._personal_kinds = frozenset(personal_kinds)
        self._clock = clock
        self._cache: dict[CacheKey, tuple[float, Decision]] = {}
        self._client = httpx.AsyncClient(
            base_url=base_url,
            transport=transport,
            headers={"Authorization": f"Bearer {credential}"},
            timeout=deadline,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def is_personal(self, kind: str) -> bool:
        return kind in self._personal_kinds

    async def decide(self, issuer: str, user_id: str, kind: str, resource: str) -> Decision:
        principal = self._principal(issuer, user_id)
        personal = self.is_personal(kind)
        key = self._cache_key(principal, kind, resource)
        hit = self._cached(key)
        if hit is not None:
            return hit
        decision = await self._ask(principal, kind, resource, personal)
        self._remember(key, decision)
        if decision.reason not in DEFINITE:
            logger.warning("entitlement check failed closed: %s (kind=%s resource=%s)", decision.reason, kind, resource)
        return decision

    @staticmethod
    def _principal(issuer: str, user_id: str) -> Principal:
        try:
            return Principal(issuer=issuer, subject=user_id, type="person")
        except ValidationError:
            raise InvalidPrincipalError(
                "issuer must be non-empty and the user id must be a non-empty id with no '@' or whitespace"
            ) from None

    def _cache_key(self, principal: Principal, kind: str, resource: str) -> CacheKey:
        return (principal.issuer, principal.subject, kind, resource)

    def _cached(self, key: CacheKey) -> Decision | None:
        entry = self._cache.get(key)
        if entry is None:
            return None
        expires_at, decision = entry
        if self._clock() >= expires_at:
            del self._cache[key]
            return None
        return Decision(decision.allowed, decision.reason, decision.level, cached=True, personal=decision.personal)

    def _remember(self, key: CacheKey, decision: Decision) -> None:
        if decision.reason in DEFINITE and self.cache_seconds > 0:
            self._cache[key] = (self._clock() + self.cache_seconds, decision)

    def _failure(self, reason: Reason, personal: bool) -> Decision:
        return Decision(False, reason, personal=personal)

    async def _send(self, principal: Principal) -> httpx.Response:
        return await self._client.get(GRANTS_PATH, params={"issuer": principal.issuer, "subject": principal.subject})

    async def _ask(self, principal: Principal, kind: str, resource: str, personal: bool) -> Decision:
        try:
            async with asyncio.timeout(self.deadline):
                response = await self._send(principal)
        except (TimeoutError, httpx.TimeoutException):
            return self._failure(Reason.TIMEOUT, personal)
        except httpx.HTTPError:
            return self._failure(Reason.AUTHORITY_ERROR, personal)
        if response.status_code != 200:
            return self._failure(Reason.AUTHORITY_ERROR, personal)
        try:
            body = GrantsResponse.model_validate_json(response.content)
        except ValidationError:
            return self._failure(Reason.BAD_RESPONSE, personal)
        grant = self._match(body, principal, kind, resource)
        if grant is None:
            return Decision(False, Reason.NO_GRANT, personal=personal)
        return Decision(True, Reason.GRANTED, level=grant.level, personal=personal)

    def _match(self, body: GrantsResponse, principal: Principal, kind: str, resource: str) -> Grant | None:
        """The one grant that allows: this principal, this kind, this resource. No level or role stands in for it."""
        for grant in body.grants:
            same_person = grant.principal.issuer == principal.issuer and grant.principal.subject == principal.subject
            if same_person and grant.kind == kind and grant.resource == resource:
                return grant
        return None
