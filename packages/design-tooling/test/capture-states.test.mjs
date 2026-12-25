// Capture additions: interaction states, viewports, motion, unreadable sheets.
// Every page here is a local fixture, opened as a file or served from 127.0.0.1 on a port the
// operating system picks and the test closes. Nothing reaches the network.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { captureFromFixture, captureFromCdp, InvalidViewports } from "../extract.mjs";

const fixture = (name) => fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url));
const values = (rows) => rows.map((row) => row.value);
const weightOf = (rows, value) => rows.find((row) => row.value === value)?.weight;

test("records each state's changed properties per sampled component", async () => {
  const capture = await captureFromFixture(fixture("states.html"));
  const [primary, disabled, slow] = capture.states.button;

  assert.equal(primary.sample, 0);
  assert.deepEqual(primary.hover.backgroundColor, { from: "rgb(122, 92, 255)", to: "rgb(100, 70, 230)" });
  assert.deepEqual(Object.keys(primary.hover), ["backgroundColor"], "only what changed is listed");

  assert.equal(primary["focus-visible"].outlineStyle.to, "solid");
  assert.equal(primary["focus-visible"].outlineColor.to, "rgb(255, 165, 0)");
  assert.equal(primary["focus-visible"].outlineOffset.to, "2px");

  assert.deepEqual(primary.active.backgroundColor, { from: "rgb(122, 92, 255)", to: "rgb(80, 50, 200)" });
  assert.deepEqual(primary.active.color, { from: "rgb(255, 255, 255)", to: "rgb(255, 255, 0)" });

  assert.equal(disabled.sample, 1);
  assert.equal(disabled.disabled.backgroundColor.to, "rgb(200, 200, 200)");
  assert.equal(disabled.disabled.opacity.to, "0.5");
  assert.equal(disabled.disabled.cursor.to, "not-allowed");
  assert.equal(disabled.against, "same-class", "measured against the enabled button with the same class");
  assert.equal(disabled.hover, undefined, "a disabled control is not hovered");

  assert.deepEqual(slow.hover.backgroundColor, { from: "rgb(0, 0, 0)", to: "rgb(255, 0, 0)" }, "the settled value, not a mid-transition blend");
});

test("a state that changes nothing is recorded as measured, empty", async () => {
  const capture = await captureFromFixture(fixture("states.html"));
  assert.deepEqual(capture.states.link[0].hover, {});
  assert.deepEqual(capture.states.link[0].active, {});
});

test("forcing states leaves the page as it was", async () => {
  // Every state is read against a baseline taken before it; if a forced state stuck, the
  // later components' baselines (and the component samples) would show it.
  const capture = await captureFromFixture(fixture("states.html"));
  assert.equal(capture.components.button[0].style.backgroundColor, "rgb(122, 92, 255)");
  for (const entry of capture.states.button) {
    for (const state of ["hover", "focus-visible", "active"]) {
      if (entry[state]?.backgroundColor) assert.notEqual(entry[state].backgroundColor.from, entry[state].backgroundColor.to);
    }
  }
  assert.equal(capture.states.button[2].hover.backgroundColor.from, "rgb(0, 0, 0)", "the third button's baseline is untouched by the first two");
});

test("existing sections keep their shape; new data is under new keys", async () => {
  const capture = await captureFromFixture(fixture("states.html"));
  assert.equal(capture.schema, "app-baseline.design-capture/1");
  for (const key of ["capturedAt", "page", "coverage", "colors", "typography", "spacing", "radius", "shadow", "customProperties", "components", "landmarks"]) {
    assert.ok(key in capture, `${key} is still there`);
  }
  assert.deepEqual(Object.keys(capture.page).sort(), ["origin", "viewport"]);
  assert.ok(!("viewports" in capture), "no viewport sections unless asked for");
  assert.deepEqual(Object.keys(capture.states).sort(), Object.keys(capture.components).sort());
  for (const group of Object.keys(capture.components)) assert.equal(capture.states[group].length, capture.components[group].length, `${group}: states cover the same samples`);
});

