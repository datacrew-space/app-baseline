# Libraries

## Default

An app is built from the shared helper libraries below. Each library owns its own README and skill in its own
repository; this file only points at them. Do not copy a library's skill or README here or into an app.

## Used by the scaffold

`tests/test_library_index.py` fails when a `package.json` or `pyproject.toml` under `scaffold/` depends on a
`@datacrew-space/*` or `crew-*` package that is not listed in this table by its backticked name.

| Library | For | Lives in | README | Skill |
|---|---|---|---|---|
| `@datacrew-space/ui-kit` | Token-only React components | `packages/ui-kit` (this repo) | [README](../../packages/ui-kit/README.md) | none yet |
| `@datacrew-space/design-tooling` | Tokens to CSS, lint, and design proposals | `packages/design-tooling` (this repo) | [README](../../packages/design-tooling/README.md) | none yet |
| `@datacrew-space/browser-checks` | Browser checks of a running app | `packages/browser-checks` (this repo) | [README](../../packages/browser-checks/README.md) | none yet |

## Named by the patterns, not yet in the scaffold

| Library | For | Lives in | README | Skill |
|---|---|---|---|---|
| `crew-auth` | Verify sign-in tokens, see [auth.md](auth.md) | `datacrew-space/crew-auth` | [README](https://github.com/datacrew-space/crew-auth#readme) | none yet |
| `crew-logger` | Project logger, see [logging.md](logging.md) | `datacrew-space/crew-logger` | [README](https://github.com/datacrew-space/crew-logger#readme) | none yet |
| `crew-redact` | Hide secret-shaped values | `datacrew-space/crew-redact` | [README](https://github.com/datacrew-space/crew-redact#readme) | none yet |
| `app-baseline-entitlements` | Entitlement contract v1 and conformance harness | `packages/entitlements` (this repo) | [README](../../packages/entitlements/README.md) | none yet |

## Gaps

- No library has a skill yet. When one is written it lives in the library's own repository, and its link
  replaces "none yet" here.
