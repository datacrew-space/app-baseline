# @datacrew-space/design-tooling

Design tooling for app repos. Plain Node (22.12 or later), one
dependency (`playwright-core`). Capture uses the Chrome already on the machine (`CHROME_PATH`
overrides).

| Command | File | Docs |
|---|---|---|
| `design-tokens-to-css` | `tokens-to-css.mjs` | `<tokens.json> [--out file] [--prefix ds]`: W3C tokens to one `:root` block of `--ds-*` variables |
| `design-lint` | `lint.mjs` | [docs/lint.md](docs/lint.md) |
| `design-propose` | `propose.mjs` | [docs/propose.md](docs/propose.md) |
| `design-capture` | `extract.mjs` | [docs/capture.md](docs/capture.md) |
| `design-compare` | `compare.mjs` | [docs/compare.md](docs/compare.md) |

Each file also runs directly, for example `node lint.mjs ...`. `design-propose` uses
`templates/tokens.json` as its default template.

## Light and dark

A colour token can carry a second value for the dark theme:

```json
"ink": { "$value": "#242424", "$extensions": { "app-baseline.dark": "#eeeeee" } }
```

`design-tokens-to-css` writes it as `light-dark(#242424, #eeeeee)` and adds `color-scheme: light dark` to the block, so
the page follows the reader's setting. Either value can be an alias. The token's `$type`, its own or its group's, must
be `color`. A file with no dark value gives the same CSS as before. To force one theme, set the scheme on the root
after the generated block, for example `:root[data-theme="dark"] { color-scheme: dark; }`.

## Develop

```
cd packages/design-tooling
npm ci
npm test
```

`test/install.test.mjs` packs the package, installs the tarball into a temporary app and runs each command.
The capture tests drive a real Chrome; use a free port, never a dev server's.

The written ids are `app-baseline.design-capture/1`, `app-baseline.capture-comparison/1` and `app-baseline.propose-evidence/1`, and the draft marker is `$extensions["app-baseline.propose"]`. Readers accept a capture under any `<name>.design-capture/1` schema, and recognise a draft marker under any `<name>.propose` key, so files written earlier under another name prefix stay usable (an edited draft is still never overwritten without `--overwrite-edited`).
