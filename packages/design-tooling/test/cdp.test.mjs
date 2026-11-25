// The attach path: a Chrome that is already running, with a page a "person" opened.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { captureFromCdp, TabNotFound } from "../extract.mjs";

const html = readFileSync(new URL("./fixtures/sample.html", import.meta.url));
const CDP_PORT = 19333;
const endpoint = `http://127.0.0.1:${CDP_PORT}`;

let server;
let browser;
let page;
let pageUrl;

before(async () => {
  server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/html" });
    response.end(html);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  pageUrl = `http://127.0.0.1:${server.address().port}/station/SECRET-PATH?token=SECRET-QUERY#frag`;

  const executablePath = process.env.CHROME_PATH || undefined;
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : { channel: "chrome" }),
    args: [`--remote-debugging-port=${CDP_PORT}`],
  });
  page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(pageUrl);
});

after(async () => {
  await browser?.close();
  server?.close();
});

test("captures the open tab and leaves it where it was", async () => {
  const events = [];
  page.on("framenavigated", () => events.push("navigation"));
  page.on("request", (request) => events.push(`request ${request.url()}`));
  const capture = await captureFromCdp(endpoint);
  assert.deepEqual(events, [], "capture caused no navigation, reload or request");
  assert.ok(!JSON.stringify(capture).includes("SECRET-QUERY"), "query string is not recorded");
  assert.ok(!JSON.stringify(capture).includes("SECRET-PATH"), "path is not recorded");
  assert.ok(capture.colors.background.some((row) => row.value === "rgb(122, 92, 255)"));
  assert.equal(page.url(), pageUrl, "the tab was not navigated");
  assert.ok(browser.isConnected(), "the attached Chrome keeps running after capture");
});

test("fails by name when no open tab matches, and does not open one", async () => {
  await assert.rejects(captureFromCdp(endpoint, { tab: "no-such-tab.invalid" }), TabNotFound);
  const pages = browser.contexts().flatMap((context) => context.pages());
  assert.equal(pages.length, 1, "no tab was opened");
});
