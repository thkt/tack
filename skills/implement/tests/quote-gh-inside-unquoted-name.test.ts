/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/quote.ts";

test("no GH-<number> stays outside code after an unquoted mention name", () => {
  for (const input of ["x@aGH-1", "x@a-gh-1"]) {
    const outside = quoteReferences(input).replace(/`[^`]*`/g, "\u0000");
    assert.doesNotMatch(outside, /gh-\d+/i, input);
  }
});
