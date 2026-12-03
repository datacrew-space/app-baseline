# AGENTS.md

This repository is an application. Read this file and the README before you change anything.

## Agent skills

### Issue tracker

Issues and specs are GitHub issues, used through the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels. `sh docs/agents/ensure-triage-labels.sh` creates the ones the repository lacks. See
`docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the root. See `docs/agents/domain.md`.

# scaffold:begin:node
## Layout

- `packages/pages` is the page package: React components and a typed `pages` export, built with `tsc`. It uses
  `@datacrew-space/ui-kit` only, passes no class, style or colour, and links through the kit's `LinkProvider`.
- `web` is the Next.js app (App Router) that renders the pages package and runs alone.
- `host` is a second Next.js app that mounts the pages at `/app` by route folder (not `basePath`), with the link
  wrapper on that part only. It imports `web/app/tokens.css`; do not generate a second tokens file. The README's
  "Mounting the pages in another Next.js app" lists what a host needs.
- `tokens.json` holds the design tokens. `web/app/tokens.css` is generated from it with `npm run tokens`; commit
  both. `npm run tokens:check` (run by lint, test and build) fails when the generated file is stale.
- `vendor/` holds packages from app-baseline, depended on as `file:vendor/<name>`. Do not edit them here;
  `vendor/README.md` says how to refresh them.

## Rules

- A look comes from `tokens.json`. Add no colour, font, size, `className` or `style` to `packages/pages`;
  `npm run lint` fails on them. The style lint covers `packages/pages` and `web/app/globals.css` only; it does not
  read the files in `web/app/*.tsx` or `host/app`, so keep a look out of them by hand.
- The browser checks run unchanged on `web` (standalone) and `host` (mounted at `/app`). Keep a link in the pages
  root-relative (`routes`) so the host's wrapper can prefix it.
- Run `npm run lint`, `npm test`, `npm run build` and `npm run check` before you push. `check` needs Chrome (or
  `CHROME_PATH`) and a finished `npm run build`.
- Pin every `uses:` and every `tooling-ref` in `.github/workflows` to one commit of `datacrew-space/ci-workflows`
  and bump them together.
- Keep line endings LF. Never skip hooks.
# scaffold:end:node
# scaffold:begin:python
## Python

- Python 3.13 with uv. Raise specific exceptions and log through the project logger.
# scaffold:end:python
