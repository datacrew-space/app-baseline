# App

# scaffold:begin:node
A Next.js 16 app with Tailwind 4 whose page lives in a React package, styled only by design tokens.

## Run it

```
npm ci
npm run lint     # tokens guard, ESLint, TypeScript, and the design lint on packages/pages
npm test         # vitest
npm run build    # the pages package, then next build for web and for host
npm run check    # real-Chrome checks on web and on host (the pages mounted at /app), screenshots in screenshots/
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
| `host` | a second Next.js app that mounts the pages at `/app`, to prove a host can |
| `checks` | the browser checks `npm run check` runs, on both apps |
| `vendor` | packages from app-baseline; see `vendor/README.md` |

## Mounting the pages in another Next.js app

`host/` is a working example: its `/` is its own page and `/app` renders `StarterPage`. The mount is a route folder
(`host/app/app/`), not `basePath`, so the host keeps its other routes. A host needs exactly:

1. The dependency `@app/pages` (and `@datacrew-space/ui-kit`, which the pages need at run time).
2. The tokens: `@import` the generated `tokens.css` in its global stylesheet (`host` imports `web/app/tokens.css`, so
   there is one generated file).
3. The kit's stylesheet: `@import "@datacrew-space/ui-kit/components.css"`.
4. A link wrapper in a `"use client"` file, around the mounted routes only (`host/app/app/layout.tsx`): a
   `LinkProvider` whose link component passes `href` through `withPrefix("/app", href)` from `@app/pages`. It prefixes
   the package's root-relative links and leaves external, hash, `mailto:`, `//host` and already prefixed links alone.
   Without it the home link goes to the host's `/`, and the `links-stay-in-app` check fails on the mounted target.
5. Tailwind source: nothing. The pages carry no utility classes; only the kit's stylesheet styles them.
# scaffold:end:node
# scaffold:begin:python
Python 3.13 with uv sits next to it. There is no Python project yet: run `uv init` to create one before you add code.
# scaffold:end:python
