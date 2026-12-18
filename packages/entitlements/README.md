# app-baseline-entitlements

Entitlement contract v1: what an app lets a person hold, how an owner edits it, and the test an app runs on
itself to prove it keeps the rules. This slice holds the schemas, the models and the authority conformance
harness, and the reader: a client for a service that holds no grants and only asks "does this person hold this
resource?", with its own conformance harness.

## Contract

Served only when advertising is on. With it off, every route below is a 404 and the platform audience is
trusted nowhere.

```text
GET    /entitlements/v1/manifest      what can be granted here
GET    /entitlements/v1/grants        what one principal has, and its revision (?issuer=&subject=)
GET    /entitlements/v1/principals    who this app knows
PUT    /entitlements/v1/grants        give or change one grant (If-Match)
DELETE /entitlements/v1/grants        remove one grant (If-Match)
```

- A principal is `{issuer, subject, type}` with type `person` or `agent`. A subject that looks like an email, or
  any `email` field anywhere, is invalid.
- `If-Match` carries the principal's revision as a quoted number (`"3"`). A stale one is 412, a missing one is 428.
- PUT and DELETE take a grant as the body. DELETE removes by principal, kind and resource. Agents are refused (403)
  and may only hold non-write levels. The app's own owner role decides who may edit; everything else is denied.
- A manifest kind may set `personal: true`: no admin or owner bypass, only an explicit grant allows it.
- Reading grants (`GET`) is for the principal themself, the owner, the platform audience and a read-only reader credential. A reader credential is refused on PUT and DELETE.
- A `personal` kind has no owner or admin bypass: an owner with no explicit grant gets nothing, and `GET grants` lists no implied grant.
- Entry modes are `app`, `signin` and `public`. Contract version is the string `"1"`.

## Contents

| Path | What |
|---|---|
| `src/entitlements/schemas/*.json` | JSON Schemas, draft 2020-12 |
| `src/entitlements/examples/{good,bad}/` | Fixtures: every good one validates, every bad one fails |
| `src/entitlements/models.py` | Pydantic models; `tests/test_models.py` fails if they drift from the schemas |
| `src/entitlements/conformance.py` | The harness: `CHECKS`, `run_conformance`, `assert_conforms` |
| `src/entitlements/fake_app.py` | In-memory reference app that passes, with named flaws that each fail one check |
| `src/entitlements/reader.py` | `EntitlementReader`: the async, fail-closed, read-only client |
| `src/entitlements/reader_conformance.py` | Reader harness: `READER_CHECKS`, `run_reader_conformance`, `assert_reader_conforms` |
| `src/entitlements/fake_reader.py` | Reference authority and adapter, with named flaws that each fail one reader check |

## Run the conformance checks on your app

Write an adapter that satisfies `AuthorityUnderTest` (send a request, mint a test token, seed an owner and grants,
read stored grants and Events back, change an email), then:

```python
import pytest
from entitlements.conformance import CHECKS

@pytest.mark.parametrize("name", sorted(CHECKS))
def test_conforms(name):
    CHECKS[name](make_adapter)
```

Each check builds its own fresh app from the factory. `entitlements.fake_app.FakeApp` is a worked adapter.

## Read grants from a service that holds none

```python
from entitlements.reader import EntitlementReader

reader = EntitlementReader(
    "https://authority.example.test",
    credential=read_only_credential,  # fetched from your secret store, never logged
    personal_kinds={"model"},         # manifest kinds marked personal
    log=project_logger,               # optional: anything with `async warning(message, **fields)`, e.g. CrewLogger
)
decision = await reader.decide(issuer, user_id, "model", "alpha")  # issuer and user id from the verified token
if not decision.allowed:
    ...  # decision.reason is granted, no_grant, authority_error, timeout or bad_response
```

- It sends the issuer and user id only. A user id that looks like an email raises `InvalidPrincipalError`; the email
  is in no request, cache key or log line.
- The authority URL must be https (plain http only on loopback). The deadline is at most 3 s. The cache holds at most
  `max_entries` answers. Concurrent calls for one key share one request, and an answer expires from when its request
  started.
- It allows only on an explicit grant for that person (a grant to an agent never counts), that kind and that resource in a 200, valid response.
  Everything else is a deny with a named reason; it never raises for what the authority does. Default deadline 3 s.
- A definite answer (granted or no grant) is cached up to 60 s (the hard cap), per issuer, user id, kind and
  resource. An error or timeout is never cached. Inject `clock` and `transport` in tests.
- There is no role or level bypass for any kind, so a `personal` resource is allowed only by a grant to that person.
- Credential rule: give the reader a service credential that can read grants and nothing else. The reader has no
  PUT or DELETE method, but only the authority can refuse a credential that is too strong.

Prove your own reader wrapper the same way as an authority: write a `ReaderUnderTest` adapter
(see `entitlements.fake_reader`) and run `READER_CHECKS`.

## Test

```
uv run pytest packages/entitlements
```
