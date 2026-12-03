// The gate between a model's reply and the screen.
//
// OpenUI's parser (lang-core 1.1.1) is lenient by design: it is built to render a partial stream.
// Checked against the real package on 2026-11-23, it reports an unknown component, a missing
// required prop, a wrong scalar type and a value outside an enum, but it accepts all of these:
//   - a library component in a slot that does not allow it (a Note directly in Screen.blocks)
//   - an array shorter or longer than the schema's minItems / maxItems
//   - a root that is not the library's root component
//   - $state variables, Query() and Mutation() statements, and built-in functions such as @Count
// So "composed from our components and nothing else" is enforced here: the reply is parsed, then
// the parsed tree is checked against the library's own JSON Schema, and anything the schema does
// not describe is a problem. A screen with any problem is not rendered.
import { createParser } from "@openuidev/lang-core";
import type { Library } from "@openuidev/react-lang";

export type GateResult = { ok: true; source: string } | { ok: false; problems: string[] };

/** The library's schema uses a JSON Schema keyword this gate does not check. Teach the gate before shipping the library change. */
export class UnsupportedSchemaKeyword extends Error {
  constructor(keyword: string, where: string) {
    super(`The gate does not check the JSON Schema keyword "${keyword}" (at ${where}).`);
    this.name = "UnsupportedSchemaKeyword";
  }
}

type Schema = Record<string, unknown>;
const CHECKED = new Set(["$ref", "anyOf", "type", "enum", "items", "minItems", "maxItems", "minimum", "maximum", "properties", "required", "additionalProperties", "description"]);
const REF_PREFIX = "#/$defs/";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isElement = (value: unknown): value is { typeName: string; props: Record<string, unknown> } => isRecord(value) && value.type === "element" && typeof value.typeName === "string" && isRecord(value.props);

function describe(value: unknown): string {
  if (isElement(value)) return `a ${value.typeName}`;
  if (isRecord(value) && typeof value.k === "string") return "an expression (state, a built-in function or a reference)";
  if (Array.isArray(value)) return "a list";
  return value === null ? "nothing" : `${typeof value} ${JSON.stringify(value)}`;
}

function check(value: unknown, schema: Schema, defs: Record<string, Schema>, path: string): string[] {
  for (const keyword of Object.keys(schema)) if (!CHECKED.has(keyword)) throw new UnsupportedSchemaKeyword(keyword, path);

  if (typeof schema.$ref === "string") {
    const name = schema.$ref.slice(REF_PREFIX.length);
    if (!schema.$ref.startsWith(REF_PREFIX) || !(name in defs)) throw new UnsupportedSchemaKeyword(`$ref ${schema.$ref}`, path);
    if (!isElement(value) || value.typeName !== name) return [`${path} must be a ${name}, but is ${describe(value)}.`];
    return check(value.props, defs[name], defs, `${path}:${name}`);
  }

  if (Array.isArray(schema.anyOf)) {
    const branches = schema.anyOf as Schema[];
    const results = branches.map((branch) => check(value, branch, defs, path));
    if (results.some((problems) => problems.length === 0)) return [];
    // When the value is one of the allowed components, report what is wrong inside it.
    const inside = results.find((_problems, index) => isElement(value) && branches[index].$ref === REF_PREFIX + value.typeName);
    if (inside) return inside;
    const allowed = branches.map((branch) => (typeof branch.$ref === "string" ? branch.$ref.slice(REF_PREFIX.length) : String(branch.type)));
    return [`${path} must be one of ${allowed.join(", ")}, but is ${describe(value)}.`];
  }

  switch (schema.type) {
    case "string":
    case "number":
    case "boolean": {
      if (typeof value !== schema.type) return [`${path} must be a ${schema.type}, but is ${describe(value)}.`];
      if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return [`${path} must be one of ${schema.enum.join(", ")}, but is ${describe(value)}.`];
      if (typeof value === "number" && typeof schema.minimum === "number" && value < schema.minimum) return [`${path} must be at least ${schema.minimum}, but is ${value}.`];
      if (typeof value === "number" && typeof schema.maximum === "number" && value > schema.maximum) return [`${path} must be at most ${schema.maximum}, but is ${value}.`];
      return [];
    }
    case "array": {
      if (!Array.isArray(value)) return [`${path} must be a list, but is ${describe(value)}.`];
      const problems: string[] = [];
      if (typeof schema.minItems === "number" && value.length < schema.minItems) problems.push(`${path} needs at least ${schema.minItems} item(s), but has ${value.length}.`);
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) problems.push(`${path} allows at most ${schema.maxItems} item(s), but has ${value.length}.`);
      if (!isRecord(schema.items)) throw new UnsupportedSchemaKeyword("array without items", path);
      const items = schema.items;
      return [...problems, ...value.flatMap((item, index) => check(item, items, defs, `${path}[${index}]`))];
    }
    case "object": {
      if (!isRecord(value)) return [`${path} must be an object, but is ${describe(value)}.`];
      if (schema.additionalProperties !== false) throw new UnsupportedSchemaKeyword("additionalProperties other than false", path);
      const properties = (schema.properties ?? {}) as Record<string, Schema>;
      const required = (schema.required ?? []) as string[];
      const problems: string[] = [];
      for (const key of Object.keys(value)) if (!(key in properties)) problems.push(`${path}.${key} is not a prop of this component.`);
      for (const [key, propertySchema] of Object.entries(properties)) {
        const present = value[key] !== undefined && value[key] !== null;
        if (!present && required.includes(key)) problems.push(`${path}.${key} is required.`);
        if (present) problems.push(...check(value[key], propertySchema, defs, `${path}.${key}`));
      }
      return problems;
    }
    default:
      throw new UnsupportedSchemaKeyword(`type ${String(schema.type)}`, path);
  }
}

/**
 * Decide whether OpenUI Lang `source` may be rendered with `library`: it must be a complete program
 * whose root is `rootName` and whose every value is described by the library's schema.
 */
export function validateScreen(source: string, library: Library, rootName: string): GateResult {
  const schema = library.toJSONSchema() as { $defs?: Record<string, Schema> };
  const defs = schema.$defs ?? {};
  const result = createParser(schema).parse(source);
  const problems: string[] = [];

  if (result.meta.incomplete) problems.push("The program is cut off before its end.");
  for (const error of result.meta.errors) problems.push(`${error.component}: ${error.message}`);
  for (const name of result.meta.unresolved) problems.push(`"${name}" is used but never defined.`);
  for (const name of result.meta.orphaned) problems.push(`"${name}" is defined but never shown.`);
  for (const name of Object.keys(result.stateDeclarations)) problems.push(`State variable ${name} is not allowed: a screen is static.`);
  if (result.queryStatements.length > 0) problems.push("Query() is not allowed: a screen cannot fetch data.");
  if (result.mutationStatements.length > 0) problems.push("Mutation() is not allowed: a screen cannot change data.");
  if (result.rootExpression) problems.push(`root must be a ${rootName}, not an expression that picks one.`);
  else if (!result.root) problems.push(`There is no root. The program must define root = ${rootName}(...).`);
  else problems.push(...check(result.root, { $ref: REF_PREFIX + rootName }, defs, "root"));

  return problems.length === 0 ? { ok: true, source } : { ok: false, problems: [...new Set(problems)] };
}
