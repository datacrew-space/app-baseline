// @vitest-environment node
// The stylesheet is unlayered, so it beats a host's reset and utilities wherever it matches. It must therefore
// match kit elements only: no rule may have a subject that can be an element outside a kit class.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { unscopedSelectors } from "./source-rules.js";

const css = readFileSync(new URL("../src/components/components.css", import.meta.url), "utf8");

describe("components.css selectors", () => {
  it("every selector's subject is a kit element, or sits inside one", () => {
    expect(unscopedSelectors(css)).toEqual([]);
  });

  it("names a bare element, body, html, the universal selector and :root", () => {
    for (const selector of ["p", "body", "html", "#root", "*", "*::before", ":root", "a:hover", ":where(p)", "button, input", "::view-transition-old(*)"]) {
      expect(unscopedSelectors(`${selector} { margin: 0; }`), selector).not.toEqual([]);
    }
  });

  it("finds one inside @media and next to a kit element, not only at the top level", () => {
    expect(unscopedSelectors("@media (max-width: 720px) { p { margin: 0; } }")).toEqual(["p"]);
    expect(unscopedSelectors(".kit-a + p { margin: 0; }")).toEqual([".kit-a + p"]);
    expect(unscopedSelectors(".kit-a ~ .host { margin: 0; }")).toEqual([".kit-a ~ .host"]);
  });

  it("accepts kit classes, kit descendants and low-specificity kit scopes", () => {
    const scoped = [
      ".kit-a",
      ".kit-a:hover",
      "a.kit-a",
      ".kit-a > p",
      ".kit-prose a",
      ".kit-a::before",
      ':where([class^="kit-"], [class*=" kit-"])',
      ':where([class^="kit-"], [class*=" kit-"]):where(p, h1)',
      ':where([class^="kit-"], [class*=" kit-"]) :focus-visible',
      ":where(.kit-shell) a",
    ];
    for (const selector of scoped) expect(unscopedSelectors(`${selector} { margin: 0; }`), selector).toEqual([]);
    expect(unscopedSelectors("@keyframes spin { from { opacity: 0; } to { opacity: 1; } }")).toEqual([]);
  });
});
