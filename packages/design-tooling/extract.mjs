#!/usr/bin/env node
// Read a design capture from a browser tab that is already open.
//
//   node extract.mjs --cdp http://localhost:19224 [--tab <url-substring>] [--out capture.json]
//   node extract.mjs --fixture test/fixtures/sample.html [--out capture.json]
//
// Add --viewports 390,768,1280 for one section per width (at most 8), --no-states to skip state forcing.
// On an attached tab you are using, prefer --no-states: forcing hover shows on the tab (docs/capture.md).
// --cdp attaches to a running Chrome and reads one tab. It has no way to
// navigate: a person opens the page (and signs in) first. That is the house
// rule for reference sites (mdrag ADR-0046), and several of them refuse
// automated clients outright.
// --fixture opens a local HTML file in a throwaway Chrome, for tests.

import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { chromium } from "playwright-core";
import { collectDesignCapture, selectStateTargets, COMPONENT_GROUPS, STATE_PROPERTIES } from "./collect.mjs";

export class NavigationRefused extends Error {}
export class FixtureNotFound extends Error {}
export class TabNotFound extends Error {}
export class InvalidViewports extends Error {}
/** Base of the failures while reading interaction states over the devtools protocol. */
export class StateCaptureError extends Error {}
export class StateTargetsFailed extends StateCaptureError {}
export class StateTargetsOutOfStep extends StateCaptureError {}
export class StateReadFailed extends StateCaptureError {}

const COLLECT_OPTIONS = { maxElements: 6000, sampleLimit: 6, groups: COMPONENT_GROUPS };
// Most widths one run may ask for; every width repeats the whole capture, states included.
export const MAX_VIEWPORTS = 8;

const OBJECT_GROUP = "diesel-capture";
// Longest we wait for a state's transition to settle before reading it.
const SETTLE_LIMIT_MS = 2000;

// Runs in the page on one element (serialized, so self-contained): wait for its finite
// animations and transitions, then read. An infinite animation never finishes, so it is not
// waited for. SETTLE_MS is replaced with the number before the function is sent.
// Returns { gone: true } if the element is no longer in the document, else { style, unsettled },
// where unsettled is true if a finite animation was still running when the wait ran out
// (the style is then a mid-blend value).
async function readStyleInPage(properties) {
  if (!this.isConnected) return { gone: true };
  getComputedStyle(this).opacity; // flushes style, so a just-forced state starts its transitions
  const finite = this.getAnimations().filter((animation) => animation.effect.getComputedTiming().iterations !== Infinity);
  const settled = Promise.all(finite.map((animation) => animation.finished.catch(() => {})));
  await Promise.race([settled, new Promise((done) => setTimeout(done, SETTLE_MS))]);
  if (!this.isConnected) return { gone: true };
  const unsettled = finite.some((animation) => animation.playState === "running");
  const computed = getComputedStyle(this);
  const style = {};
  for (const name of properties) style[name] = computed[name];
  return { style, unsettled };
}

const FORCED_STATES = ["hover", "focus-visible", "active"];

/**
 * Read hover, focus-visible, active and disabled styles of the sampled components.
 * States are forced through the devtools protocol (CSS.forcePseudoState), not by moving the
 * mouse or focusing anything, so the page runs no event handlers. Each state is cleared again.
 * Result: { <group>: [{ sample, tag, role, hover, "focus-visible", active } or
 * { sample, tag, role, disabled, against } or { sample, tag, role, gone: true }] }, each state an
 * object of { <property>: { from, to } } for what changed (empty if nothing did). An entry gets
 * `unsettled: [<state>, …]` when a state's transition outlasted the settle cap. Failures while
 * cleaning up are pushed onto `cleanupFailures`; they never replace an error already on its way out.
 */