test("--viewports yields one section per width, with landmark geometry per width", async () => {
  const capture = await captureFromFixture(fixture("responsive.html"), { viewports: [390, 768, 1280] });
  assert.deepEqual(capture.viewports.map((section) => section.width), [390, 768, 1280]);
  const navWidth = (section) => section.capture.landmarks.find((landmark) => landmark.tag === "nav").box.width;
  assert.equal(navWidth(capture.viewports[0]), 1, "stacked at 390: full width");
  assert.equal(navWidth(capture.viewports[1]), +(320 / 768).toFixed(3), "side by side at 768");
  assert.equal(navWidth(capture.viewports[2]), 0.25, "320px of 1280");
  for (const section of capture.viewports) {
    assert.equal(section.capture.page.viewport.width, section.width, "each section was measured at its own width");
    assert.equal(section.capture.schema, "app-baseline.design-capture/1");
  }
  assert.equal(capture.page.viewport.width, 1280, "the top-level capture is the default viewport, as before");
});

test("rejects a viewport list that is not widths", async () => {
  await assert.rejects(captureFromFixture(fixture("responsive.html"), { viewports: [390, "wide"] }), InvalidViewports);
  await assert.rejects(captureFromFixture(fixture("responsive.html"), { viewports: [0] }), InvalidViewports);
  await assert.rejects(captureFromFixture(fixture("responsive.html"), { viewports: [] }), InvalidViewports);
});

test("ranks transition durations, easings and animation names like colours", async () => {
  const { motion } = await captureFromFixture(fixture("motion.html"));
  assert.deepEqual(motion.transitionDurations, [
    { value: "0.2s", weight: 3 },
    { value: "0.3s", weight: 1 },
  ]);
  assert.deepEqual(motion.transitionEasings, [
    { value: "ease-in-out", weight: 3 },
    { value: "cubic-bezier(0.4, 0, 0.2, 1)", weight: 1 },
  ]);
  assert.equal(weightOf(motion.transitionProperties, "background-color"), 3);
  assert.equal(weightOf(motion.transitionProperties, "transform"), 1);
  assert.ok(!values(motion.transitionDurations).includes("0s"), "the zero default is not motion");
  assert.deepEqual(values(motion.animationNames).sort(), ["fade-in", "pulse"]);
  assert.equal(weightOf(motion.animationDurations, "2s"), 1);
  assert.equal(weightOf(motion.animationEasings, "linear"), 1);
  assert.deepEqual(motion.keyframes, ["fade-in", "in-media", "pulse"], "keyframe names from readable sheets, including inside @media");
});

test("a page with no motion has empty lists, not missing keys", async () => {
  const { motion } = await captureFromFixture(fixture("responsive.html"));
  for (const key of ["transitionDurations", "transitionEasings", "transitionProperties", "animationNames", "animationDurations", "animationEasings", "keyframes"]) {
    assert.deepEqual(motion[key], [], key);
  }
});

// The attach path, with a second origin made locally.
const CDP_PORT = 19334;
let pageServer;
let otherServer;
let browser;
let page;
let otherOrigin;

before(async () => {
  otherServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/css" });
    response.end(readFileSync(fixture("ext.css")));
  });
  await new Promise((done) => otherServer.listen(0, "127.0.0.1", done));
  otherOrigin = `http://127.0.0.1:${otherServer.address().port}`;

  const html = readFileSync(fixture("xorigin.html"), "utf8").replace("__OTHER_ORIGIN__", otherOrigin);
  pageServer = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });
  await new Promise((done) => pageServer.listen(0, "127.0.0.1", done));

  const executablePath = process.env.CHROME_PATH || undefined;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    args: [`--remote-debugging-port=${CDP_PORT}`],
  });
  page = await browser.newPage({ viewport: null }); // no emulation: a person's tab has none
  await page.goto(`http://127.0.0.1:${pageServer.address().port}/`);
});

