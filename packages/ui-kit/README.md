# @datacrew-space/ui-kit

Token-only React components: buttons, cards, lists, grid, navigation, a search field, sliders, an app shell and
page sections. Every look comes from `--ds-*` CSS variables generated from a `tokens.json`; no component takes a
class, a style or a colour. Private and not published yet; tests use an `npm pack` tarball.

## Install

```
npm install <tarball> react react-dom
```

React 19 is a peer dependency. Node 22.12 or later. The package is ESM with `.d.ts` files, and the modules that
read context or take handlers start with `"use client"`. It builds in the Next.js App Router (16) and in Vite. In
Next.js the link provider needs a small client wrapper file; see Links.

```ts
import "@datacrew-space/ui-kit/components.css"; // once, in the app's root; the JS never imports it
import { AppShell, Navigation, PageHeader } from "@datacrew-space/ui-kit";
```

## Components

`AppShell` (`navigation`, `footer?`, children), `PageHeader`, `Section`, `Notice`, `Prose`, `Stack`, `Grid`, `Card`
(`media?`, `action?`), `List`, `ListRow`, `Button`, `IconButton`, `SearchField`, `Slider`, `Progress`, `Navigation`,
and icons: `Icon name="..."` for the small built-in set (`ICON_NAMES`) and `IconShape path="..."` for your own
24-unit path. Every `icon` prop takes a node. Class names carry the `kit-` prefix.

## Tokens

The CSS reads only variables that `design-tooling` generates from a tokens file:

```
node ../design-tooling/tokens-to-css.mjs templates/tokens.json --out tokens.css
```

`templates/tokens.json` is an example with neutral values. Keep its token names and change the values. A test
checks that every `var(--ds-*)` in `components.css` comes out of it. The one other variable is `--kit-fill`, which
`Slider` and `Progress` set to say how full the track is. `design-tooling`'s `lint` passes on this package; see
`test/tokens-only.test.ts` for the exact options.

## Links

Every anchor goes through one link component. The default is a plain `a`. A host supplies its own once, with
`LinkProvider`. The `component` prop is a function, and the Next.js App Router does not let a Server Component pass
a function to a Client Component: `next build` fails with "Functions cannot be passed directly to Client
Components". So in Next.js the provider lives in its own file that starts with `"use client"`, and the server
layout renders that file:

```tsx
// app/kit-links.tsx
"use client";

import Link from "next/link";
import { LinkProvider } from "@datacrew-space/ui-kit";

export function KitLinks({ children }: { children: React.ReactNode }) {
  return <LinkProvider component={Link}>{children}</LinkProvider>;
}
```

```tsx
// app/layout.tsx (a Server Component)
import { KitLinks } from "./kit-links";

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        <KitLinks>{children}</KitLinks>
      </body>
    </html>
  );
}
```

A link component that adds a path prefix goes in the same kind of `"use client"` file (the test fixture's
`next-check/fixture/app/kit-links.tsx` does this). The kit passes each `href` through untouched, so the prefix is
the host's to add. In Vite and other client-only setups no wrapper is needed.

## Styles

`components.css` is unlayered, so it beats a host's reset and utility layers wherever it matches. Every selector
therefore matches kit elements only (a kit class, or something inside one); a test parses the stylesheet to prove
it. Nothing styles `html`, `body` or `#root`: the page-level colour, font and height are set on the `AppShell` root,
because kit pages are often mounted inside another app. Outside an `AppShell`, kit components inherit text style
from the host.

## Develop

```
npm ci
npm run typecheck
npm test
npm run build
npm run test:next   # packs the tarball and builds it in a Next.js 16 and Tailwind 4 app (needs the registry)
```
