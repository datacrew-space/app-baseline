# Stack

## Default

- Front end: Next.js (App Router) with Tailwind, React 19.
- Python, where an app has any: 3.13 or newer, managed with uv.
- Looks come from design tokens, not from hand-written styles (see [folder-structure.md](folder-structure.md)).

## Why

One stack means an agent or a person can move between apps without relearning. The 3.13 floor matches the
shared Python packages: `crew-auth`, `crew-logger` and `crew-redact` each require 3.13 or newer in their
READMEs.

## How to use it

- The Node variant of [`scaffold/app/`](../../scaffold/app/README.md) is a Next.js 16 app with Tailwind 4. Its
  `web/` and `host/` apps both depend on `tailwindcss` and import it in `globals.css`.
- The Python variant of the scaffold is only a note: it has no Python project yet. Run `uv init`, and keep
  `requires-python = ">=3.13"`.
- The scaffold's pages package uses no Tailwind classes; only the kit's stylesheet styles them. Tailwind is
  there for the app's own shell, and a host that does not use it can still mount the pages (see the scaffold README).

## When to depart

A different front end framework, a lower Python floor, or dropping Tailwind each needs an ADR in the app's repo
(see [README.md](README.md#departing-from-a-default)).

## Gaps

- The scaffold has no Python code, so the Python default is a rule only.
