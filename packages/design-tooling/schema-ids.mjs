// The ids this package writes, and the shapes its readers accept. Files written under another name
// prefix (earlier captures and drafts) stay readable: only the part before the kind is open.

export const CAPTURE_SCHEMA = "app-baseline.design-capture/1";
export const COMPARISON_SCHEMA = "app-baseline.capture-comparison/1";
export const PROPOSE_EVIDENCE_SCHEMA = "app-baseline.propose-evidence/1";
export const PROPOSE_MARKER = "app-baseline.propose";
/** The `$extensions` key on a colour token that holds its value in the dark theme. */
export const DARK_VALUE = "app-baseline.dark";

const CAPTURE_SCHEMA_SHAPE = /^[a-z0-9-]+\.design-capture\/1$/;
const PROPOSE_MARKER_KEY_SHAPE = /^[a-z0-9-]+\.propose$/;

/** True for `<name>.design-capture/1`, whatever the name. */
export const isCaptureSchema = (schema) => typeof schema === "string" && CAPTURE_SCHEMA_SHAPE.test(schema);

/**
 * The `$extensions` key that carries propose's marker: a `<name>.propose` key whose value is an object with
 * `version: 1`. Returns undefined when there is none, so a hand-written file is never taken for a draft.
 */
export function findProposeMarkerKey(extensions) {
  if (extensions === null || typeof extensions !== "object") return undefined;
  return Object.keys(extensions).find((key) => {
    const value = extensions[key];
    return PROPOSE_MARKER_KEY_SHAPE.test(key) && value !== null && typeof value === "object" && !Array.isArray(value) && value.version === 1;
  });
}
