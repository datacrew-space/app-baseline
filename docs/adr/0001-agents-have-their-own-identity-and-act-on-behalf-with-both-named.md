# 0001: Agents have their own identity, and acting for a person names both

Status: Accepted (2026-12-19)

## Question

One level above "which token does this agent use for that job": when software that makes its own decisions (an agent)
calls an app, whose identity does the app see, and what does the app record?

## Decision

1. **Every agent is a user.** It has its own immutable `user_id` and its own credential, minted for that user. An agent
   never holds a credential minted under a person's `user_id`.
2. **Autonomous work runs as the agent.** An agent embedded in a background process uses its own credential. Data it
   creates is attributed to it and owned by its scope.
3. **Work for a person runs as that person, with the agent named.** When a person asks an agent to run a job, or sets
   up a workflow for it, the app must see the person as the owner (so tenancy, permissions and revocation follow the
   person) and the agent as the actor that made the call (so attribution and audit name it). One token, both
   identities.
4. **The person's consent is the delegation.** An agent may act for a person only after that person asked it to, in
   that conversation or through a workflow they set up. The delegation is recorded with the work, and the person can
   revoke it without touching the agent's own credential.
5. **An app records both ids** on every write made under a delegation: the owner scope (the person) and the acting
   agent. An app that stores only one of them does not conform.

## Why

- A credential minted under a person's id makes the person and the agent indistinguishable in every log and every
  record. Revoking the agent revokes the person's token, and the reverse.
- Attribution matters when an agent is wrong. "The person did this" is false; "the agent did this for the person" is
  true and can be acted on.
- An agent that is a user can also work alone, which background agents need.

## Consequences

- Apps must store two ids on delegated writes, which changes schemas and audit views that keep only an owner.
- Agent users must be created, listed and revocable, and each needs its own credential lifecycle.
- A delegation record becomes part of the data model, and revoking it must stop the agent's access to that person's
  data without affecting its other work.
- Any credential already minted under a person's id for an agent breaks rules 1 and 5 and has to be replaced.

## What exists (checked 2026-12-18)

- `crew-auth` verifies two token shapes, a `dc_` `credential` and an `access_token` (`src/crew_auth/verify.py`). It has
  no agent-kit helper and no delegated-token exchange.
- One service already implements a delegated-token exchange: it accepts several subject types and issues a distinct
  token class that acts for the user. No shared library owns it yet.
- One site service can mint a token on behalf of another user, with a signed `minted_by` claim and a bounded lifetime,
  and a script mints tokens offline for a given audience and user id.

## Open: how an app verifies a delegation

