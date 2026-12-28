import { application, assess, finding, waived } from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("renaming the test alone preserves a waiver", () => {
  const named = (name: string, body = finding.proof.content) =>
    assess({
      proof: {
        ...finding.proof,
        content: "test('" + name + "', () => " + body + ")",
      },
    });
  const history = waived(named("reverse"));
  assert.deepEqual(
    application(
      history,
      named("reverse order"),
      true,
      "unchanged trigger and impact",
    ).inherited,
    { round: 1, key: "1-self-1" },
  );
  assert.equal(
    application(
      history,
      named("reverse", "expect(read(1)).toBe(2)"),
      false,
      "different target or new observation",
    ).inherited,
    undefined,
  );
});
