// The in-page collector. `collectDesignCapture` is serialized and run inside the
// page by extract.mjs, so it must be self-contained: no imports, no closures.
//
// It reads computed styles and geometry only. It never reads page text, form
// values, cookies or storage, so a capture of a signed-in page holds no account
// content. Of the URL only the origin is kept: paths on signed-in pages often
// name the account. Everything that leaves the page is a computed style value,
// a number, a tag name or a role, with one exception that is filtered below:
// :root custom property values, which are author-written free text.

// The component groups sampled by collectDesignCapture and, in the same order, by
// selectStateTargets. One list, passed into both as `options.groups`, so they cannot drift.
export const COMPONENT_GROUPS = {
  button: 'button, [role="button"], input[type="submit"]',
  link: "a[href]",
  input: 'input:not([type="hidden"]):not([type="submit"]), textarea, select',
  heading: "h1, h2, h3",
  image: "img, picture, video",
};

export function collectDesignCapture(options) {
  const maxElements = options.maxElements;
  const sampleLimit = options.sampleLimit;
  const groups = options.groups; // COMPONENT_GROUPS; passed in because this function is serialised into the page

  const tally = (map, key, weight) => {
    if (!key) return;
    map.set(key, (map.get(key) ?? 0) + weight);
  };
  const ranked = (map, limit) =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([value, weight]) => ({ value, weight: Math.round(weight) }));

  // Zero alpha only: "rgba(r, g, b, 0)" or the slash form "… / 0)". "rgb(0, 0, 0)" is black, not clear.
  const transparent = (c) => c === "transparent" || /^rgba\([^)]*,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);
  const px = (v) => (/^-?[\d.]+px$/.test(v) && parseFloat(v) !== 0 ? v : null);

  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const viewportArea = viewport.width * viewport.height;

  const background = new Map();
  const text = new Map();
  const border = new Map();
  const typography = new Map();
  const fontFamily = new Map();
  const spacing = new Map();
  const radius = new Map();
  const shadow = new Map();
  const transitionDuration = new Map();
  const transitionEasing = new Map();
  const transitionProperty = new Map();
  const animationName = new Map();
  const animationDuration = new Map();
  const animationEasing = new Map();

  // Computed transition-* and animation-* values are comma lists; a comma inside
  // cubic-bezier(…) or steps(…) does not separate entries.
  const splitList = (value) => {
    const parts = [];
    let depth = 0;
    let current = "";
    for (const char of value) {
      if (char === "(") depth += 1;
      if (char === ")") depth -= 1;
      if (char === "," && depth === 0) {
        parts.push(current.trim());
        current = "";
      } else current += char;
    }
    parts.push(current.trim());
    return parts;
  };
  const seconds = (value) => (value.endsWith("ms") ? parseFloat(value) / 1000 : parseFloat(value));

  const all = [...document.querySelectorAll("body, body *")].slice(0, maxElements);
  let visited = 0;

  for (const el of all) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") continue;
    visited += 1;

    // Cap one element's vote at the viewport so a tall scroller cannot drown the rest.
    const area = Math.min(rect.width * rect.height, viewportArea);

    if (!transparent(cs.backgroundColor)) tally(background, cs.backgroundColor, area);

    // Text weight is the length of the element's own text nodes; the text itself is not kept.
    let ownText = 0;
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) ownText += node.nodeValue.trim().length;
    }
    if (ownText > 0) {
      tally(text, cs.color, ownText);
      tally(fontFamily, cs.fontFamily, ownText);
      const key = [cs.fontFamily, cs.fontSize, cs.fontWeight, cs.lineHeight, cs.letterSpacing, cs.textTransform].join(" | ");
      tally(typography, key, ownText);
    }

    if (parseFloat(cs.borderTopWidth) > 0 && !transparent(cs.borderTopColor)) tally(border, cs.borderTopColor, 1);

    for (const prop of ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "marginTop", "marginBottom", "rowGap", "columnGap"]) {
      tally(spacing, px(cs[prop]), 1);
    }
    if (cs.borderTopLeftRadius !== "0px") tally(radius, cs.borderTopLeftRadius, 1);
    if (cs.boxShadow !== "none") tally(shadow, cs.boxShadow, 1);

    // Motion. A zero duration is the default, not a design choice, so it is not counted.
    const tDurations = splitList(cs.transitionDuration);
    const tEasings = splitList(cs.transitionTimingFunction);
    const tProperties = splitList(cs.transitionProperty);
    tDurations.forEach((duration, i) => {
      if (!(seconds(duration) > 0)) return;
      tally(transitionDuration, duration, 1);
      tally(transitionEasing, tEasings[i % tEasings.length], 1);
      tally(transitionProperty, tProperties[i % tProperties.length], 1);
    });
    const aNames = splitList(cs.animationName);
    const aDurations = splitList(cs.animationDuration);
    const aEasings = splitList(cs.animationTimingFunction);
    aNames.forEach((name, i) => {
      if (name === "none") return;
      tally(animationName, name, 1);
      tally(animationDuration, aDurations[i % aDurations.length], 1);
      tally(animationEasing, aEasings[i % aEasings.length], 1);
    });
  }

  // Custom properties declared on :root in stylesheets the page lets us read.
  // Cross-origin sheets throw on .cssRules; they are counted, not read.
  // A value is kept only if it cannot carry account content: no url(), and a quoted string
  // only where the property's name says it is a font. Withheld values are counted.
  const customProperties = {};
  let customPropertiesWithheld = 0;
  const safeValue = (name, value) => {
    if (value.length > 200 || /url\(/i.test(value)) return false;
    if (/["']/.test(value)) return /font|family|typeface/i.test(name);
    return true;
  };
  let unreadableSheets = 0;
  // Which origins' sheets could not be read, so the gap is named in the capture. Origin only:
  // a stylesheet's path can name an account or a build.
  const unreadableOrigins = new Map();
  const noteUnreadable = (href) => {
    unreadableSheets += 1;
    let origin = "unknown";
    // A null href is an inline sheet: resolving it would name the page's own origin, which is wrong.
    if (href) {
      try {
        origin = new URL(href, document.baseURI).origin;
      } catch {
        // A malformed href has no origin to name; it is counted as "unknown".
      }
    }
    unreadableOrigins.set(origin, (unreadableOrigins.get(origin) ?? 0) + 1);
  };
  const keyframeNames = new Set();
  const ROOT = /(^|,)\s*(:root|html)\s*(,|$)/;
  // `inRoot` carries down through rules that have no selector of their own: a declaration block
  // or an @media nested inside `:root { … }`. A nested rule with a selector is judged by that selector.
  const readRules = (rules, inRoot = false) => {
    for (const rule of rules) {
      if (rule.styleSheet) {
        // @import. A cross-origin imported sheet throws on .cssRules, like a cross-origin <link>.
        try {
          readRules(rule.styleSheet.cssRules);
        } catch {
          noteUnreadable(rule.href);
        }
        continue;
      }
      if (rule.type === CSSRule.KEYFRAMES_RULE) {
        keyframeNames.add(rule.name);
        continue;
      }
      const isRoot = rule.selectorText ? ROOT.test(rule.selectorText) : inRoot;
      if (isRoot && rule.style) {
        for (const name of rule.style) {
          if (!name.startsWith("--")) continue;
          const value = rule.style.getPropertyValue(name).trim();
          if (safeValue(name, value)) customProperties[name] = value;
          else customPropertiesWithheld += 1;
        }
      }
      if (rule.cssRules) readRules(rule.cssRules, isRoot); // @media, @layer, @supports, nested rules
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      readRules(sheet.cssRules);
    } catch {
      noteUnreadable(sheet.href);
    }
  }

  const describe = (el) => {
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    return {
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      box: { width: Math.round(rect.width), height: Math.round(rect.height) },
      style: {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        border: `${cs.borderTopWidth} ${cs.borderTopStyle} ${cs.borderTopColor}`,
        borderRadius: cs.borderTopLeftRadius,
        padding: `${cs.paddingTop} ${cs.paddingRight} ${cs.paddingBottom} ${cs.paddingLeft}`,
        fontFamily: cs.fontFamily,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        letterSpacing: cs.letterSpacing,
        textTransform: cs.textTransform,
        boxShadow: cs.boxShadow,
      },
    };
  };
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const sample = (selector) => [...document.querySelectorAll(selector)].filter(visible).slice(0, sampleLimit).map(describe);

  const components = Object.fromEntries(Object.entries(groups).map(([group, selector]) => [group, sample(selector)]));

  // Landmarks as fractions of the viewport: the page's layout, with no look attached.
  const landmarks = [];
  const landmarkSelector = 'header, nav, main, aside, footer, [role="banner"], [role="navigation"], [role="main"], [role="complementary"], [role="contentinfo"]';
  for (const el of document.querySelectorAll(landmarkSelector)) {
    if (!visible(el)) continue;
    const rect = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    landmarks.push({
      tag: el.tagName.toLowerCase(),
      role: el.getAttribute("role"),
      position: cs.position,
      display: cs.display,
      flexDirection: cs.display.includes("flex") ? cs.flexDirection : null,
      gridTemplateColumns: cs.display.includes("grid") ? cs.gridTemplateColumns : null,
      box: {
        x: +(rect.left / viewport.width).toFixed(3),
        y: +(rect.top / viewport.height).toFixed(3),
        width: +(rect.width / viewport.width).toFixed(3),
        height: +(rect.height / viewport.height).toFixed(3),
      },
    });
  }

  return {
    schema: "app-baseline.design-capture/1",
    capturedAt: new Date().toISOString(),
    page: { origin: location.origin, viewport },
    coverage: { elementsVisited: visited, elementCap: maxElements, capReached: all.length >= maxElements,
      unreadableSheets,
      unreadableSheetOrigins: [...unreadableOrigins.entries()].map(([origin, count]) => ({ origin, count })),
      customPropertiesWithheld,
    },
    colors: { background: ranked(background, 12), text: ranked(text, 12), border: ranked(border, 8) },
    typography: {
      families: ranked(fontFamily, 6),
      styles: ranked(typography, 16).map(({ value, weight }) => {
        const [family, size, fontWeight, lineHeight, letterSpacing, textTransform] = value.split(" | ");
        return { family, size, weight: fontWeight, lineHeight, letterSpacing, textTransform, textWeight: weight };
      }),
    },
    spacing: ranked(spacing, 16),
    radius: ranked(radius, 8),
    shadow: ranked(shadow, 6),
    customProperties,
    components,
    landmarks,
    motion: {
      transitionDurations: ranked(transitionDuration, 8),
      transitionEasings: ranked(transitionEasing, 8),
      transitionProperties: ranked(transitionProperty, 8),
      animationNames: ranked(animationName, 8),
      animationDurations: ranked(animationDuration, 8),
      animationEasings: ranked(animationEasing, 8),
      // Names from stylesheets the page lets us read; an animation from an unreadable sheet
      // still shows in animationNames, through computed style.
      keyframes: [...keyframeNames].sort(),
    },
  };
}

// Style properties compared across interaction states. camelCase, as read from getComputedStyle.
export const STATE_PROPERTIES = [
  "color", "backgroundColor", "borderTopColor", "borderRightColor", "borderBottomColor", "borderLeftColor",
  "borderTopWidth", "borderTopStyle", "borderTopLeftRadius", "boxShadow",
  "outlineColor", "outlineStyle", "outlineWidth", "outlineOffset",
  "textDecorationLine", "textDecorationColor", "opacity", "cursor", "transform", "filter",
  "fontWeight", "letterSpacing",
];

// Pick the elements whose states are measured: the same ones, in the same order, as
// `components` in collectDesignCapture (both read COMPONENT_GROUPS, passed in as options.groups).
// Runs in the page and returns live elements, so extract.mjs calls it through the devtools
// protocol and keeps the handles. A disabled control cannot be forced into a state: it is
// compared, here, with an enabled control of the same kind (see `against` below).
export function selectStateTargets(options) {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const isDisabled = (el) => el.matches(":disabled") || el.getAttribute("aria-disabled") === "true";
  const read = (el) => {
    const cs = getComputedStyle(el);
    const out = {};
    for (const name of options.properties) out[name] = cs[name];
    return out;
  };
  const diff = (from, to) => {
    const changed = {};
    for (const name of options.properties) if (from[name] !== to[name]) changed[name] = { from: from[name], to: to[name] };
    return changed;
  };
  const classes = (el) => new Set(el.classList);
  // A twin has the same tag and, for an input, the same type.
  const sameKind = (a, b) => a.tagName === b.tagName && (a.tagName !== "INPUT" || a.type === b.type);
  // Class twin: its class set is a non-empty subset of the disabled control's (the disabled one
  // may carry extra tokens of its own, such as "is-off"), or both have no classes. The twin with
  // the most shared tokens wins.
  const isClassTwin = (other, mine) => {
    const theirs = classes(other);
    if (mine.size === 0) return theirs.size === 0;
    return theirs.size > 0 && [...theirs].every((token) => mine.has(token));
  };
  const elements = [];
  const meta = [];
  for (const [group, selector] of Object.entries(options.groups)) {
    const found = [...document.querySelectorAll(selector)].filter(visible);
    found.slice(0, options.sampleLimit).forEach((el, sample) => {
      const entry = { group, sample, tag: el.tagName.toLowerCase(), role: el.getAttribute("role"), disabled: isDisabled(el) };
      if (entry.disabled) {
        const enabled = found.filter((other) => !isDisabled(other) && sameKind(other, el));
        const mine = classes(el);
        const twins = enabled.filter((other) => isClassTwin(other, mine));
        const sameClass = twins.sort((a, b) => classes(b).size - classes(a).size)[0];
        const baseline = sameClass ?? enabled[0];
        entry.against = sameClass ? "same-class" : baseline ? "same-tag" : "none";
        entry.disabledChanges = baseline ? diff(read(baseline), read(el)) : {};
      }
      elements.push(el);
      meta.push(entry);
    });
  }
  return { elements, meta };
}
