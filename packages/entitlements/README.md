# app-baseline-entitlements

Entitlement contract v1: what an app lets a person hold, how an owner edits it, and the test an app runs on
itself to prove it keeps the rules. This slice holds the schemas, the models and the authority conformance
harness. The reader client and its conformance test come next.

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

## Test

```
uv run pytest packages/entitlements
```
