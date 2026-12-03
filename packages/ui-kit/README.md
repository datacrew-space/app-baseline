# @datacrew-space/ui-kit

Token-only React components: buttons, cards, lists, grid, navigation, a search field, sliders, an app shell and
page sections. Every look comes from `--ds-*` CSS variables generated from a `tokens.json`; no component takes a
class, a style or a colour. Private and not published yet; tests use an `npm pack` tarball.

## Install

```
npm install <tarball> react react-dom
```

React 19 is a peer dependency. Node 22.12 or later. The package is ESM with `.d.ts` files, and the modules that
read context or take handlers start with `"use client"`, so it works in the Next.js App Router and in Vite.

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

Every anchor goes through one link component. The default is a plain `a`. A host supplies its own once:

```tsx
import Link from "next/link";
import { LinkProvider } from "@datacrew-space/ui-kit";

<LinkProvider component={Link}>{children}</LinkProvider>
```

The kit passes each `href` through untouched, so a host that mounts pages under a path prefix adds it in its link
component.

## Develop

```
npm ci
npm run typecheck
npm test
npm run build
```
