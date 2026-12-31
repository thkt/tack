import assert from "node:assert/strict";
import test from "node:test";
import { effective } from "../../../../scripts/review/findings.ts";
import { assess } from "../../fixtures/evidence.ts";

test("confirming one verified duplicate resolves only the same pending question", () => {
  const a = assess();
  const keys = ["1-self-1", "1-independent-1"];
  const record = {
    pending: keys.map((key) => ({ key })),
    evidence: keys.map((key) => ({ key, ...a })),
    decisions: [
      {
        key: keys[0],
        judgment: "require",
        reason: "the agreed order includes this case",
      },
    ],
  };
  const result = effective(record);
  assert.deepEqual(result.required, record.pending);
  assert.deepEqual(result.pending, []);
  record.evidence[1] = {
    key: keys[1],
    ...assess({ condition: "read(1)" }),
    identity: keys[1],
  };
  const separate = effective(record);
  assert.deepEqual(separate.required, [{ key: keys[0] }]);
  assert.deepEqual(separate.pending, [{ key: keys[1] }]);
});
