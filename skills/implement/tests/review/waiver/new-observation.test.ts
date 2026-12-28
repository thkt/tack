import { application, assess, failed, finding, waived } from "../_evidence.ts";
import assert from "node:assert/strict";
import test from "node:test";

test("new production occurrences invalidate a mock-only waiver", () => {
  const proof = {
    ...finding.proof,
    content:
      'console.log("production occurrences:", count()); ' +
      finding.proof.content,
  };
  const seen = (n: number) =>
    assess(
      { proof },
      {
        ...failed,
        output: "production occurrences: " + n + "\n" + failed.output,
      },
    );
  const history = waived(seen(0));
  assert.ok(
    application(history, seen(0), true, "unchanged trigger and impact")
      .inherited,
  );
  assert.equal(
    application(history, seen(5), false, "different target or new observation")
      .inherited,
    undefined,
  );
  assert.match(
    JSON.stringify(
      application(history, seen(5), false, "current measurement changed")
        .confirmed,
    ),
    /current/,
  );
});
