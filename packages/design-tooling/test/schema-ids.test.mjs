import { test } from "node:test";
import assert from "node:assert/strict";
import { CAPTURE_SCHEMA, COMPARISON_SCHEMA, PROPOSE_EVIDENCE_SCHEMA, isCaptureSchema, findProposeMarkerKey } from "../schema-ids.mjs";

test("writers use the app-baseline ids", () => {
  assert.equal(CAPTURE_SCHEMA, "app-baseline.design-capture/1");
  assert.equal(COMPARISON_SCHEMA, "app-baseline.capture-comparison/1");
  assert.equal(PROPOSE_EVIDENCE_SCHEMA, "app-baseline.propose-evidence/1");
});

test("a capture schema is accepted under the current id and under any other name prefix", () => {
  assert.equal(isCaptureSchema("app-baseline.design-capture/1"), true);
  assert.equal(isCaptureSchema("other-tool.design-capture/1"), true);
  assert.equal(isCaptureSchema("tool9.design-capture/1"), true);
});

test("a capture schema of the wrong kind, version or shape is rejected", () => {
  for (const value of ["x.other/1", "app-baseline.design-capture/2", "app-baseline.design-capture/10", "design-capture/1", ".design-capture/1", "A.design-capture/1", "a.b.design-capture/1", "app-baseline.design-capture/1\n", "", 1, null, undefined, {}]) {
    assert.equal(isCaptureSchema(value), false, JSON.stringify(value));
  }
});

test("the propose marker key is found under any name prefix, only with the marker's shape", () => {
  assert.equal(findProposeMarkerKey({ "app-baseline.propose": { version: 1 } }), "app-baseline.propose");
  assert.equal(findProposeMarkerKey({ "old-name.propose": { version: 1, digest: "ab" } }), "old-name.propose");
  assert.equal(findProposeMarkerKey({ "x.other": { version: 1 } }), undefined, "wrong extension name");
  assert.equal(findProposeMarkerKey({ "x.propose": { version: 2 } }), undefined, "wrong version");
  assert.equal(findProposeMarkerKey({ "x.propose": "yes" }), undefined, "not an object");
  assert.equal(findProposeMarkerKey({ "x.propose": null }), undefined);
  assert.equal(findProposeMarkerKey({ "x.propose": [1] }), undefined);
  assert.equal(findProposeMarkerKey({ propose: { version: 1 } }), undefined, "no prefix");
  assert.equal(findProposeMarkerKey({}), undefined);
  assert.equal(findProposeMarkerKey(undefined), undefined);
});