Tracked in [#102](https://github.com/datacrew-space/app-baseline/issues/102). Not decided here, and needed before this
is more than a rule: how an app verifies a delegated token and reads both ids (a claim on the ordinary credential, or
an exchange for a delegated token), whether that belongs in a shared library, and where agent users are created and
listed.

**Provisional interim rule:** until #102 is decided, an app can follow rules 1 to 5 only by having the agent send its
own credential and the person's id as an explicit, recorded field, and by refusing the call unless the person has
delegated to that agent. How the app learns that a delegation exists is part of the open question. Replace this rule
with the decision from #102.

## Departures

An app that cannot meet rules 1 to 5 records why in its own repo's ADR, as `docs/patterns/auth.md` already requires
for any departure.

## Addendum (2026-12-18)

Settles the open question above (#102). The original Decision stands. Checked against the delegated-token exchange in
the knowledge service that issues delegated tokens, and against `crew-auth` at its current `main`.

### Decided

1. **A delegated token is an opaque token the issuer checks, not a signed claim set.** The existing exchange mints a
   random string with a distinct wire prefix (`dcd_`) and keeps its claims in a row at the issuer. It has no signing
   key, so no other app can verify it locally. This is kept, because revocation is then a row lookup and a person's
   revocation takes effect on the next call.
2. **Every app, including the issuer's own, verifies it the same way: by asking the issuer who it is.** The issuer's
   whoami call (`GET /api/v1/users/me`) returns the owner's `user_id`, the acting agent (`actor`) and the run
   (`agent_run_id`). One call gives an app both identities; there is no second lookup and no claim to parse.
3. **The owner is read as `user_id`, never as an email.** The existing token's `sub` is an email today. An app uses the
   whoami `user_id` and keys data on `(issuer, user_id)` as `docs/patterns/auth.md` already requires.
4. **A call with no `actor` is not a delegation.** An app that expects a delegated call refuses a whoami result with an
   empty `actor` instead of treating it as the person driving.
5. **Which token an app receives.** A person driving an app: the app forwards the person's own token and sees no actor.
   An agent acting for a person: the app receives a delegated token and records `owner = user_id`, `actor = actor`
   (rule 5). An agent working alone, or an app's own scheduled work: the agent's or app's own credential, owner is the
   agent or the app, no actor.
6. **The verification client belongs in `crew-auth`**, beside `verify_datacrew_token`, so no app writes its own. It
   returns one result carrying owner id, actor and run id.
7. **Interim rule narrowed, not retired.** The "send the agent's own credential and the person's id as a recorded
   field" rule above is replaced by points 1 to 6 for how identity is carried. Its consent requirement stays in force:
   until the issuer enforces that `actor` is a registered agent user the person delegated to, the delegating person's
   consent must be recorded before an agent acts for them, and the app refuses to act without it. Decision rule 4 is
   unenforced by the issuer until then.
8. **Refuse a `user_id` that is empty or looks like an email.** The issuer returns `user.id or user.email`, so the
   record key can fall back to an email when no identity id resolves. An app refuses such a result instead of keying
   data on it.

### Needs a change (not decided to exist yet)

- **`crew-auth`**: no delegated-token client or verification result exists. Tracked in
  [crew-auth#32](https://github.com/datacrew-space/crew-auth/issues/32), which extends the exchange/refresh/whoami client
  in [crew-auth#21](https://github.com/datacrew-space/crew-auth/issues/21). `docs/patterns/auth.md` says so under
  "Gaps" until it is released.
- **The issuer**: today `actor` is a free string the caller supplies at exchange. Rules 1 and 4 need the issuer to
  require that `actor` is a registered agent user and that the person delegated to it before it mints. Until then a
  delegated token proves who the issuer was told, not that the person consented (see point 7). Tracked in
  [app-baseline#109](https://github.com/datacrew-space/app-baseline/issues/109), which links to the issuer's repository.
- **Agent users**: where they are created and listed is still not decided here. It is part of the issuer change.

Landed: docs only. No code in this repository changes.

## Addendum (2026-12-18, attribution)

States the per-action attribution rule that the Decision and the first addendum leave implicit. The Decision and the
first addendum stand, except where narrowed by the "Clarifies and narrows the first addendum" section of this addendum
(first-addendum points 4 and 5, and rule 6 below); this adds to them and does not change how a token is verified.
Status is Accepted (2026-12-19), unchanged by this addendum.

### Decided

1. **Attribution is per action, not per token.** What an action is attributed to depends on why it happened, not on
   which credential happened to carry it.
2. **A person triggers it or is in the loop, and an agent carries it out: the agent acts on behalf of that person, and
   both are named.** That covers the person's own query, the sources retrieved to answer it, and accepting, refuting or
   adjusting a conclusion when the agent performs it. A person who performs an action directly, with their own token,
   is the first addendum's point 5 case: owner is the person and there is no actor.
3. **An agent does it on its own, inside the app: the agent acts on behalf of nobody, and no person is named as
   responsible.** That covers built-in workflow the person did not ask for, such as automatic summarization, knowledge
   extraction and the initial pass that draws conclusions.
4. **Every action carries a session.** A session is the unit of work the action belongs to, such as a hunt or a run.
   It is mandatory and is recorded on the action itself, not only in traces, so the session can be replayed and each
   step traced to who was responsible for it.
5. **Ownership is separate from responsibility.** The owner of a record comes from its container, the scope a person
   owns (for example their hunt), not from the actor. Automated output inside a person's hunt is owned by that person
   while the agent is the responsible actor. An agent acting entirely independently, outside any person's scope, owns
   what it creates.
6. **Which credential.** A person-triggered action carried out by an agent uses the delegated token (first addendum).
   An automated action done by an agent uses the agent's own credential plus the session id, never the app's own
   credential. The app's own credential is for work the app starts itself with no agent involved (a schedule, a
   webhook, a startup task); that work has owner the app and no actor. This narrows first-addendum point 5, as set out
   below.
7. **Libraries implement it; apps conform.** The shared library carries the actor, the on-behalf-of person, and the
   session, and apps do not re-implement the rule.

### Worked example

A person starts a research hunt and asks the agent to find sources on a topic. The session is that hunt.

| Step | Actor | On behalf of | Owner of the record | Credential |
|---|---|---|---|---|
| The person's query, and each source retrieved for it | agent | the person | the person (their hunt) | delegated token |
| Automatic summary and knowledge extraction of a retrieved source | agent | nobody | the person (their hunt) | agent's own credential + session id |
| The initial conclusions pass | agent | nobody | the person (their hunt) | agent's own credential + session id |
| The person accepts, refutes or adjusts a conclusion | agent | the person | the person (their hunt) | delegated token |
| The agent runs a scheduled job outside any person's hunt | agent | nobody | the agent | agent's own credential + session id |

Every row except the scheduled job carries the hunt's session id; the scheduled job's session is the job run.
Replaying the session lists each step and who was responsible for it. The initial conclusion and the person's later adjustment are separate actions with different attribution.

### Needs a change (not decided to exist yet)

- Libraries that issue and verify tokens need to carry an on-behalf-of person (possibly empty) and a session id beside
  the actor. Not tracked here yet; the verification client already tracked in the first addendum is the natural place.
- Apps' stored actions need a session field and an on-behalf-of field that can be empty. `docs/patterns/auth.md`
  records the rule until the library ships.

### Clarifies and narrows the first addendum

- **Mapping from whoami to actor and on-behalf-of.** With the agent's own credential, whoami returns the agent as
  `user_id` and an empty `actor`: the responsible actor is `user_id` and on-behalf-of is empty. With a delegated token,
  the responsible actor is whoami `actor` and on-behalf-of is whoami `user_id`. First addendum point 4 ("no `actor` is
  not a delegation") and point 5 ("no actor") speak of the `actor` field in the whoami response, not of who is
  responsible. An agent working alone is still the responsible actor.
- **This addendum narrows first-addendum point 5 in two ways.**
  - Credential: "an app's own scheduled work: the app's own credential" applies only when no agent is involved. When an
    agent does the work, including a scheduled job, it uses the agent's own credential plus the session id (rule 6).
    The app's own credential stays for work the app starts itself with no agent involved, owner the app, no actor.
  - Owner: "owner is the agent" applies only to what an agent creates outside any person's scope. Inside a person's
    scope, automated output made with the agent's own credential is owned by that person (rule 5 above).
  - `docs/patterns/auth.md` is updated to match.

### Open (the owner has not decided these)

- **What the session is.** Whether it is the existing `agent_run_id` (first addendum point 2) or a new field. A hunt is
  a broader unit than one run, so one session may span several runs.
- **How the agent's own credential gets write access to a scope a person owns.** Constraint, not a decision: the access
  must come from an explicit grant by the scope's owner or the system. A session id supplied by the caller must never
  decide who owns a record or whether the write is allowed.

Landed: docs only. No code in this repository changes.

## Addendum (2026-12-23, an agent steers by grant)

Settles the second open item of the attribution addendum: how an agent's own credential gets write access to a record a
person owns. The Decision and the earlier addenda stand. The first open item (what the session is) stays open.

### Decided

1. **A record has one owner and any number of editors.** The owner is the person the record is for. An editor may steer
   it: answer, decide, continue and finish. Only the owner deletes it or changes who has access.
2. **There are three ways to drive a record, and the owner is the same in all of them.**

   | Mode | Actor | On behalf of | What allows it |
   |---|---|---|---|
   | The person steers | the person | nobody | they own it, or are an editor |
   | An agent carries out the person's decision | the agent | the person | a delegated token (first addendum) |
   | An agent steers by its own judgement | the agent | nobody | the agent's own credential and an editor grant |

   The third mode is new here. It does not replace the second. A call made with the agent's own credential is never
   recorded as on behalf of a person because the caller says so.
3. **A grant names the agent's immutable `actor_id`,** never a scope, a display name or an email.
4. **A matching scope gives an agent nothing.** An agent's credential reaches a record only through a grant on that
   record. Otherwise every credential made under one id reaches every record of that id.
5. **An agent starts a record for a person only by presenting that person's token.** An agent's word, or a user id in
   the request, is never enough. The call that creates the record proves both identities: the agent's own credential
   says who acts, and the person's token says who owns. The server verifies both, sets the person as owner, keeps the
   agent as actor and gives the agent an editor grant on that one record, in one commit. A delegated token (first
   addendum) proves both in one token and is accepted in place of the pair once apps can verify it. The rule is the
   same through an API, an app page or a chat channel: work started for a person is started with that person's proof.
   - The person's token is used for that one call. It is never stored, logged or passed on, and steering does not use
     it: from then on the agent uses its own credential and its grant.
   - This narrows rule 1 of the Decision: an agent may present a person's token to start work for them. It still never
     uses one as its own identity. A delegated token is preferred, because a person's full token allows everything that
     person can do.
6. **An agent working for itself owns what it creates** and gets an editor grant on it the same way. No second token applies.
7. **Revocation takes effect on the agent's next call.** The owner removes the grant, which ends access to that record.
   Revoking the person's token stops the agent from starting anything new for them; it does not end grants already
   given, so an app lets an owner remove an agent from all their records at once. A turn of the app's own agent that is
   already running finishes: it is bound to one record and does not act as the revoked agent.
8. **An agent never gives, widens or restores access,** including its own.
9. **A grant never reaches further than its owner.** Where a record sits in something wider, such as a collection, the
   agent's access is capped by the owner's current role there. A person who loses that role loses it for their agents
   too.
10. **Two agents can work on one record.** One asks and another answers, for a person who owns the result. Each has its
    own grant and is named on its own actions. An agent that asks needs a grant role that cannot decide, so that no agent
    approves its own questions. That role is reserved here and is not specified yet.

### Where the code goes

Naming an owner separately from the actor belongs in the state library now: no app can do it alone
([domain-state#122](https://github.com/datacrew-space/domain-state/issues/122)). Grants and the two-token start begin in
the first app that needs them, in one module with no app-specific imports. They move to the state library when a second
app agrees to use them. An app whose grants only narrow a wider role is not yet that second app: here a grant gives
access where there was none.

### Consequences

- An agent credential minted under a person's id loses access to that person's records. Rule 1 of the Decision already
  forbids such credentials.
- An app where agents already get in by matching scope moves over on its own schedule. Its agents need a way to present
  the person's token, and its existing records need grants, before it stops accepting the scope match.
- A role is still fixed before a record is loaded, so this covers agents as editors. A person as editor of another
  person's record needs a role worked out per record, which the state library does not have.

Landed: docs only. No code in this repository changes.
