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

1. The dependencies `@app/pages` and `@datacrew-space/ui-kit` (the pages need the kit at run time). Nothing is
   published, so see "A host that is not in this workspace" below for how it gets them.
2. The route file `app/<prefix>/page.tsx`, rendering `StarterPage` (`host/app/app/page.tsx` for the prefix `/app`). The
   folder name and the string given to `withPrefix` must be the same: a prefix `/tools` is the folder `app/tools/`, and
   a prefix of two segments, `/a/b`, is `app/a/b/`. If they differ, the package's links lead to a path that has no page.
3. The tokens: `@import` the generated `tokens.css` in its global stylesheet (`host` imports `web/app/tokens.css`, so
   there is one generated file).
4. The kit's stylesheet: `@import "@datacrew-space/ui-kit/components.css"`.
5. A link wrapper in a `"use client"` file, around the mounted routes only (`host/app/app/layout.tsx`): a
   `LinkProvider` whose link component passes `href` through `withPrefix("/app", href)`. Import `withPrefix` from
   `@app/pages/prefix`, not from `@app/pages`: the package root also exports the page components, and a client file
   that imports the root pulls them into the browser bundle. `withPrefix` prefixes the package's root-relative links and
   leaves external, hash, `mailto:`, `//host` and already prefixed links alone. Without the wrapper the home link goes
   to the host's `/`, and the `links-stay-in-app` check fails on the mounted target.
6. Tailwind: not needed. The pages carry no utility classes; only the kit's stylesheet styles them. Observed: a new
   app from `create-next-app` with `--no-tailwind` (Next.js 16.5, Turbopack), given steps 1 to 5, built, served
   `/app` styled by the tokens and passed all three browser checks, with no `tailwindcss` dependency, no PostCSS
   config and a plain-CSS `globals.css` holding the two `@import` lines. A host that already uses Tailwind keeps it, as
   `host/` does.

`withPrefix(prefix, href)` limits:

- The prefix is one or more `/segment` parts. `""`, `/`, `app`, `/app/`, `//x`, `/a//b`, `.` or `..` segments, and a prefix
  with `?`, `#`, a backslash or a space throw `InvalidPrefixError`.
- It is idempotent: a link that already starts with the prefix (as a whole segment) is returned unchanged, so a link
  wrapped twice is not prefixed twice. The price is that a package route that itself starts with the mount prefix
  (`/tools/x` mounted at `/tools`) is taken for an already prefixed link and is not moved to `/tools/tools/x`. Name package
  routes so that they do not start with the prefix of any host. `/application` under `/app` is fine.
- It takes strings. The kit hands its link component string hrefs only, so there is no `{ pathname }` form to handle.

### A host that is not in this workspace

The simplest way is to make the host part of this workspace: put its folder in the repository, add it to `workspaces`
in the root `package.json`, add `"@app/pages": "*"` and `"@datacrew-space/ui-kit": "file:../vendor/ui-kit"` to the
host's `package.json` and run `npm install` at the root. The host resolves both packages from the workspace's
`node_modules`, and `next build` in the host needs no further setting. Observed: a `create-next-app` app added this way
(steps 1 to 5, `@import "../../web/app/tokens.css"`) built, and the browser checks passed on its `/app`.

A host in its own repository or folder can depend on the packages with `file:` links to this instance
(`"@app/pages": "file:../app/packages/pages"`, `"@datacrew-space/ui-kit": "file:../app/vendor/ui-kit"`), after
`npm run build:pages` here, so that `packages/pages/dist` exists. Turbopack, by default, resolves only inside the folder
that holds the host's lockfile, and the build fails with `Can't resolve '@app/pages'`. Set `turbopack.root` in the
host's `next.config` to a folder that contains both (their common parent):

```ts
import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  turbopack: { root: path.join(import.meta.dirname, "..") }, // the parent of the host and of this instance
};
export default nextConfig;
```

Observed: with that setting the same host built and passed the browser checks; without it the build failed as
described. Copy `tokens.css` into the host (or `@import` it by its relative path) since the host has no `web/`.

`npm test` also builds two broken copies of `host` and runs the checks on them: with no link wrapper the
`links-stay-in-app` check must fail, and with no tokens import the `tokens-restyle` check must fail
(`test/host-negatives.test.mjs`, about ten seconds).
# scaffold:end:node
# scaffold:begin:python
Python 3.13 with uv sits next to it. There is no Python project yet: run `uv init` to create one before you add code.
# scaffold:end:python
