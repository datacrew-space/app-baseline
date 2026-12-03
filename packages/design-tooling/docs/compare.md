# compare (`compare.mjs`)

Compares two captures (`app-baseline.design-capture/1`, as `extract.mjs` writes them) and reports where they differ, per token
group and per landmark. File in, report out; nothing is fetched and no browser is used.

```
node compare.mjs <a.json> <b.json> [--format text|json] [--out file] [--fail-on-difference]
```

Module: `compareCaptures(a, b)` returns the report object, `formatReport(report)` returns the text.

| Flag | Meaning |
|---|---|
| `--format text\|json` | `text` (default) is a short report; `json` is the full report |
| `--out <file>` | write the report to a file instead of stdout |
| `--fail-on-difference` | exit 1 when anything differs |
| `--help` | usage |

Exit codes: `0` compared (no difference, or differences without `--fail-on-difference`); `1` differences with
`--fail-on-difference`; `2` bad usage, an unreadable file (`CaptureUnreadable`) or a file that is not a capture with the
keys this command reads, in the form it reads them (`InvalidCapture`; the message names the key or entry), or an `--out`
that cannot be written (`OutputUnwritable`). That covers a malformed list entry, a landmark without a numeric box, and a
viewport width that appears twice in one capture (`extract.mjs --viewports 390,390` writes such a file; compare refuses it
rather than letting the later entry hide the earlier).

## What counts as one difference

- **Token lists** are compared as sets of values: `colors.background|text|border`, `typography.families`,
  `typography.styles` (family, size, weight, line height, letter spacing, text transform), `spacing`, `radius`, `shadow`,
  and each `motion` list (including `keyframes`). One list that differs is one difference, naming the values only in the
  first capture (`removed`) and only in the second (`added`). Weights (how often a value was seen), rank order and
  `capturedAt` are ignored: they differ between any two pages. Each list is a capped top-N, so a value near the cut-off can
  appear as a difference because the page changed what ranks, not what exists.
- **Landmarks** are matched by tag (and role), numbered in page order (`nav#0`, `header[banner]#0`). A landmark in one
  capture only is `added` or `removed`. A box edge (x, y, width, height, as fractions of the viewport) that moved more than
  0.010 makes it `moved`. Edges are compared as whole thousandths (the capture rounds to three decimals), so a step of
  exactly 0.010 is never a move wherever it falls (0.2 to 0.21, 0.29 to 0.3, 0.7 to 0.71), and 0.011 always is; a change in `position`, `display`, `flexDirection` or `gridTemplateColumns` alone makes it `changed`.
  Each change is listed as `from` and `to`.
- **Viewports** (captures made with `--viewports`) are compared by width, each with the same rules, scope `viewport <width>`.
  A width in only one file is an `added` or `removed` `viewport` difference.

Not compared: `components`, `states`, `customProperties` and `coverage`. No screenshots are compared.

## JSON report

```
{ "schema": "app-baseline.capture-comparison/1", "identical": false, "count": 2,
  "differences": [
    { "scope": "page", "group": "colors", "key": "background", "kind": "changed", "removed": ["rgb(…)"], "added": ["rgb(…)"] },
    { "scope": "page", "group": "landmark", "key": "nav#0", "kind": "moved", "changes": { "box": { "width": { "from": 0.2, "to": 0.25 } } } } ] }
```

Order: token groups in the order colors, typography, spacing, radius, shadow, motion, then landmarks; page first, then each
viewport by width.

## Tests

`test/compare.test.mjs` runs on `test/fixtures/compare-a.json` and `compare-b.json`: hand-written captures that differ in
exactly one background colour, one type size and one landmark width (plus weights and timestamps, which must not count).
