# lint

The tokens-only guards as a command. A stylesheet and a component source folder may take
their look only from a system's variables. `lint` prints file, line, kind and the literal for
each breach, and exits non-zero.

```
node lint.mjs --css <file> --src <dir> --prefix --ds-
```

Exit 0 clean, 1 breaches found, 2 bad usage or an unreadable file. `--help` prints the options.

## Rules

Stylesheet (`--css`), comments ignored:

| Kind | Caught |
|---|---|
| `colour` | hex, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`, `oklab()`, `oklch()`, `color()`, `color-mix()`, common named colours |
| `font` | `font-family`, `font-size` or `font` whose value is not `var(...)` (`font: inherit` is allowed) |
| `length-or-duration` | a number with `px rem em pt ch vw vh ms s` |
| `foreign-variable` | `var(--x)` where `--x` does not start with `--prefix` |
| `breakpoint-count` | with `--breakpoint`, the width is not used exactly once |

Source (`--src`, `.ts` and `.tsx`, recursive). Files under `--library` (default `components`):

| Kind | Caught |
|---|---|
| `style-prop` | a `className`, `style`, `color`, `colour` or `fontSize` prop |
| `style-attribute` | `style=` |
| `stylesheet-import` | an import of any stylesheet other than `--css` |
| `extra-stylesheet` | a `.css` file in the library folder other than `--css` |

Every other file:

| Kind | Caught |
|---|---|
| `class-or-style-attribute` | `className=` or `style=` |
| `stylesheet-import` | `import "x.css"` |

## Allowed exceptions, as options

The command fails closed. With no option, every rule applies with no exceptions: no `style=` in any
library file, no stylesheet import outside the one library stylesheet, no `@media (max-width: Npx)`
number, no variable outside the prefix. A system that has exceptions lists each one, exactly:

- `--breakpoint 720px`: the one media width allowed (CSS cannot read a variable there). The sheet must use
  it exactly once (`breakpoint-count` otherwise); any other width breaches. A test can compare the
  width with its token and pass the token's value.
- `--allow-inline-style components/Slider.tsx:--sr-fill`: only that file, named by its path under
  `--src`, and only that quoted custom property, may use `style=`. A same-named file elsewhere gets nothing.
- `--allow-var --sr-fill`: only these variables outside the prefix may be read.
- `--allow-css-import theme-assets.ts:@fontsource/`: only that file, named by its path under `--src`, may
  import a stylesheet, and only one whose path starts with the prefix. A relative path that merely
  contains it does not pass. A file in the library folder may import only the `--css` stylesheet.

Each option is repeatable except `--breakpoint`. There is no config file and nothing is discovered.

## As a module

```js
import { lintCss, lintSource, lintProject } from "./lint.mjs";
const { findings, allowedMedia, filesChecked } = lintProject({ css, src, prefix: "--ds-", breakpoint: "720px" });
```

An app's own test can call `lintProject` and keep no copy of the rules.
The reference app's check (a copy of one app's source, kept as a test fixture), which exits 0 (without its four allowance options it exits 1, naming
`components/Slider.tsx`, `theme-assets.ts`, `720px` and `--sr-fill`):

```
node lint.mjs \
  --css test/fixtures/reference-app/src/components/components.css \
  --src test/fixtures/reference-app/src --prefix --ds- \
  --breakpoint 720px --allow-var --sr-fill --allow-inline-style components/Slider.tsx:--sr-fill \
  --allow-css-import theme-assets.ts:@fontsource/
```
