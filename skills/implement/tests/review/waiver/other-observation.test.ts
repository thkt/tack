import {
  assessment as assessReport,
  application,
  finding,
  failed,
  waived,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("restating an observation about another finding preserves this waiver", () => {
  const assess = (verified: string) =>
    assessReport(
      finding,
      { treatment: "quoted", quote_valid: true, current: failed, base: failed },
      {},
      [],
      verified,
    );
  const history = waived(
    assess("read(null) returned 1\nlockOwner() returned 0"),
  );
  const next = assess("read(null) => 1\nlockOwner() => 0");
  assert.deepEqual(
    application(history, next, true, "unchanged trigger and impact").inherited,
    { round: 1, key: "1-self-1" },
  );
  assert.equal(
    application(
      history,
      assess("read(null) => 5\nlockOwner() => 0"),
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
});
