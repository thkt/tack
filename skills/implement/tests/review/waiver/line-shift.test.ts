import assert from "node:assert/strict";
import test from "node:test";
import { application, assess, waived } from "../_evidence.ts";

test("moving the same finding down one line preserves a confirmed waiver", () => {
  const prior = waived(assess());
  assert.ok(
    application(
      prior,
      assess({ location: "queue.ts:2" }),
      true,
      "same operation after insertion",
    ).inherited,
  );
  assert.equal(
    application(
      prior,
      assess({ location: "other.ts:1" }),
      false,
      "different operation",
    ).inherited,
    undefined,
  );
});