async function captureStates(page, cleanupFailures) {
  const session = await page.context().newCDPSession(page);
  const call = (method, params) => session.send(method, params);
  const cleanup = async (step, fn) => {
    try {
      await fn();
    } catch (error) {
      cleanupFailures.push({ step, error: error.message });
    }
  };
  const readStyle = async (objectId) => {
    const { result, exceptionDetails } = await call("Runtime.callFunctionOn", {
      objectId,
      functionDeclaration: readStyleInPage.toString().replace("SETTLE_MS", String(SETTLE_LIMIT_MS)),
      arguments: [{ value: STATE_PROPERTIES }],
      awaitPromise: true,
      returnByValue: true,
      objectGroup: OBJECT_GROUP,
    });
    if (exceptionDetails) throw new StateReadFailed(`Reading styles failed: ${exceptionDetails.exception?.description ?? exceptionDetails.text}`);
    return result.value;
  };
  try {
    await call("DOM.enable");
    await call("CSS.enable");
    await call("DOM.getDocument", { depth: 0 });
    const targets = await call("Runtime.evaluate", {
      expression: `(${selectStateTargets.toString()})(${JSON.stringify({ sampleLimit: COLLECT_OPTIONS.sampleLimit, groups: COMPONENT_GROUPS, properties: STATE_PROPERTIES })})`,
      objectGroup: OBJECT_GROUP,
    });
    if (targets.exceptionDetails) throw new StateTargetsFailed(`Choosing state targets failed: ${targets.exceptionDetails.exception?.description ?? targets.exceptionDetails.text}`);
    const targetId = targets.result.objectId;
    const metaReply = await call("Runtime.callFunctionOn", {
      objectId: targetId,
      functionDeclaration: "function () { return this.meta; }",
      returnByValue: true,
    });
    const elementsReply = await call("Runtime.callFunctionOn", {
      objectId: targetId,
      functionDeclaration: "function () { return this.elements; }",
      objectGroup: OBJECT_GROUP,
    });
    const handles = await call("Runtime.getProperties", { objectId: elementsReply.result.objectId, ownProperties: true });
    const elementIds = handles.result.filter((property) => /^\d+$/.test(property.name)).map((property) => property.value.objectId);
    const meta = metaReply.result.value;
    if (elementIds.length !== meta.length) throw new StateTargetsOutOfStep(`State targets out of step: ${elementIds.length} elements, ${meta.length} records`);

    const states = {};
    for (let i = 0; i < meta.length; i += 1) {
      const { group, sample, tag, role, disabled, against, disabledChanges } = meta[i];
      states[group] ??= [];
      const entry = { sample, tag, role };
      states[group].push(entry);
      if (disabled) {
        entry.disabled = disabledChanges;
        entry.against = against;
        continue;
      }
      // An element that left the page since it was sampled has no styles to read: say so,
      // instead of recording empty diffs that look like "measured, nothing changed".
      const markGone = () => {
        for (const key of ["hover", "focus-visible", "active", "unsettled"]) delete entry[key];
        entry.gone = true;
      };
      const baseline = await readStyle(elementIds[i]);
      if (baseline.gone) {
        markGone();
        continue;
      }
      let nodeId;
      try {
        ({ nodeId } = await call("DOM.requestNode", { objectId: elementIds[i] }));
      } catch (error) {
        if (!(await readStyle(elementIds[i])).gone) throw error;
        markGone();
        continue;
      }
      const unsettled = [];
      for (const pseudo of FORCED_STATES) {
        let forced;
        let failure;
        try {
          await call("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [pseudo] });
          forced = await readStyle(elementIds[i]);
        } catch (error) {
          failure = error;
        } finally {
          await cleanup(`clear ${pseudo} on ${group}[${sample}]`, () => call("CSS.forcePseudoState", { nodeId, forcedPseudoClasses: [] }));
        }
        if (failure) {
          // A node that vanished makes the protocol calls fail; anything else is the real error.
          if (!(await readStyle(elementIds[i])).gone) throw failure;
          markGone();
          break;
        }
        if (forced.gone) {
          markGone();
          break;
        }
        entry[pseudo] = {};
        for (const property of STATE_PROPERTIES) {
          if (forced.style[property] !== baseline.style[property]) entry[pseudo][property] = { from: baseline.style[property], to: forced.style[property] };
        }
        if (forced.unsettled) unsettled.push(pseudo);
        await readStyle(elementIds[i]); // let the way back settle before the next state
      }
      if (!entry.gone && unsettled.length > 0) entry.unsettled = unsettled;
    }
    return states;
  } finally {
    await cleanup("release object group", () => call("Runtime.releaseObjectGroup", { objectGroup: OBJECT_GROUP }));
    await cleanup("disable CSS", () => call("CSS.disable"));
    await cleanup("disable DOM", () => call("DOM.disable"));
    await cleanup("detach session", () => session.detach());
  }
}

async function capturePage(page, { states = true } = {}) {
  const capture = await page.evaluate(collectDesignCapture, COLLECT_OPTIONS);
  if (states) {
    const cleanupFailures = [];
    let found;
    try {
      found = await captureStates(page, cleanupFailures);
    } catch (error) {
      // The capture is lost and the cleanup failures with it, so say them here.
      for (const failure of cleanupFailures) console.error(`State capture cleanup failed (${failure.step}): ${failure.error}`);
      throw error;
    }
    // Same group keys as `components`, empty where nothing was sampled.
    capture.states = Object.fromEntries(Object.keys(capture.components).map((group) => [group, found[group] ?? []]));
    if (cleanupFailures.length > 0) capture.coverage.stateCleanupFailures = cleanupFailures;
  }
  return capture;
}

function checkViewports(viewports) {
  if (viewports === undefined) return undefined;
  if (Array.isArray(viewports) && viewports.length > MAX_VIEWPORTS) {
    throw new InvalidViewports(`at most ${MAX_VIEWPORTS} viewport widths per run (got ${viewports.length}); every width repeats the whole capture.`);
  }
  const ok = Array.isArray(viewports) && viewports.length > 0 && viewports.every((width) => Number.isInteger(width) && width >= 100 && width <= 10000);
  if (!ok) throw new InvalidViewports(`viewports must be a non-empty list of integer widths from 100 to 10000 (got ${JSON.stringify(viewports)}).`);
  return viewports;
}

/**
 * Capture at the page's own size, then once per width. `resize(width)` sets the width and
 * `restore()` puts the page back; the two entry points own the viewport differently.
 */
async function captureAtWidths(page, options, { widths, resize, restore }) {
  const capture = await capturePage(page, options);
  if (!widths) return capture;
  capture.viewports = [];
  try {
    for (const width of widths) {
      await resize(width);
      const section = await capturePage(page, options);
      capture.viewports.push({ width, height: section.page.viewport.height, capture: section });
    }
  } finally {
    await restore();
  }
  return capture;
}

/** Attach to a running Chrome over CDP and capture one already-open tab. */
export async function captureFromCdp(endpoint, { tab, viewports, states = true } = {}) {
  const widths = checkViewports(viewports);
  const browser = await chromium.connectOverCDP(endpoint);
  try {
    const pages = browser
      .contexts()
      .flatMap((context) => context.pages())
      .filter((page) => /^https?:/.test(page.url()));
    const matches = tab ? pages.filter((page) => page.url().includes(tab)) : pages;
    if (matches.length === 0) {
      const open = pages.map((page) => new URL(page.url()).origin);
      throw new TabNotFound(
        `No open tab ${tab ? `matching "${tab}"` : "with a web page"}. Open origins: ${open.join(", ") || "none"}. ` +
          "Open the page in the browser first; this tool does not navigate.",
      );
    }
    if (matches.length > 1) {
      const open = matches.map((page) => new URL(page.url()).origin);
      throw new TabNotFound(
        `${matches.length} open tabs ${tab ? `match "${tab}"` : "hold a web page"} (${open.join(", ")}). ` +
          "Pass a --tab <url-substring> that matches exactly one, or close the others.",
      );
    }
    const page = matches[0];
    // The tab's size is not ours to change for good: override it, then clear the override.
    const session = widths ? await page.context().newCDPSession(page) : null;
    return await captureAtWidths(page, { states }, {
      widths,
      resize: async (width) => {
        const height = await page.evaluate(() => window.innerHeight);
        await session.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
      },
      restore: async () => {
        await session?.send("Emulation.clearDeviceMetricsOverride");
        await session?.detach();
      },
    });
  } finally {
    // Disconnects only. The Chrome we attached to keeps running.
    await browser.close();
  }
}

/** Open a local HTML file in a throwaway Chrome and capture it. */
export async function captureFromFixture(file, { viewport = { width: 1280, height: 800 }, viewports, states = true } = {}) {
  const widths = checkViewports(viewports);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(file)) {
    throw new NavigationRefused(`--fixture takes a local file path, not a URL (${new URL(file).protocol}//…). This tool never fetches a site.`);
  }
  const path = resolve(file);
  if (!existsSync(path)) throw new FixtureNotFound(`Fixture not found: ${path}`);
  const executablePath = process.env.CHROME_PATH || undefined;
  const browser = await chromium.launch(executablePath ? { executablePath } : { channel: "chrome" });
  try {
    const page = await browser.newPage({ viewport });
    await page.goto(pathToFileURL(path).href);
    return await captureAtWidths(page, { states }, {
      widths,
      resize: (width) => page.setViewportSize({ width, height: viewport.height }),
      restore: () => page.setViewportSize(viewport),
    });
  } finally {
    await browser.close();
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      cdp: { type: "string" },
      tab: { type: "string" },
      fixture: { type: "string" },
      out: { type: "string" },
      viewports: { type: "string" },
      "no-states": { type: "boolean" },
    },
  });
  if (Boolean(values.cdp) === Boolean(values.fixture)) {
    console.error("Pass exactly one of --cdp <endpoint> or --fixture <file.html>.");
    process.exit(2);
  }
  const viewports = values.viewports ? values.viewports.split(",").map((width) => Number(width.trim())) : undefined;
  const options = { viewports, states: !values["no-states"] };
  const capture = values.cdp ? await captureFromCdp(values.cdp, { tab: values.tab, ...options }) : await captureFromFixture(values.fixture, options);
  const json = JSON.stringify(capture, null, 2) + "\n";
  if (values.out) {
    writeFileSync(values.out, json);
    console.error(`Wrote ${values.out} (${capture.coverage.elementsVisited} elements, ${capture.page.origin})`);
  } else {
    process.stdout.write(json);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`${error.name}: ${error.message}`);
    process.exit(1);
  });
}
