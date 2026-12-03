# Standalone and embeddable

## Default

An app runs alone, and can also be mounted inside a host app. Its pages are a package; the app's own Next.js
project only renders them.

## Why

A small app is easier to build and test alone, and a host can later mount it without a rewrite.

## How to use it

- The scaffold README section "Mounting the pages in another Next.js app" lists exactly what a host needs:
  the dependencies, a route folder, the tokens import, the kit stylesheet, and a link wrapper that adds the
  mount prefix with `withPrefix` (from `@app/pages/prefix`).
- Keep links root-relative so the wrapper can prefix them. Name package routes so they do not start with a
  host's mount prefix (the README gives the reason).
- The browser checks run on `web` (alone) and `host` (mounted at `/app`), so both modes stay tested.
- The mount is a route folder, not `basePath`, so the host keeps its other routes.

## When to depart

An app that cannot be mounted (for example it needs the whole origin) says so in an ADR in its repo.

## Gaps

- The scaffold proves mounting in a Next.js host only. It does not cover embedding by iframe or sharing a
  sign-in session with a host; no package here does.
- A host outside the scaffold's workspace needs a `turbopack.root` setting; the scaffold README documents it.
