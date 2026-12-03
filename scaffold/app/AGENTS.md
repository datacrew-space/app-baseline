# AGENTS.md

This repository is an application. Read this file and the README before you change anything.

# scaffold:begin:node
## Layout

- `packages/pages` is the page package: React components and a typed `pages` export, built with `tsc`. It uses
  `@datacrew-space/ui-kit` only, passes no class, style or colour, and links through the kit's `LinkProvider`.
- `web` is the Next.js app (App Router) that renders the pages package and runs alone.
- `tokens.json` holds the design tokens. `web/app/tokens.css` is generated from it with `npm run tokens`; commit
  both. `npm run tokens:check` (run by lint, test and build) fails when the generated file is stale.
- `vendor/` holds packages from app-baseline, depended on as `file:vendor/<name>`. Do not edit them here;
  `vendor/README.md` says how to refresh them.

## Rules

- A look comes from `tokens.json`. Add no colour, font, size, `className` or `style` to `packages/pages`;
  `npm run lint` fails on them. The style lint covers `packages/pages` and `web/app/globals.css` only; it does not
  read the host files in `web/app/*.tsx`, so keep a look out of them by hand.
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
