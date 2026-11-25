import { test } from "node:test";
import assert from "node:assert/strict";
import { tokensToCss, TokenError } from "../tokens-to-css.mjs";

test("writes one variable per token and turns aliases into var()", () => {
  const css = tokensToCss({
    $description: "ignored",
    color: {
      $type: "color",
      brand: { $value: "#7a5cff", $description: "accent" },
      action: { $value: "{color.brand}" },
    },
    space: { 2: { $value: "8px" } },
    shadow: { card: { $value: "0 2px 8px {color.brand}" } },
  });
  assert.match(css, /^\s*--ds-color-brand: #7a5cff;$/m);
  assert.match(css, /^\s*--ds-color-action: var\(--ds-color-brand\);$/m);
  assert.match(css, /^\s*--ds-space-2: 8px;$/m);
  assert.match(css, /^\s*--ds-shadow-card: 0 2px 8px var\(--ds-color-brand\);$/m);
  assert.ok(!css.includes("ignored"));
  assert.ok(!css.includes("$type"));
});

test("honours the prefix", () => {
  assert.match(tokensToCss({ radius: { pill: { $value: "999px" } } }, { prefix: "sr" }), /--sr-radius-pill: 999px;/);
});

test("refuses an alias to a token that does not exist", () => {
  assert.throws(() => tokensToCss({ color: { action: { $value: "{color.missing}" } } }), TokenError);
});

test("refuses a self-reference and a malformed leaf", () => {
  assert.throws(() => tokensToCss({ color: { a: { $value: "{color.a}" } } }), TokenError);
  assert.throws(() => tokensToCss({ color: { a: "#fff" } }), TokenError);
  assert.throws(() => tokensToCss({ color: { a: { $value: "{color.b}" }, b: { $value: "{color.c}" }, c: { $value: "{color.a}" } } }), /cycle/);
});
