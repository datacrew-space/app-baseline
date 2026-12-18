---
name: read-an-app
description: Learn how to call an app built on app-baseline from its own base URL, with no per-app skill installed. Use when you are given an app's base URL and need to make a first successful API call, or when asked how to use such an app. Reads /llms.txt, then /openapi.json and /docs.
---

# Read an app

An app built on app-baseline describes itself at its own base URL (see
[app-docs](../../docs/patterns/app-docs.md)). Learn it from there, not from a skill copied into a host repo.

## Inputs

- **Base URL** of the app, for example `https://app.example`. Ask for it if you were not given one. Guess no host.
- **Credential**, if the app needs one. Do not ask for it yet: step 3 tells you what the app wants. Never paste a
  credential into a file, a ticket or a log.

## Steps

1. **Read `GET {base}/llms.txt`.** It needs no sign-in. It says what the app is, names `/openapi.json` and `/docs`,
   and names the authentication scheme and where a caller gets a credential.
2. **Read `GET {base}/openapi.json`, then `/docs` if you need prose.** The OpenAPI document lists paths, parameters,
   request bodies and responses. Pick the one call that answers your task, preferably a read. If `/llms.txt` says
   these two need sign-in, do step 3 first.
3. **Apply the credential rules the app states.** Use the scheme named in `/llms.txt` and no other. A bearer token
   goes in `Authorization: Bearer ...`. Take the token from where the app says a caller gets one. The shared token
   standard (#102) is not written yet, so the rules come from the app's `/llms.txt` and the
   [patterns](../../docs/patterns/README.md): [auth](../../docs/patterns/auth.md) for identity, and
   [ADR 0001](../../docs/adr/0001-agents-have-their-own-identity-and-act-on-behalf-with-both-named.md) for agents,
   which use their own credential. Invent no mechanism: if the docs name no way to get a credential, stop and ask
   the owner.
4. **Make the first call** with that credential. A `401` means the credential is missing or wrong, and a `403`
   means it lacks permission. Report either to the owner. Do not try another scheme.
5. **Report what you learned**: the base URL, the call you made, its status, and any gap below.

## If `/llms.txt` is missing

A `404`, an HTML page or a redirect to a sign-in page is not an `/llms.txt`. Fall back to `GET {base}/openapi.json`
and `/docs`, and work out the scheme from the document's `securitySchemes`. Say in your report that the app breaks
the [app-docs](../../docs/patterns/app-docs.md) pattern, naming the base URL, so the owner can file it. If
`/openapi.json` is missing too, stop and ask the owner for the app's docs.

## Rules

- Read first, write later: make no change to the app's data until a read call has succeeded.
- Do not depend on a per-app caller skill. If one is installed it is an extra, and `/llms.txt` wins when they differ.
- Name no client, product, person or host in what you write down.
