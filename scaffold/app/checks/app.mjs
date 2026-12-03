// Browser checks for the app, run by `npm run check` against `next start` (run `npm run build` first):
//   browser-checks checks/app.mjs --screenshots screenshots
// Two targets run the same checks: the pages alone (`web`), and the pages mounted at /app in a second Next.js app (`host`).
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "@datacrew-space/design-tooling/tokens-to-css.mjs";
import { COLOURS, FAMILIES, firstDifferent } from "./variants.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const servers = {
  app: { command: "npm", args: ["run", "start", "-w", "web", "--", "--port", "{port}"], cwd: ".." },
  host: { command: "npm", args: ["run", "start", "-w", "host", "--", "--port", "{port}"], cwd: ".." },
};
export const targets = [
  { name: "standalone", server: "app" },
  { name: "mounted", server: "host", path: "/app" },
];

const HYDRATION_TIMEOUT_MS = 5000;

/** A page has hydrated when React has attached its props to a DOM node. A page served without working scripts never does. */
async function hydrated(page) {
  try {
    await page.waitForFunction(
      () => {
        const button = document.querySelector("button");
        return button !== null && Object.keys(button).some((key) => key.startsWith("__reactProps$"));
      },
      undefined,
      { timeout: HYDRATION_TIMEOUT_MS },
    );
  } catch (error) {
    throw new Error(`the page did not hydrate within ${HYDRATION_TIMEOUT_MS} ms`, { cause: error });
  }
}

/**
 * The style as one comparable string. A colour is drawn on a canvas and read back as `rgba(...)`, because the browser
 * serialises `#102030`, `rgb(...)` and `oklch(...)` differently in a computed style; any other value is as computed.
 */
const canonical = (page, property, text) =>
  page.evaluate(
    ([name, value]) => {
      if (!name.endsWith("color")) return value;
      const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = "#000000"; // an unparseable colour leaves this, and shows as a mismatch
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return `rgba(${context.getImageData(0, 0, 1, 1).data.join(", ")})`;
    },
    [property, text],
  );

const styleOf = (page, selector, property) =>
  page
    .$eval(selector, (element, name) => getComputedStyle(element).getPropertyValue(name), property)
    .then((text) => canonical(page, property, text));

/** How the browser computes `value` for `property` on a probe element, in the form `styleOf` returns. */
const computed = (page, property, value) =>
  page
    .evaluate(
      ([name, text]) => {
        const probe = document.body.appendChild(document.createElement("div"));
        probe.style.setProperty(name, text);
        const result = getComputedStyle(probe).getPropertyValue(name);
        probe.remove();
        return result;
      },
      [property, value],
    )
    .then((text) => canonical(page, property, text));

/** The token swap check for `tokens`, the app's `tokens.json` (the tests pass others). */
export const tokensRestyle = (tokens) => ({
  // The page takes its look from tokens.json: the watched styles first equal what the tokens give, so a page with
  // no tokens loaded fails here. Then second tokens, each different from the first, are generated into a
  // stylesheet and added to the same page, and the computed styles follow them with no component change.
  name: "tokens-restyle",
  run: async ({ open, shot }) => {
    const page = await open();
    const second = structuredClone(tokens);
    const normalised = (property) => (value) => computed(page, property, value);
    second.color.surface.$value = await firstDifferent(COLOURS, tokens.color.surface.$value, normalised("background-color"));
    second.color.accent.$value = await firstDifferent(COLOURS, tokens.color.accent.$value, normalised("background-color"));
    second.font["family-body"].$value = await firstDifferent(FAMILIES, tokens.font["family-body"].$value, normalised("font-family"));
    const watched = [
      [".kit-shell", "background-color", (set) => set.color.surface.$value],
      [".kit-button[data-variant=\"primary\"]", "background-color", (set) => set.color.accent.$value],
      [".kit-shell", "font-family", (set) => set.font["family-body"].$value],
    ];
    const before = await Promise.all(watched.map(([selector, property]) => styleOf(page, selector, property)));
    for (const [index, [selector, property, valueOf]] of watched.entries()) {
      const expected = await computed(page, property, valueOf(tokens));
      if (before[index] !== expected) throw new Error(`${selector} ${property} is ${before[index]}, tokens.json gives ${expected}: are the tokens loaded?`);
    }
    await shot("first-tokens", page);
    // The kit eases colour changes; without this the computed value read next is still on its way.
    await page.addStyleTag({ content: `${tokensToCss(second)}
*, *::before, *::after { transition: none !important; }
` });
    const after = await Promise.all(watched.map(([selector, property]) => styleOf(page, selector, property)));
    for (const [index, [selector, property, valueOf]] of watched.entries()) {
      if (before[index] === after[index]) throw new Error(`${selector} ${property} did not change with the tokens`);
      const expected = await computed(page, property, valueOf(second));
      if (after[index] !== expected) throw new Error(`${selector} ${property} is ${after[index]}, the tokens give ${expected}`);
    }
    await shot("second-tokens", page);
  },
});

export const checks = [
  {
    name: "page-hydrates",
    run: async ({ open, shot, assertNoErrors }) => {
      const page = await open();
      await page.getByRole("heading", { level: 1, name: "Starter" }).waitFor();
      await page.getByText("Count: 0").waitFor();
      await hydrated(page);
      await page.getByRole("button", { name: "Add one" }).click();
      await page.getByText("Count: 1").waitFor({ timeout: HYDRATION_TIMEOUT_MS });
      assertNoErrors(page);
      await shot("home", page);
    },
  },
  {
    // The package's home link must keep the user in the app it is mounted in. The page is opened with a query and
    // marked; a client-side navigation to the target's own path drops the query and keeps the mark, a full page load
    // drops both, and a link to the wrong place (a mounted host without the link wrapper links to the host's `/`) ends elsewhere.
    name: "links-stay-in-app",
    run: async ({ url, open, shot, assertNoErrors }) => {
      const own = new URL(url).pathname.replace(/\/+$/, "") || "/";
      const page = await open("?from=elsewhere");
      await page.getByRole("heading", { level: 1, name: "Starter" }).waitFor();
      await hydrated(page);
      await page.evaluate(() => {
        window.__stayed = true;
      });
      await page.getByRole("link", { name: "Home" }).click();
      try {
        await page.waitForURL((now) => now.search === "", { timeout: HYDRATION_TIMEOUT_MS });
      } catch (error) {
        throw new Error(`the home link did not navigate away from ${page.url()}`, { cause: error });
      }
      const ended = new URL(page.url()).pathname.replace(/\/+$/, "") || "/";
      if (ended !== own) throw new Error(`the home link led to ${ended}, not to this app's own path ${own}`);
      await page.getByRole("heading", { level: 1, name: "Starter" }).waitFor({ timeout: HYDRATION_TIMEOUT_MS });
      await page.getByRole("button", { name: "Add one" }).waitFor();
      if (!(await page.evaluate(() => window.__stayed === true))) throw new Error("the home link reloaded the page instead of navigating in the browser");
      assertNoErrors(page);
      await shot("after-home-click", page);
    },
  },
  tokensRestyle(JSON.parse(readFileSync(resolve(root, "tokens.json"), "utf8"))),
];