after(async () => {
  await browser?.close();
  pageServer?.close();
  otherServer?.close();
});

test("a stylesheet from another origin that cannot be read is reported, not skipped silently", async () => {
  const capture = await captureFromCdp(`http://127.0.0.1:${CDP_PORT}`);
  assert.equal(capture.coverage.unreadableSheets, 1, "the count is as before");
  assert.deepEqual(capture.coverage.unreadableSheetOrigins, [{ origin: otherOrigin, count: 1 }]);
  assert.deepEqual(capture.motion.keyframes, ["own-spin"], "keyframes of the unreadable sheet are not claimed");
  assert.deepEqual(values(capture.motion.animationNames), ["ext-wobble"], "its animation is still seen through computed style");
  assert.ok(!JSON.stringify(capture).includes("/ext.css"), "origin only, no path");
});

test("attached capture at several widths restores the tab's own viewport", async () => {
  const ownWidth = await page.evaluate(() => window.innerWidth);
  const capture = await captureFromCdp(`http://127.0.0.1:${CDP_PORT}`, { viewports: [390, 1280] });
  assert.deepEqual(capture.viewports.map((section) => section.capture.page.viewport.width), [390, 1280]);
  // Chrome applies the cleared override a moment after it accepts the command, so wait for it.
  // A width that never comes back fails here with a timeout.
  await page.waitForFunction((width) => window.innerWidth === width, ownWidth, { timeout: 5000 });
});

// Elements that leave the page mid-run.
test("an element that leaves the page mid-run is marked gone, not 'measured, nothing changed'", async () => {
  const capture = await captureFromFixture(fixture("gone.html"));
  const [first, second, third] = capture.states.button;
  assert.equal(first.hover.backgroundColor.to, "rgb(255, 0, 0)");
  assert.deepEqual(second, { sample: 1, tag: "button", role: null, gone: true }, "a marker and no state diffs");
  assert.equal(third.gone, undefined, "the run continued");
  assert.equal(third.hover.backgroundColor.to, "rgb(0, 0, 255)");
});

test("a disabled variant is compared with its own variant, not another enabled button", async () => {
  const capture = await captureFromFixture(fixture("twins.html"));
  const ghostOff = capture.states.button[2];
  assert.equal(ghostOff.against, "same-class", "ghost is-off matches ghost, not filled");
  assert.deepEqual(Object.keys(ghostOff.disabled).sort(), ["cursor", "opacity"], "only the disabled styling, no variant colours");
  const lone = capture.states.button[3];
  assert.equal(lone.against, "same-tag", "no class twin: the weak fallback is recorded as such");
});

test("an input is never compared with an input of another type", async () => {
  const capture = await captureFromFixture(fixture("twins.html"));
  const [checkbox, textDisabled] = capture.states.input;
  assert.equal(checkbox.disabled, undefined);
  assert.equal(textDisabled.against, "none");
});

test("a transition longer than the settle cap is marked unsettled", async () => {
  const capture = await captureFromFixture(fixture("slow.html"));
  assert.deepEqual(capture.states.button[0].unsettled, ["hover"]);
});

test("a settled state carries no unsettled marker", async () => {
  const capture = await captureFromFixture(fixture("states.html"));
  for (const entry of capture.states.button) assert.equal(entry.unsettled, undefined);
});

test("a viewport list longer than the cap is refused", async () => {
  const many = Array.from({ length: 9 }, (_, i) => 300 + i * 100);
  await assert.rejects(captureFromFixture(fixture("responsive.html"), { viewports: many }), InvalidViewports);
});

test("an unreadable sheet with no href reports origin 'unknown'", async () => {
  const capture = await captureFromFixture(fixture("nullhref.html"));
  assert.deepEqual(capture.coverage.unreadableSheetOrigins, [{ origin: "unknown", count: 1 }]);
});
