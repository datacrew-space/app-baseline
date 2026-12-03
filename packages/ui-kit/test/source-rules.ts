// Helpers for the source and stylesheet rule tests. Not part of the package.

const stripComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));

/** A module that must start with "use client": it calls a hook or creates context, or passes an event handler. */
export const needsClient = (text: string) => /\buse[A-Z]\w*\s*\(|\bcreateContext\s*\(|\bon[A-Z]\w*=\{/.test(stripComments(text));

/** Raw `<a` elements in a TSX source. */
export const rawAnchors = (text: string) => [...stripComments(text).matchAll(/<a[\s>]/g)].map((match) => match[0]);

/** Hex, rgb, hsl and similar colour literals, and fill or stroke attributes, in a TSX source. */
export const literalColours = (text: string) => {
  const code = stripComments(text).replace(/(^|\s)\/\/.*$/gm, "");
  return [
    ...code.matchAll(/#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color-mix)\(|\b(?:fill|stroke|stopColor|floodColor)\s*=\s*["'{]/g),
  ].map((match) => match[0]);
};

export const NAMED_COLOURS = (
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue " +
  "chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey " +
  "darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray " +
  "darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen " +
  "fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender " +
  "lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey " +
  "lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen " +
  "magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen " +
  "mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange " +
  "orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
  "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue " +
  "slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split(" ");

/** CSS named colours used as a value outside `var(...)`. `transparent` and `currentColor` are not colours of their own. */
export const namedColoursIn = (css: string) => {
  const found: string[] = [];
  for (const match of stripComments(css).matchAll(/([a-z-]+)\s*:\s*([^;{}]+)[;}]/g)) {
    const value = match[2].replace(/var\([^)]*\)/g, " ");
    for (const word of value.match(/[a-z]+/g) ?? []) if (NAMED_COLOURS.includes(word)) found.push(word);
  }
  return found;
};

const KIT_MARKER = /\.kit-[\w-]+|\[class\^="kit-"\]|\[class\*=" kit-"\]/;

/** Split on `separator` outside parentheses and brackets. */
const splitTop = (text: string, separator: RegExp): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const char of text) {
    if ("([".includes(char)) depth++;
    if (")]".includes(char)) depth--;
    if (depth === 0 && separator.test(char)) {
      parts.push(current);
      current = "";
    } else current += char;
  }
  parts.push(current);
  return parts;
};

/** A compound (no combinators) is kit-scoped when it carries a kit marker, or a :where/:is whose every alternative does. */
const compoundScoped = (compound: string): boolean => {
  let top = "";
  let rest = compound;
  const functional = /:(?:where|is)\(/;
  let match: RegExpExecArray | null;
  while ((match = functional.exec(rest))) {
    let depth = 1;
    let end = match.index + match[0].length;
    while (depth > 0 && end < rest.length) {
      if (rest[end] === "(") depth++;
      if (rest[end] === ")") depth--;
      end++;
    }
    const inner = rest.slice(match.index + match[0].length, end - 1);
    if (splitTop(inner, /,/).every((alternative) => selectorScoped(alternative.trim()))) return true;
    top += rest.slice(0, match.index);
    rest = rest.slice(end);
  }
  top += rest;
  return KIT_MARKER.test(top);
};

/** Tokens of a complex selector: compounds and the combinators between them. */
const tokens = (selector: string): { compounds: string[]; combinators: string[] } => {
  const compounds: string[] = [];
  const combinators: string[] = [];
  let depth = 0;
  let current = "";
  let combinator = "";
  const flush = () => {
    if (current !== "") {
      if (compounds.length > 0) combinators.push(combinator.trim() === "" ? " " : combinator.trim());
      compounds.push(current);
      current = "";
      combinator = "";
    }
  };
  for (const char of selector.trim()) {
    if ("([".includes(char)) depth++;
    if (")]".includes(char)) depth--;
    if (depth === 0 && /[\s>+~]/.test(char)) {
      if (current !== "") flush();
      combinator += char;
    } else current += char;
  }
  flush();
  return { compounds, combinators };
};

/**
 * The subject (last compound) is scoped, or some ancestor of it is. Walking left, a descendant or child combinator
 * moves to an ancestor, which may carry the kit marker; a sibling combinator moves to a sibling, which shares the
 * subject's parent but is not an ancestor, so a marker on it proves nothing.
 */
const selectorScoped = (selector: string): boolean => {
  const { compounds, combinators } = tokens(selector);
  if (compounds.length === 0) return false;
  if (compoundScoped(compounds[compounds.length - 1])) return true;
  for (let k = compounds.length - 2; k >= 0; k--) {
    if ((combinators[k] === " " || combinators[k] === ">") && compoundScoped(compounds[k])) return true;
  }
  return false;
};

/** Every selector in a stylesheet whose subject can match an element outside the kit. At-rules are walked, not judged. */
export const unscopedSelectors = (css: string): string[] => {
  const text = stripComments(css);
  const found: string[] = [];
  const stack: { at: boolean; keyframes: boolean }[] = [];
  let prelude = "";
  for (const char of text) {
    if (char === "{") {
      const head = prelude.trim();
      const parent = stack[stack.length - 1];
      const at = head.startsWith("@");
      const keyframes = (parent?.keyframes ?? false) || /^@(?:-\w+-)?keyframes/.test(head);
      if (!at && !keyframes) {
        for (const selector of splitTop(head, /,/).map((part) => part.trim())) if (!selectorScoped(selector)) found.push(selector);
      }
      stack.push({ at, keyframes });
      prelude = "";
    } else if (char === "}") {
      stack.pop();
      prelude = "";
    } else if (char === ";") prelude = "";
    else prelude += char;
  }
  return found;
};
