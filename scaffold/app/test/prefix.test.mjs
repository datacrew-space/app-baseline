import { InvalidPrefixError, withPrefix } from "@app/pages";
import { describe, expect, it } from "vitest";

describe("withPrefix", () => {
  it.each([
    ["/", "/app"],
    ["/?a=1", "/app?a=1"],
    ["/#top", "/app#top"],
    ["/items", "/app/items"],
    ["/items/1?x=2#y", "/app/items/1?x=2#y"],
    ["/application", "/app/application"],
  ])("prefixes the root-relative link %s as %s", (href, expected) => {
    expect(withPrefix("/app", href)).toBe(expected);
  });

  it.each([
    "https://example.com/items",
    "http://example.com/",
    "//example.com/items",
    "mailto:someone@example.com",
    "tel:+100",
    "#section",
    "items",
    "../items",
    "?page=2",
    "",
    "/app",
    "/app/",
    "/app/items",
    "/app?x=1",
    "/app#x",
  ])("leaves %j as it is", (href) => {
    expect(withPrefix("/app", href)).toBe(href);
  });

  it("works with a prefix of several segments", () => {
    expect(withPrefix("/a/b", "/")).toBe("/a/b");
    expect(withPrefix("/a/b", "/x")).toBe("/a/b/x");
    expect(withPrefix("/a/b", "/a/b/x")).toBe("/a/b/x");
    expect(withPrefix("/a/b", "/a")).toBe("/a/b/a");
  });

  it("prefixes a package route that begins with the prefix text but is not the prefix (/application)", () => {
    expect(withPrefix("/app", "/application/x")).toBe("/app/application/x");
  });

  it("is idempotent: a prefixed result is returned as it is", () => {
    for (const href of ["/", "/x", "/x?y=1#z", "/app/x"]) {
      const once = withPrefix("/tools", href);
      expect(withPrefix("/tools", once)).toBe(once);
    }
  });

  it("does not prefix a package route /tools/x again under /tools (documented limit: it cannot tell it from a prefixed link)", () => {
    expect(withPrefix("/tools", "/tools/x")).toBe("/tools/x");
  });

  it.each(["", "/", "app", "/app/", "/app?x", "/app#x", "//x", "//app", "/a//b", "/a/./b", "/a/../b", "/a b", "/a\\b"])("rejects the prefix %j", (prefix) => {
    expect(() => withPrefix(prefix, "/")).toThrow(InvalidPrefixError);
  });
});
