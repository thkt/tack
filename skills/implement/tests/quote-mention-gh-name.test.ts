/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/filing.ts";

test("quoteReferences treats gh-<digits> inside a mention name as part of the name and quotes that name after a letter", () => {
  assert.equal(quoteReferences("user@high-1.com"), "user`@high-1`.com");
  assert.equal(quoteReferences("x@foogh-1"), "x`@foogh-1`");
  assert.equal(quoteReferences("@gh-1"), "`@gh-1`");
  assert.equal(quoteReferences("@foogh-12x"), "`@foogh-12x`");
});
