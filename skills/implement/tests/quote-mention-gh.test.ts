/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/filing.ts";

test("a mention whose name starts with gh-<number> is quoted as one word", () => {
  assert.equal(quoteReferences("ping @gh-1 now"), "ping `@gh-1` now");
});
