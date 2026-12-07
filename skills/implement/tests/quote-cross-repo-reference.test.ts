/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/filing.ts";

test("a cross-repository reference such as thkt/tack#83 leaves no #number outside code", () => {
  const quoted = quoteReferences("see thkt/tack#83 for the filing");
  assert.doesNotMatch(quoted.replace(/`[^`]*`/g, ""), /#\d+/);
});
