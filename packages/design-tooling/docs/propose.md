# propose

Captures in, a draft `tokens.json` and its evidence out. A person approves the
draft; `propose` never writes `tokens.json`.

```
node propose.mjs <capture.json...> --out <draft.tokens.json> [--threshold 0.02] [--template <tokens.json>] [--space-base 4] [--overwrite-edited]
```

Module: `import { propose, writeProposal } from "./propose.mjs"`. `propose(files, options)` returns
`{ tokens, evidence }` and writes nothing; `writeProposal(files, out, options)` also writes the two files.

## Input

Capture files as `extract.mjs` writes them (`schema: "diesel.design-capture/1"`). Several captures are
pooled: weights add up, and the evidence keeps each capture's share. A file of another schema, or one
missing a key `propose` reads, or holding a value of the wrong type (a `weight` that is a string, a `size` that is a number, a custom property that is not text), raises `CaptureFormatError`.

## Output

- `<out>`: a W3C Design Tokens file with exactly the token names of the template
  (default `templates/tokens.json`). Group `$type` and leaf `$description` come from the
  template. The root carries `$extensions["diesel.propose"]`, which marks the file as written by this command.
- `<out>.evidence.json`: for every filled token, `value`, `rule`, `unit` and `sources`
  (`[{ capture, seen, values }]`: which capture, how often seen in the unit named, which raw values of the
  token's own kind it came from: sizes for a size token, the family for a family token, the weight for a
  weight token, the line-height ratio for a leading token). `seen` for a weight, leading or family counts
  only the styles that have that weight, leading or family.
  For a value chosen by computed-style rules, `candidates` (the chosen value first, then up to three others
  the rule chose among, in the rule's order, each `{ value, weight }`) and `margin` (chosen weight minus
  the next candidate's; negative when the rule chose against the heavier one, so a small or negative margin
  marks a value to check; `null` when there is no rival, as for a spacing step fitted by name). For a value
  from a custom property: `from`, `customProperty`, and possibly `computedStyleDisagreement`.
  Also `customProperties` (`unmatched` names, `ignored` with token and reason, `ambiguous` ties), `unfilled` (token and
  reason), `unfitted.spacing` (values near no step), `skipped.colors` (translucent colours), and the options used.
- Capture and template paths in the evidence are relative to the output file's directory (a path that
  cannot be made relative is written as its file name); `propose()` without an output file uses file names.
  No absolute path is written.

A token with no evidence has `"$value": null` and is listed under `unfilled`. The reason says whether a
rule exists but the captures held nothing for it ("no evidence in the captures"), or no rule exists
("not measured by extract, or a decision for a person"). Replace or delete null leaves before running
`tokens-to-css.mjs`, which rejects them.

Same input and options give byte-identical files. Nothing in them depends on time or order of the
filesystem.

## Custom properties

A capture's `customProperties` (the `:root` variables `extract.mjs` reads) are the strongest evidence
for a token. Computed styles say what the page rendered; a variable says what the author named it.

Matching rule, exact: a property `--<prefix>-<group>-<name>` maps onto the template token
`<group>.<name>` when the property name, without its leading `--`, equals `<group>-<name>` or ends in
`-<group>-<name>`. The prefix is anything, including nothing. A token's key joins its whole path with `-`
(`font.size-body` is `font-size-body`). A name that matches several tokens maps onto the one with the
longest key; a tie maps onto none. Matching is case-sensitive.

Several properties for one token (one capture), decided by prefix length, the characters before
`<group>-<name>` (the exact name `--<group>-<name>` has prefix length 0), never by alphabetical order:

1. Among the properties whose value fits the token, the shortest prefix wins: `--color-accent` beats
   `--btn-color-accent`, and `--ds-color-accent` beats `--a-b-color-accent`. The others are listed under
   `ignored`.
2. Two or more properties tied at the shortest prefix length with the same value: the token is filled and
   the first by name is named as its `customProperty`; the others are listed under `ignored`.
