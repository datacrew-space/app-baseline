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

## Credentials: whose, where, and how they get in

The rule: **every action is attributable to a person, an agent acting independently, or the app itself.** Ownership and actor
are recorded separately.

| Situation | Credential the app sees | Owner recorded | Actor recorded |
|---|---|---|---|
| A person drives the app | The person's own token, forwarded | The person | none |
| An agent acts for a person | A delegated token | The person | The agent |
| An agent works alone | The agent's own credential | The agent outside any person's scope; the scope's person inside one | The agent (whoami `user_id`), on behalf of nobody |
| The app starts work itself, no agent involved | The app's own credential | The app | none |

- **Forward the caller's token.** When a person drives the app, pass their token on to every service the app calls.
  The service that owns the data authorizes once, at that service. Do not add per-app write checks, and do not
  swap in the app's own credential to "make it work".
- **The app's own credential is only for work the app starts itself with no agent involved** (a schedule, a webhook,
  a startup task). When an agent does that work, it uses the agent's own credential plus a session id, not the app's
  own credential (this narrows ADR 0001 first-addendum point 5, "an app's own scheduled work"). The app's own
  credential is never used to do something a person asked for.
- **An agent never holds a credential minted under a person's id.** Each agent is a user with its own credential
  (ADR 0001, rule 1).
- **Where they live.** Both the app's credential and an agent's credential are kept in the deployment's secret
  store and injected into the process environment at start. They are never in the repository, an image, a log, or a
  prompt. Read them through the app's settings object, not by scanning the environment in modules. Name each
  credential for the identity it belongs to, so rotating or revoking one does not touch another.
- **Fail at start.** If a required credential cannot be fetched, the process exits with a clear error. It does not
  start half-configured.

## Agents

An agent is a user with its own credential, and work done for a person names both. The mechanism is decided in the
[Addendum (2026-12-18) of ADR 0001](../adr/0001-agents-have-their-own-identity-and-act-on-behalf-with-both-named.md#addendum-2026-12-18).

How an app reads both identities:

1. A delegated token is opaque; only its issuer can check it. Do not try to decode it.
2. Ask the issuer who it is (the whoami call). One response carries the owner's `user_id`, the acting agent
   (`actor`) and the run (`agent_run_id`).
3. Use `user_id` as the owner and key data on `(issuer, user_id)`. Never use an email.
4. Refuse the call if you expect a delegation and `actor` is empty.
   Refuse a `user_id` that is empty or looks like an email: the issuer returns `user.id or user.email`, so it can
   fall back to an email. Never key data on it.
   Until the issuer checks consent (see Gaps), record the delegating person's consent before an agent acts for them.
5. On every write made under a delegation, store the owner and the actor.

The code that owns this is [`crew-auth`](https://github.com/datacrew-space/crew-auth#readme) (see
[libraries.md](libraries.md)). Its delegated-token client does not exist yet; see Gaps.

## Attribution per action

Attribution is per action, not per token (ADR 0001,
[attribution addendum](../adr/0001-agents-have-their-own-identity-and-act-on-behalf-with-both-named.md#addendum-2026-12-18-attribution)).

| The action | Actor | On behalf of | Credential |
|---|---|---|---|
| A person triggers it or is in the loop, and the agent carries it out (their query, sources retrieved for it, accepting, refuting or adjusting a conclusion) | the agent | the person | delegated token |
| An agent does it on its own, inside the app (automatic summarization, knowledge extraction, the initial conclusions pass) | the agent | nobody | the agent's own credential + session id |

- **Every action carries a session**, the unit of work it belongs to (a hunt, a run). It is mandatory and stored on
  the action itself, not only in traces, so the session can be replayed and each step traced to who was responsible.
- **Owner is not actor.** The owner of a record comes from its container (the scope a person owns), so automated
  output inside a person's hunt is owned by that person while the agent is the responsible actor. An agent working
  entirely outside any person's scope owns what it creates.
- **Reading the actor from whoami.** With the agent's own credential, the actor is whoami `user_id` and on-behalf-of is
  empty. With a delegated token, the actor is whoami `actor` and on-behalf-of is whoami `user_id`.
- **A person acting directly** with their own token is the "A person drives the app" row above: owner the person, no
  actor.
- **A scheduled job outside any hunt** has the job run as its session.
- **Libraries implement it, apps conform.** Do not re-implement the rule in an app.

## When to depart

Another sign-in provider, or keying on email, needs an ADR in the app's repo. Email as the key is not
accepted as a departure.

## Gaps

- `crew-auth` has no delegated-token client or verification result yet. It is tracked in
  [crew-auth#32](https://github.com/datacrew-space/crew-auth/issues/32) (extends
  [crew-auth#21](https://github.com/datacrew-space/crew-auth/issues/21)). Until it ships, an app that needs it
  writes a thin call to the issuer's whoami, and replaces it with the library when released.
- The issuer does not yet check that `actor` is a registered agent user the person delegated to (ADR 0001 addendum),
  tracked in [app-baseline#109](https://github.com/datacrew-space/app-baseline/issues/109), which links to the issuer's repository. Until then, record the person's consent yourself.
- Open, not decided: whether the session is the existing `agent_run_id` or a new field (a hunt is broader than one
  run).
- How an agent gets access to a record a person owns is decided (ADR 0001, addendum of 2026-12-23): it starts one by
  presenting the person's token beside its own credential, and steers it with its own credential and an editor grant on
  that record. No shared library implements this yet; naming the owner separately from the actor is
  [domain-state#122](https://github.com/datacrew-space/domain-state/issues/122).
- The scaffold does not use `crew-auth` yet.
- `crew-auth` is Python only. There is no Next.js client in the package, so a Next.js front end gets its
  token from the sign-in flow and sends it to a Python service that verifies it. Verifying inside Next.js is
  not covered by any package here.
- Permissions: `crew-auth` checks token scopes (`required_scope`). It does not define an app's own roles.
