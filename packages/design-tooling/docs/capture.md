# capture (`extract.mjs`)

Reads a design capture from an open browser tab or a local HTML file and writes JSON (`schema: "app-baseline.design-capture/1"`).

```
node extract.mjs --cdp http://localhost:19224 [--tab <url-substring>] [--viewports 390,768,1280] [--no-states] [--out capture.json]
node extract.mjs --fixture test/fixtures/sample.html [--viewports 390,768,1280] [--no-states] [--out capture.json]
```

Module: `captureFromCdp(endpoint, { tab, viewports, states })`, `captureFromFixture(file, { viewport, viewports, states })`.
`viewports` is a list of at most 8 integer widths (100 to 10000); anything else, or a longer list, throws `InvalidViewports`
(each width repeats the whole capture, states included).
`states` defaults to true. Nothing here navigates: `--cdp` reads a tab a person opened.

## What was added (all new keys; existing keys are unchanged)

### `states`

Same group keys as `components` (`button`, `link`, `input`, `heading`, `image`), each an array with one entry per sampled
component, in the same order (`sample` is the index into `components[group]`).

```
{ "sample": 0, "tag": "button", "role": null,
  "hover":         { "backgroundColor": { "from": "rgb(…)", "to": "rgb(…)" } },
  "focus-visible": { … },
  "active":        { … } }
{ "sample": 1, "tag": "button", "role": null,
  "disabled": { "opacity": { "from": "1", "to": "0.5" } }, "against": "same-class" }
{ "sample": 2, "tag": "button", "role": null, "gone": true }
```

- Each state lists only the properties that changed (`from` is the resting value). `{}` means it was measured and nothing changed.
- hover, focus-visible and active are forced with `CSS.forcePseudoState` over the devtools protocol, then cleared. No mouse
  or focus event reaches the page. The forced value is read after the element's finite transitions finish (waits at most
  2 s; infinite animations are not waited for). A transition longer than that cap is read mid-blend: the entry then has
  `"unsettled": ["hover"]` (the states whose read found a transition still running). Without the key, the value settled.
- `"gone": true` means the element left the page between sampling and reading (a carousel slide, a toast). The entry has no
  state keys at all: that is "not measured", never "measured, nothing changed". The run continues with the next element.
- Cost: each element needs up to 7 style reads (one baseline, then each of three states read twice, forced and on the way back),
  each waiting at most 2 s for transitions, so about 14 s worst case per sampled element; most pages take well under a second.
  With `--viewports` the whole thing repeats per width. Use `--no-states` to skip it.
- If clearing a forced state or releasing the protocol session fails, the failure is listed in
  `coverage.stateCleanupFailures: [{ "step", "error" }]` (present only then), or on stderr if the capture itself failed. It never replaces the original error.
- A property that follows `currentColor` (borders, outline colour, text-decoration colour) changes when `color` does, and is
  listed too. That is the computed value, not noise to filter here.
- A disabled control cannot be forced into a state, so a component that is disabled in the page (`:disabled` or
  `aria-disabled="true"`) is compared with an enabled control of the same tag and class (`against: "same-class"`),
  else the same tag (`"same-tag"`), else nothing (`"none"`, empty `disabled`). It gets no hover, focus or active entry.
  A same-class twin is an enabled element whose class tokens are all among the disabled one's (so `ghost` is the twin of
  `ghost is-off`; the most shared tokens wins). For an `<input>` the `type` must match too. `"same-tag"` is weak evidence:
  the two may be different variants, so the listed changes can include variant styling, not only the disabled look.
- Properties compared: `STATE_PROPERTIES` in `collect.mjs`.
- `--no-states` (`states: false`) leaves `states` out.

### `viewports` (only with `--viewports`)

`[{ "width": 390, "height": 800, "capture": { …a full capture at that width, including landmarks, states and motion… } }, …]`
in the order given. The top-level capture is still taken at the page's own size. In `--cdp` mode the width is set with
`Emulation.setDeviceMetricsOverride` and cleared afterwards, so the tab ends at the size it began.

**Attaching to a tab a person is using.** Chrome has no way to read a device-metrics override that is already set (for
example DevTools device mode), so clearing ours also clears theirs. And forcing a state is visible: a CSS-only hover menu
opens on the tab for the moment it is read (no mouse or focus event is sent, no page script runs on the force). For a tab in
active use, pass `--no-states` and avoid `--viewports`, or capture a tab nobody is using.

### `motion`

```
{ "transitionDurations": [{ "value": "0.2s", "weight": 3 }, …],
  "transitionEasings":   [ … ], "transitionProperties": [ … ],
  "animationNames":      [ … ], "animationDurations":   [ … ], "animationEasings": [ … ],
  "keyframes": ["fade-in", "pulse"] }
```

Ranked like colours (`value`, `weight`, highest first, top 8). Weight is the number of transition or animation entries
that use the value, across visible elements. Zero durations and `animation-name: none` are the defaults and are not counted.
`keyframes` lists `@keyframes` names (sorted) from stylesheets the page lets us read, including inside `@media`.
An animation from an unreadable sheet still appears in `animationNames`, which comes from computed style.

### `coverage.unreadableSheetOrigins`

`[{ "origin": "https://cdn.example", "count": 1 }]`: which origins' stylesheets (`<link>` or `@import`) could not be read.
`coverage.unreadableSheets` keeps its meaning (the total). Origin only; no path is kept. Those sheets' custom properties
and keyframes are missing from the capture, and this key is how a reader knows. A sheet with no `href` (inline) that cannot be read is listed as origin `"unknown"`.

## Tests

`test/capture-states.test.mjs` runs real Chrome against fixtures in `test/fixtures/` (`states.html`, `motion.html`,
`responsive.html`, `xorigin.html` with `ext.css` served from a second local port). Set `CHROME_PATH` if Chrome is not installed as a Playwright channel.
