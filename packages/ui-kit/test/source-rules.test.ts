// @vitest-environment node
// Rules read from the sources, so a new component is held to them without editing this file.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NAMED_COLOURS, rawAnchors, literalColours, needsClient, namedColoursIn } from "./source-rules.js";

const dir = fileURLToPath(new URL("../src/components/", import.meta.url));
const sources = readdirSync(dir)
  .filter((name) => name.endsWith(".tsx"))
  .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
const css = readFileSync(join(dir, "components.css"), "utf8");

describe("use client", () => {
  it("is first in every module that uses a hook, a context or an event handler", () => {
    const needing = sources.filter(({ text }) => needsClient(text));
    expect(needing.map(({ name }) => name)).toEqual(expect.arrayContaining(["Link.tsx", "Card.tsx", "Button.tsx", "Slider.tsx"]));
    for (const { name, text } of needing) expect(text.trimStart(), name).toMatch(/^"use client";/);
  });

  it("recognises what needs it, and what does not", () => {
    expect(needsClient("const x = useLink();")).toBe(true);
    expect(needsClient('<input onChange={f} />')).toBe(true);
    expect(needsClient('<button onClick={onClick}>')).toBe(true);
    expect(needsClient('import { createContext } from "react"; createContext(1)')).toBe(true);
    expect(needsClient("export const A = () => <p>plain</p>;")).toBe(false);
  });
});

describe("anchors", () => {
  it("no component renders a raw anchor outside Link.tsx", () => {
    for (const { name, text } of sources.filter(({ name }) => name !== "Link.tsx")) expect(rawAnchors(text), name).toEqual([]);
  });

  it("finds a planted raw anchor", () => {
    expect(rawAnchors('export const A = () => <a href="/x">x</a>;')).toHaveLength(1);
    expect(rawAnchors("const B = <Link href='/x' />;")).toEqual([]);
  });
});

describe("literal colours", () => {
  it("TSX has no hex, rgb or hsl colour and no fill or stroke attribute", () => {
    for (const { name, text } of sources) expect(literalColours(text), name).toEqual([]);
  });

  it("finds planted colours", () => {
    expect(literalColours('<path fill="#f00" />')).not.toEqual([]);
    expect(literalColours('<path stroke="currentColor" />')).not.toEqual([]);
    expect(literalColours("const c = 'rgb(1, 2, 3)';")).not.toEqual([]);
  });

  it("CSS uses no named colour", () => {
    expect(namedColoursIn(css)).toEqual([]);
    expect(NAMED_COLOURS.length).toBeGreaterThan(140);
  });

  it("finds a planted named colour in CSS", () => {
    expect(namedColoursIn(".kit-x { color: tomato; }")).toEqual(["tomato"]);
    expect(namedColoursIn(".kit-x { border: 1px solid rebeccapurple; }")).toEqual(["rebeccapurple"]);
    expect(namedColoursIn(".kit-x { color: var(--ds-color-ink); background: transparent; }")).toEqual([]);
  });
});

describe("package manifest", () => {
  it("marks stylesheets as side effects, so a bundler keeps the CSS a consumer imports", () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    expect(manifest.sideEffects).toEqual(["**/*.css"]);
  });
});
