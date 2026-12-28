import {
  assessment as assessReport,
  application,
  finding,
  failed,
  waived,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

const assess = (verified: string) =>
  assessReport(
    finding,
    { treatment: "quoted", quote_valid: true, current: failed, base: failed },
    {},
    [],
    verified,
  );

test("restating the same measured result does not invalidate a waiver", () => {
  const history = waived(assess("read(null) returned 1"));
  assert.deepEqual(
    application(
      history,
      assess("read(null) => 1"),
      true,
      "unchanged trigger and impact",
    ).inherited,
    { round: 1, key: "1-self-1" },
  );
  assert.equal(
    application(
      history,
      assess("read(null) => 5"),
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
});
test("new evidence in a different caller invalidates a mock-only waiver", () => {
  for (const line of [
    "prod/worker.ts:8 now invokes the null-input branch five times",
    "main.ts observed 5 production calls",
  ]) {
    const change = application(
      waived(assess("")),
      assess(line),
      false,
      "verified new caller",
    );
    assert.equal(change.inherited, undefined);
    assert.match(JSON.stringify(change.confirmed), /verified/);
  }
});
