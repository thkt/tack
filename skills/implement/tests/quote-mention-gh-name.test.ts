/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/quote.ts";

test("quoteReferences treats gh-<digits> inside a mention name as part of the name and quotes that name after a letter", () => {
  assert.equal(quoteReferences("user@high-1.com"), "user`@high-1`.com");
  assert.equal(quoteReferences("x@foogh-1"), "x`@foogh-1`");
});
