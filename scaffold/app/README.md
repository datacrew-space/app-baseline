# App

# scaffold:begin:node
A Next.js 16 app with Tailwind 4 whose page lives in a React package, styled only by design tokens.

## Run it

```
npm ci
npm run lint     # tokens guard, ESLint, TypeScript, and the design lint on packages/pages
npm test         # vitest
npm run build    # the pages package, then next build
npm run check    # real-Chrome checks against `next start`, with screenshots in screenshots/
npm run dev --workspace web   # develop at http://localhost:3000
```

Node 22.12 or later, and Chrome (or `CHROME_PATH`) for `npm run check`.

## Change the look

Edit the values in `tokens.json` (keep the token names), run `npm run tokens`, and commit both
`tokens.json` and `web/app/tokens.css`. No component changes.

## Where things are

| Path | Holds |
|---|---|
| `packages/pages` | the page, as a package a host Next.js app can mount under a path prefix |
| `web` | the Next.js app that runs it alone |
| `checks` | the browser checks `npm run check` runs |
| `vendor` | packages from app-baseline; see `vendor/README.md` |
# scaffold:end:node
# scaffold:begin:python
Python 3.13 with uv sits next to it. There is no Python project yet: run `uv init` to create one before you add code.
# scaffold:end:python
