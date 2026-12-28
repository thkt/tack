import {
  assessment as assessReport,
  application,
  finding,
  missing,
  waived,
} from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("repairing a separate lock does not reopen the same waived order observation", () => {
  const assess = (verified: string) =>
    assessReport(finding, missing.self.treatments[0], {}, [], verified);
  const history = waived(assess("read(null) => 1\nlockOwner() => 0"));
  for (const line of ["lockOwner() => 1", "lockOwner() returned 2"]) {
    assert.deepEqual(
      application(
        history,
        assess("read(null) => 1\n" + line),
        true,
        "unchanged trigger and impact",
      ).inherited,
      { round: 1, key: "1-self-1" },
    );
  }
  assert.equal(
    application(
      history,
      assess("main.ts:8 observed 5 production calls"),
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
});
