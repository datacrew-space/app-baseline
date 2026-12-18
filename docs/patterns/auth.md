# Auth

## Default

Verify sign-in tokens with the shared `crew-auth` package. An app identifies a user by a stable id, never by
email. Key stored data on `(issuer, user_id)`.

## Why

An email address can change or be reused, so it is not an identity. `crew-auth` states the same rule: it
refuses an access token whose `sub` is blank or an email unless the issuer entry opts in, and its
`user_id` is documented as not namespaced by issuer (see "Trusting other issuers" in its README).

## How to use it

- Read the [crew-auth README](https://github.com/datacrew-space/crew-auth#readme) and
  [`verify.py`](https://github.com/datacrew-space/crew-auth/blob/main/src/crew_auth/verify.py). Its one
  entry point for a single issuer is `verify_datacrew_token`; `Verifier` with `IssuerConfig` handles several.
- It is synchronous and framework-agnostic. Wrap it in your own middleware and, from an async handler, call it
  with `asyncio.to_thread`.
- Use `claims.user_id`. Check `claims.user_id_immutable` before relying on it as a permanent key.
- `TokenInvalidError` is an ordinary 401; `TrustStoreUnavailableError` means the key set could not be fetched.
- Install from Git until a release index is announced (README, "Install").

## Agents

An agent is a user with its own credential, and work done for a person names both. See
[ADR 0001](../adr/0001-agents-have-their-own-identity-and-act-on-behalf-with-both-named.md).

## When to depart

Another sign-in provider, or keying on email, needs an ADR in the app's repo. Email as the key is not
accepted as a departure.

## Gaps

- The scaffold does not use `crew-auth` yet.
- `crew-auth` is Python only. There is no Next.js client in the package, so a Next.js front end gets its
  token from the sign-in flow and sends it to a Python service that verifies it. Verifying inside Next.js is
  not covered by any package here.
- Permissions: `crew-auth` checks token scopes (`required_scope`). It does not define an app's own roles.