3. Tied at the shortest prefix length with different values: the token is ambiguous. It is not filled from
   custom properties (the computed-style rules apply) and `evidence.customProperties.ambiguous` records the
   capture, the token and every tied candidate `{ property, value }`.

- The value's type must fit the token. The type of a token is the type of its value in the template
  (colour, dimension, duration, cubic-bezier, number, shadow, or a font family; a reference takes its
  target's type). A colour is `#rgb`, `#rrggbb` or an opaque `rgb()`, and is written as `#rrggbb`.
  A value of the wrong type, or a translucent colour, is ignored and listed in
  `evidence.customProperties.ignored` with the reason; the computed-style rules then apply.
- A `var(--other)` whose target maps onto another accepted token of the same type becomes the reference
  `{group.name}`. Otherwise it is read as the target's literal value when that is a plain value, and
  ignored with a reason if not (unknown target, or a chain).
- The token's evidence entry carries `from: "custom-property"` and `customProperty` (which property), and
  the rule says so. `sources` is the capture and the raw value, seen once.
- When computed styles also propose a value and it is a different value (colours within the merge
  threshold, sizes within 0.5px, otherwise equal), the custom property is kept and the entry carries
  `computedStyleDisagreement: { value, rule }`.
- Several captures: the first capture that supplies a token wins; a later one with a different value is
  listed as ignored. Two properties of one capture for one token: the first by name wins, the other is listed.
- A site whose variables use other names (`--brand-primary`, `--bg`) gets nothing from this rule: the
  computed-style rules alone apply, and `evidence.customProperties.unmatched` lists the names that mapped
  onto nothing. The names are not guessed at.

## Rules

The rules below are the computed-style rules. A custom property overrides them (see above).

Names are the template's; these rules decide which measured value fills which name.

| Token | Rule |
|---|---|
| `color.surface` | heaviest background cluster |
| `color.surface-raised` | heaviest background lighter than the surface |
| `color.surface-sunken` | the least chromatic background darker than the surface (ties: heaviest) |
| `color.ink` | the text colour of the highest contrast (WCAG ratio) against the surface |
| `color.ink-muted` | heaviest text colour of lower contrast than ink |
| `color.line` | heaviest border colour |
| `color.accent` | most chromatic cluster of any role (OKLab chroma 0.05 or more) |
| `font.family-body` / `-display` | heaviest family / family of the largest type size |
| `font.size-*` | sizes within 0.5px merge; body is the heaviest size; small and label are the next two below it; heading, title, display are the three largest above it, in order. Output in rem (16px) |
| `font.weight-regular` / `-display`, `font.leading-*` | from the body style / the largest style (line height divided by size) |
| `font.tracking-label` | letter spacing over size of the heaviest uppercase style, in em |
| `space.N` | step `N * base` px (base 4). A value joins the nearest step if within 1px; otherwise it is listed as unfitted |
| `radius.control` | heaviest radius of 100px or more |
| `radius.card` / `radius.art` | largest / second-largest radius below that (radii within 1px merge) |
| `shadow.raised` | heaviest box shadow |

No rule: `color.on-accent`, `color.focus`, `color.tone-*`, `font.weight-medium`, `border.*`, `size.*`,
`motion.*`, `opacity.*`. They are always unfilled.

`seen` is in the unit named per token: px of area (backgrounds), characters of own text (text colours and
type), or elements (borders, spacing, radius, shadow).

## Colour merging

Colours are clustered by Euclidean distance in OKLab. Default threshold **0.02**, about one just-noticeable
difference, so `rgb(251, 248, 244)` and `rgb(252, 248, 244)` merge while a white and an off-white page
background stay apart. Raise it for a noisy site, `--threshold 0` to merge nothing. Distinct values are
taken heaviest first; each joins the first cluster whose seed is within the threshold. The seed (the
heaviest value) becomes the token, so every colour in the draft was really seen. Translucent colours are
skipped and listed.

## Refusals

Exit status 1 with a named error, and nothing is written (an error with no name is a bug and prints its stack):

- `OutputNotOwned`: `--out` exists and does not carry the marker (a hand-written or hand-replaced file, a
  directory), or the `.evidence.json` beside it does not, or the file is named `tokens.json`.
  Re-running over a draft `propose` wrote and nobody edited is fine.
- `DraftEdited`: `--out` is a draft `propose` wrote, and it has been changed since. The draft carries
  `$extensions["diesel.propose"].digest`, the sha256 of its own JSON (parsed, so whitespace does not
  count) without that digest. A draft whose digest is missing or no longer matches is edited. Pass
  `--overwrite-edited` (option `overwriteEdited`) to replace it anyway; the evidence file beside it is
  always replaced with its draft.
- `CaptureFormatError`: a capture is not valid.

Exit 2: bad usage (`UsageError`): no capture or no `--out`, an unknown flag, a `--threshold` or
`--space-base` that is not a number (or a `--space-base` of 0). `--help` prints usage and exits 0.

## Round trip against the reference app

`test/fixtures/propose/reference.capture.json` is a capture of the reference app's own page, served
locally and read with `extract.mjs`, unmodified. It was captured from commit `48c1d8b` of this repo
(the page at that commit; the file holds only the app's own computed styles, no page text and no paths).
To regenerate it, serve the app whose source is `test/fixtures/reference-app/src` on a free port and open
it in a Chrome started with `--remote-debugging-port`, at a 1440x900 viewport, with the first station card
rendered and fonts loaded; then from this package:

```
node extract.mjs --cdp http://127.0.0.1:<cdp-port> --tab 127.0.0.1:<demo-port> --out test/fixtures/propose/reference.capture.json
```

Serve it with any local static or dev server and drive Chrome with `playwright-core` and `--remote-debugging-port`.
Only the local app is opened.

`test/propose.test.mjs` proposes from it and compares every proposed token with `templates/tokens.json`:
colours by the command's own OKLab distance within the default threshold (0.02), sizes and radii within
0.5px, line heights and tracking within 0.01, a `var()` as the same `{reference}`, family strings and
spacing exactly or by those tolerances.

**With the capture's custom properties** (the capture holds all 59 tokens as `--ds-<group>-<name>`): 59 match,
0 differ, 0 unfilled. `color.focus` is `{color.accent}`, from `--ds-color-focus: var(--ds-color-accent)`.
This mostly proves the name-matching rule: the fixture's variables are the tokens themselves, so the round
trip is close to circular and says nothing about a site that names its variables otherwise.

**Without them** (the same capture with `customProperties` emptied, which is what a site without matching
variables gives): 27 match, 3 differ, 29 unfilled. **This is the measure of the computed-style rules.**

- Differ: `font.size-body` (`0.8125rem` vs `0.9375rem`), `font.size-small` (`0.6875rem` vs `0.8125rem`) and
  `font.size-heading` (`0.9375rem` vs `1.25rem`). The heaviest size on the page is the 13px secondary text,
  and no 20px text is rendered; computed styles carry no text colour, so a size cannot be tied to ink.
- Unfilled: `color.on-accent`, `focus`, the five `tone-*`, `font.size-label`, `weight-medium`, `border.*`,
  `size.*`, `motion.*`, `opacity.disabled`.

These are **known gaps of the computed-style rules**, not properties of the page that make the output
acceptable. The test lists them (`KNOWN_GAPS`) and pins each to its current state: the three sizes to the
values above, every other gap to unfilled. A gap token that becomes a correct match passes (the list can
shrink); one that changes to a different wrong value, or goes from unfilled to a wrong value, fails, as does
any token outside the list that is wrong or unfilled.

## Not covered

Capturing real sites is out of scope: captures still come only from a person's open browser tab (see
`docs/capture.md`).
