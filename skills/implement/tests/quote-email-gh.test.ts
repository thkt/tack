/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/filing.ts";

test("an email address whose domain holds gh-<number> has its name quoted", () => {
  assert.equal(quoteReferences("ops@high-1.example.com"), "ops`@high-1`.example.com");
});
