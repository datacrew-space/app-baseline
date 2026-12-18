"""The reader: a service that holds no grants and asks an authority "does this person hold this resource?".

It sends the issuer and the user id, never an email, and allows only on an explicit grant for that principal in a
200, schema-valid `GET /entitlements/v1/grants` response. Every other outcome (no grant, a non-200, a timeout, a
connection error, a body that is not valid) is a deny, returned as a `Decision` with a named `Reason`. A reader never
raises for what the authority does; it raises `InvalidPrincipalError` only for a caller's own mistake.

A definite answer (granted, or no grant) is cached for at most 60 seconds per (issuer, user id, kind, resource).
An error is never cached. The reader has no role or level bypass: a manifest kind marked `personal` is allowed only
by a grant naming that principal and that resource, and the reader treats every kind that way, because it reads grants
and nothing else. It has no method that writes: PUT and DELETE stay with the authority's owner.

The credential is a read-only service credential, sent as a bearer token. It is never logged. The authority URL must be
https (plain http only for loopback). Failures go to an injected logger (`ReaderLog`, which `crew_logger.CrewLogger`
satisfies); the reader imports no logging package, so the app picks the project logger. The transport is injectable,
so tests use a fake with no network.

A slow answer never outlives a fresher one: each answer expires from the moment its request started, an older request
cannot replace a newer entry, and callers that ask the same question at once share one request.
"""

import asyncio
import time
from collections.abc import Callable, Collection
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Protocol
from urllib.parse import urlsplit

import httpx
from pydantic import ValidationError

from entitlements.models import Grant, GrantsResponse, Principal

GRANTS_PATH = "/entitlements/v1/grants"
MAX_DEADLINE_SECONDS = 3.0
DEFAULT_DEADLINE_SECONDS = MAX_DEADLINE_SECONDS
MAX_CACHE_SECONDS = 60.0
DEFAULT_MAX_ENTRIES = 1024
LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1"})


class InvalidPrincipalError(ValueError):
    """The caller passed a principal the contract forbids, such as an email as the subject."""


class InsecureAuthorityError(ValueError):
    """The authority URL is not https and not loopback, so the credential would cross the network in clear."""


class ReaderLog(Protocol):
    """The one logger method the reader uses. `crew_logger.CrewLogger.warning` has this shape."""

    async def warning(self, message: str, **fields: Any) -> None: ...


class Reason(StrEnum):
    GRANTED = "granted"
    NO_GRANT = "no_grant"
    AUTHORITY_ERROR = "authority_error"
    TIMEOUT = "timeout"
    BAD_RESPONSE = "bad_response"


DEFINITE = frozenset({Reason.GRANTED, Reason.NO_GRANT})

# Anything a transport can raise is a deny. Cancellation is a BaseException and is not swallowed.
TRANSPORT_ERRORS = (httpx.HTTPError, httpx.InvalidURL, httpx.CookieConflict, OSError, RuntimeError)


@dataclass(frozen=True)
class Decision:
    allowed: bool
    reason: Reason
    level: str | None = None
    cached: bool = False
    personal: bool = False


CacheKey = tuple[str, str, str, str]


@dataclass(frozen=True)
class CacheEntry:
    started_at: float
    expires_at: float
    decision: Decision


def _check_url(base_url: str) -> None:
    parts = urlsplit(base_url)
    if parts.scheme == "https" and parts.hostname:
        return
    if parts.scheme == "http" and parts.hostname in LOOPBACK_HOSTS:
        return
    raise InsecureAuthorityError("the authority URL must be https, or http on loopback only")


class EntitlementReader:
    def __init__(
        self,
        base_url: str,
        *,
        credential: str,
        transport: httpx.AsyncBaseTransport | None = None,
        deadline: float = DEFAULT_DEADLINE_SECONDS,
        cache_seconds: float = MAX_CACHE_SECONDS,
        max_entries: int = DEFAULT_MAX_ENTRIES,
        personal_kinds: Collection[str] = (),
        clock: Callable[[], float] = time.monotonic,
        log: ReaderLog | None = None,
    ) -> None:
        if not credential:
            raise ValueError("a read-only service credential is required")
        if deadline <= 0 or max_entries < 1:
            raise ValueError("deadline and max_entries must be positive")
        _check_url(base_url)
        self.deadline = min(deadline, MAX_DEADLINE_SECONDS)
        self.cache_seconds = min(max(cache_seconds, 0.0), MAX_CACHE_SECONDS)
        self.max_entries = max_entries
        self._personal_kinds = frozenset(personal_kinds)
        self._clock = clock
        self._log = log
        self._cache: dict[CacheKey, CacheEntry] = {}
        self._inflight: dict[CacheKey, asyncio.Task[Decision]] = {}
        self._client = httpx.AsyncClient(
            base_url=base_url,
            transport=transport,
            headers={"Authorization": f"Bearer {credential}"},
            timeout=self.deadline,
        )

    async def aclose(self) -> None:
        await self._client.aclose()

    def is_personal(self, kind: str) -> bool:
        return kind in self._personal_kinds

    async def decide(self, issuer: str, user_id: str, kind: str, resource: str) -> Decision:
        principal = self._principal(issuer, user_id)
        key = self._cache_key(principal, kind, resource)
        hit = self._cached(key)
        if hit is not None:
            return hit
        task = self._inflight.get(key)
        if task is None:
            task = asyncio.ensure_future(self._fetch(key, principal, kind, resource))
            self._inflight[key] = task
            task.add_done_callback(lambda done, k=key: self._forget(k, done))
        return await asyncio.shield(task)

    def _forget(self, key: CacheKey, task: asyncio.Task[Decision]) -> None:
        if self._inflight.get(key) is task:
            del self._inflight[key]

    async def _fetch(self, key: CacheKey, principal: Principal, kind: str, resource: str) -> Decision:
        personal = self.is_personal(kind)
        started_at = self._clock()
        decision = await self._ask(principal, kind, resource, personal)
        self._remember(key, decision, started_at)
        if decision.reason not in DEFINITE and self._log is not None:
            await self._log.warning(
                "entitlement check failed closed", reason=str(decision.reason), kind=kind, resource=resource
            )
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
        if self._clock() >= entry.expires_at:
            del self._cache[key]
            return None
        decision = entry.decision
        return Decision(decision.allowed, decision.reason, decision.level, cached=True, personal=decision.personal)

    def _remember(self, key: CacheKey, decision: Decision, started_at: float) -> None:
        """Store a definite answer, valid from when its request started, unless a newer request already answered."""
        if decision.reason not in DEFINITE or self.cache_seconds <= 0:
            return
        expires_at = started_at + self.cache_seconds
        if expires_at <= self._clock():
            return
        current = self._cache.get(key)
        if current is not None and current.started_at > started_at:
            return
        if key not in self._cache and len(self._cache) >= self.max_entries:
            self._make_room()
        self._cache[key] = CacheEntry(started_at, expires_at, decision)

    def _make_room(self) -> None:
        now = self._clock()
        for stale in [k for k, entry in self._cache.items() if now >= entry.expires_at]:
            del self._cache[stale]
        while len(self._cache) >= self.max_entries:
            del self._cache[next(iter(self._cache))]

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
        except TRANSPORT_ERRORS:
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
        """The one grant that allows: this person, this kind, this resource. No level or role stands in for it."""
        for grant in body.grants:
            same_person = (
                grant.principal.type == "person"
                and grant.principal.issuer == principal.issuer
                and grant.principal.subject == principal.subject
            )
            if same_person and grant.kind == kind and grant.resource == resource:
                return grant
        return None
