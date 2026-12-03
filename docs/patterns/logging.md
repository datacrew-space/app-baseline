# Logging, with redaction

## Default

Library code logs through the shared logger, `crew-logger`, never `print()`. Secrets are hidden by the
name they are stored under. Pass a secret-bearing value as a named field, not inside the message text.

## Why

One record shape (timestamp, level, trace ids, app name) makes every service searchable the same way.
`crew-logger` hides values stored under credential-like names such as `api_key` or `Authorization` before any
handler sees them.

## How to use it

- Start with the [crew-logger README](https://github.com/datacrew-space/crew-logger#readme): "Quick start",
  "Decorators" (`log_call` wraps a function and writes one record) and "Secret hiding, and its limits".
- Log at request boundaries (routes, job entry points), not around every function.
- Add names of your own with `register_sensitive_names`; the defaults cannot be turned off.
- [`crew-redact`](https://github.com/datacrew-space/crew-redact#readme) is the shared package for hiding
  secrets by name, by shape (known key formats, JWTs, `Bearer` values) and, off by default, by entropy. Use it
  where text leaves the app by a route the logger does not cover, such as an error report or a screen.
- Its README lists what it misses ("Limits"); read that before trusting it.

## What redaction does not do

Per the crew-logger README: it never looks at what a value looks like, so a secret inside a message or in
exception text is written as is, and a value under an ordinary name (`note="<a token>"` ) is not hidden.

## When to depart

A different logger, or logging without redaction, needs an ADR in the app's repo.

## Gaps

- The scaffold does not use `crew-logger` yet.
- `crew-logger` does not list `crew-redact` as a dependency in its `pyproject.toml`; it carries its own
  name-based redaction. Shape matching comes only from `crew-redact`.
- The TypeScript sibling, `crew-logger-ts` (`ts/` in the crew-logger repository), has trace ids and no redaction
  (its README and the crew-logger README both say so), and is not published. `crew-redact` has no TypeScript package.
