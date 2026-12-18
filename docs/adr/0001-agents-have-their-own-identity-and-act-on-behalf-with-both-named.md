# 0001: Agents have their own identity, and acting for a person names both

Status: Proposed (2026-12-18)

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
