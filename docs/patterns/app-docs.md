# The app serves its own docs

## Default

Every app with an HTTP API serves its own usage docs from its own base URL, so an agent pointed at that URL can
find out how to use it, wherever it is hosted:

- `/docs` and `/openapi.json`: FastAPI's Swagger page and OpenAPI document, left on (not set to `None`).
- `/llms.txt`: a short plain-text file, served without sign-in.

## Why

A usage skill copied into a host repo ties the app to that host. When the app describes itself, moving servers
changes nothing for the agent.

## How to use it

`/llms.txt` holds, in a few lines:

- what the app is, in a sentence;
- the relative paths `/openapi.json` and `/docs`;
- how to authenticate: the scheme only (for example "send a bearer token in `Authorization`") and where a caller
  gets one, as a pointer to the app's auth doc.

It holds no token, key, host name or customer name. Auth for the three paths is the app's decision: a deployment
that requires sign-in for the API still serves `/llms.txt` openly, and says in it how `/docs` and `/openapi.json`
are reached.

## When to depart

Hiding `/docs` or `/openapi.json` needs an ADR in the app's repo (see [README.md](README.md#departing-from-a-default)).
`/llms.txt` stays.

## Gaps

- The scaffold has no Python app yet (see [stack.md](stack.md)), so it serves none of the three paths and has no
  test that fetches them.
