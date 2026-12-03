// Browser checks for the app, run by `npm run check` against `next start` (run `npm run build` first):
//   browser-checks checks/app.mjs --screenshots screenshots
// A second target, for example the pages mounted under a path prefix in a host app, is one more entry in
// `servers` and `targets`; the checks stay as they are.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { tokensToCss } from "@datacrew-space/design-tooling/tokens-to-css.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const servers = {
  app: { command: "npm", args: ["run", "start", "-w", "web", "--", "--port", "{port}"], cwd: ".." },
};
export const targets = [{ name: "standalone", server: "app" }];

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

const styleOf = (page, selector, property) =>
  page.$eval(selector, (element, name) => getComputedStyle(element).getPropertyValue(name), property);

/** How the browser computes `value` for `property`, so a hex colour can be compared with a computed `rgb(...)`. */
const computed = (page, property, value) =>
  page.evaluate(
    ([name, text]) => {
      const probe = document.body.appendChild(document.createElement("div"));
      probe.style.setProperty(name, text);
      const result = getComputedStyle(probe).getPropertyValue(name);
      probe.remove();
      return result;
    },
    [property, value],
  );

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
    // Swapping the tokens restyles the page with no component change: the second tokens are generated into a
    // stylesheet and added to the same page, and the computed styles follow them.
    name: "tokens-restyle",
    run: async ({ open, shot }) => {
      const tokens = JSON.parse(readFileSync(resolve(root, "tokens.json"), "utf8"));
      const second = structuredClone(tokens);
      second.color.surface.$value = "#102030";
      second.color.accent.$value = "#cc3300";
      second.font["family-body"].$value = "monospace";
      const page = await open();
      const watched = [
        [".kit-shell", "background-color", second.color.surface.$value],
        [".kit-button[data-variant=\"primary\"]", "background-color", second.color.accent.$value],
        [".kit-shell", "font-family", second.font["family-body"].$value],
      ];
      const before = await Promise.all(watched.map(([selector, property]) => styleOf(page, selector, property)));
      await shot("first-tokens", page);
      // The kit eases colour changes; without this the computed value read next is still on its way.
      await page.addStyleTag({ content: `${tokensToCss(second)}
*, *::before, *::after { transition: none !important; }
` });
      const after = await Promise.all(watched.map(([selector, property]) => styleOf(page, selector, property)));
      for (const [index, [selector, property, value]] of watched.entries()) {
        if (before[index] === after[index]) throw new Error(`${selector} ${property} did not change with the tokens`);
        const expected = await computed(page, property, value);
        if (after[index] !== expected) throw new Error(`${selector} ${property} is ${after[index]}, the tokens give ${expected}`);
      }
      await shot("second-tokens", page);
    },
  },
];
