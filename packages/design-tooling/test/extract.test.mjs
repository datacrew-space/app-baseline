import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { captureFromFixture, FixtureNotFound, NavigationRefused } from "../extract.mjs";

const fixture = fileURLToPath(new URL("./fixtures/sample.html", import.meta.url));
const values = (rows) => rows.map((row) => row.value);

test("captures the fixture's colors, type, shape and layout", async () => {
  const capture = await captureFromFixture(fixture);

  assert.equal(capture.schema, "app-baseline.design-capture/1");
  assert.equal(capture.colors.background[0].value, "rgb(255, 250, 245)", "page background ranks first by area");
  assert.ok(values(capture.colors.background).includes("rgb(122, 92, 255)"), "button fill is found");
  assert.equal(capture.colors.text[0].value, "rgb(34, 34, 34)");
  assert.ok(values(capture.colors.border).includes("rgb(230, 220, 210)"));

  assert.match(capture.typography.families[0].value, /Georgia/, "body face outweighs the heading face");
  const heading = capture.typography.styles.find((style) => style.size === "40px");
  assert.ok(heading, "heading style is present");
  assert.equal(heading.weight, "300");
  assert.match(heading.family, /Verdana/);

  assert.equal(capture.spacing[0].value, "24px", "the most used spacing step");
  assert.ok(values(capture.radius).includes("8px"));
  assert.ok(values(capture.radius).includes("999px"));
  assert.equal(capture.shadow.length, 1);

  assert.equal(capture.customProperties["--brand"], "#7a5cff");
  assert.equal(capture.customProperties["--nested"], "12px", "custom properties inside @media are read");

  assert.equal(capture.components.button[0].style.borderRadius, "999px");

  const nav = capture.landmarks.find((landmark) => landmark.tag === "nav");
  assert.equal(nav.box.width, 0.25, "320px of a 1280px viewport");
  assert.equal(nav.box.x, 0);
  const main = capture.landmarks.find((landmark) => landmark.tag === "main");
  assert.equal(main.box.x, 0.25);
});

test("keeps opaque colours whose last channel is 0, drops only zero alpha", async () => {
  const capture = await captureFromFixture(fixture);
  assert.ok(values(capture.colors.background).includes("rgb(0, 0, 0)"), "black fill is kept");
  assert.ok(values(capture.colors.border).includes("rgb(255, 255, 0)"), "yellow border is kept");
  assert.ok(!values(capture.colors.background).includes("rgba(12, 34, 56, 0)"), "zero-alpha fill is dropped");
});

test("leaves out hidden elements", async () => {
  const capture = await captureFromFixture(fixture);
  assert.ok(!values(capture.colors.background).includes("rgb(255, 0, 0)"));
});

test("holds no page text, title, form value, attribute, path or free-form CSS string", async () => {
  const capture = await captureFromFixture(fixture);
  const json = JSON.stringify(capture);
  for (const secret of ["SECRET-ACCOUNT-NAME", "SECRET-PLAYLIST", "SECRET-FORM-VALUE", "private title", "Body copy", "SECRET-CSS-URL", "SECRET-CSS-STRING", "SECRET-PSEUDO", "SECRET-CLASS", "SECRET-ARIA", "SECRET-TITLE-ATTR", "SECRET-DATA", "SECRET-ALT", "SECRET-HREF", "sample.html"]) {
    assert.ok(!json.includes(secret), `capture must not contain "${secret}"`);
  }
  assert.deepEqual(Object.keys(capture.page).sort(), ["origin", "viewport"]);
  assert.equal(capture.customProperties["--font-brand"], '"Fixture Sans", sans-serif', "a quoted font name is design, and is kept");
  assert.equal(capture.coverage.customPropertiesWithheld, 2, "the url() and the free-form string are counted, not kept");
});

test("refuses a URL: fixture mode never fetches a site", async () => {
  await assert.rejects(captureFromFixture("https://example.com/"), NavigationRefused);
  await assert.rejects(captureFromFixture("http://localhost:3000/"), NavigationRefused);
});

test("a missing fixture file is its own error, not a refused navigation", async () => {
  const missing = captureFromFixture(fileURLToPath(new URL("./fixtures/does-not-exist.html", import.meta.url)));
  await assert.rejects(missing, FixtureNotFound);
  await assert.rejects(missing, (error) => !(error instanceof NavigationRefused));
});

test("reads :root custom properties from an @import-ed sheet and from rules nested in :root", async () => {
  const capture = await captureFromFixture(fixture);
  assert.equal(capture.customProperties["--imported"], "4px", "a sheet pulled in with @import is read");
  assert.equal(capture.customProperties["--nested-declaration"], "7px", "a declaration inside @media inside :root is read");
  assert.ok(!("--not-root" in capture.customProperties), "a nested rule with its own selector is not :root");
});
