# 0001: Agents have their own identity, and acting for a person names both

Status: Proposed (2026-12-18)

## Question

One level above "which token does Spock use for Pattern Hunter": when software that makes its own decisions (an agent)
calls an app, whose identity does the app see, and what does the app record?

## Decision

1. **Every agent is a user.** It has its own immutable `user_id` and its own `dc_` credential, minted for that user.
   An agent never holds a credential minted under a person's `user_id`.
2. **Autonomous work runs as the agent.** A librarian embedded in a knowledge-extraction process uses her own
   credential. Data she creates is attributed to her and owned by her scope.
3. **Work for a person runs as that person, with the agent named.** When Jae asks Spock to run a hunt, or sets up a
   workflow for the librarian, the app must see Jae as the owner (so tenancy, permissions and revocation follow Jae)
   and the agent as the actor that made the call (so attribution and audit name her). One token, both identities.
4. **The person's consent is the delegation.** An agent may act for a person only after that person asked it to, in
   that conversation or through a workflow they set up. The delegation is recorded with the work, and the person can
   revoke it without touching the agent's own credential.
5. **An app records both ids** on every write made under a delegation: the owner scope (the person) and the acting
   agent. An app that stores only one of them does not conform.

## Why

- A credential minted under a person's id makes the person and the agent indistinguishable in every log and every
  record. Revoking the agent revokes the person's token, and the reverse.
- Attribution matters when an agent is wrong. "Jae did this" is false; "Spock did this for Jae" is true and can be
  acted on.
- An agent that is a user can also work alone, which the librarian needs.

## What exists and what does not (checked 2026-12-18)

- `crew-auth` already carries a `credential` token type that apps map to an agent (`agent_kit` sets `Identity.agent`),
  and a delegated-token exchange against mdrag (`POST /api/v1/apps/token`, subject types `dc_token`, `wiki_assertion`
  and `delegated_token`, issuing `dcd_` tokens "that act for the user").
- `datacrew-site` can mint on behalf of another user (`onBehalfOf`, signed `minted_by` claim, bounded lifetime), and
  `scripts/mint-service-token.mjs` mints offline with `--aud` and `--user-id`.
- Not decided here, and needed before this is more than a rule: how an app other than mdrag verifies a delegated token
  and reads both ids, whether that is a claim on a `dc_` token or the `dcd_` exchange, and where agent users are
  created and listed. Until then an app can follow rules 1 to 5 only by having the agent send its own credential and
  the person's id as an explicit, recorded field, which the app must refuse unless the person has delegated to that
  agent.

## Stopgap in use

Spock's Pattern Hunter credential was minted under Jae's own `user_id` on 2026-12-18 so the first hunt could run. It
breaks rules 1 and 5. Replace it with an agent user's credential and a recorded delegation when the mechanism above
is decided.

## Departures

An app that cannot meet rules 1 to 5 records why in its own repo's ADR, as `docs/patterns/auth.md` already requires
for any departure.
