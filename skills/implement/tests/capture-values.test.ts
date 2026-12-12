import assert from "node:assert/strict";
import { test } from "node:test";
import { isArray, isRecord, outside } from "../harness/scripts/shared/values.ts";

test("capture config records exclude null, arrays and primitive values", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord("project"), false);
});

test("project dependencies must be an array, not a record", () => {
  assert.equal(isArray([]), true);
  assert.equal(isArray({}), false);
});

test("the parent of the checkout is outside it", () => {
  assert.equal(outside("repo/checkout", "repo"), true);
});

test("only a complete parent segment takes a capture path outside the checkout", () => {
  assert.equal(outside("repo", "repo"), false);
  assert.equal(outside("repo", "repo/..captures"), false);
  assert.equal(outside("repo", "repo/../captures"), true);
});
