# Folder structure

## Default

Start from the scaffold: [`scaffold/app/`](../../scaffold/app/README.md), copied once with
`scripts/instantiate_scaffold.py`. Its layout:

| Path | Holds |
|---|---|
| `packages/pages` | the pages, as a React package a host can mount |
| `web` | the Next.js app that runs it alone |
| `host` | a second Next.js app that mounts the pages, to prove a host can |
| `tokens.json` | the design tokens; `web/app/tokens.css` is generated from it |
| `checks` | real-browser checks that run on both apps |
| `vendor` | packages from this repository, copied in at instantiation |
| `.github/workflows`, `.agents/agents` | CI callers and the dispatcher's agent prompt |

## Why

Pages live in a package, so the same code runs alone and mounted. A look comes from tokens, so changing it
touches one file. CI is the same callers everywhere, and `scripts/ci_conformance.py` checks them.

## How to use it

Follow the scaffold's own `AGENTS.md` and README; they carry the rules (no class or colour in
`packages/pages`, run lint, test, build and check before pushing). Packages in `packages/` here
(`design-tooling`, `ui-kit`, `browser-checks`) have their own READMEs.

## When to depart

A different layout needs an ADR in the app's repo. Keep the pages-as-a-package split if the app should still
be mountable.

## Gaps

- No Python layout is defined. The scaffold's Python variant is a note, not a project.
