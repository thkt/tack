/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { verificationDecision } from "../scripts/verification.ts";

test("either side can prevent acceptance even with a test patch", () => {
  for (const tests of [false, true]) {
    for (const [doubt, objection] of [[true, false], [false, true], [true, true]]) {
      assert.equal(verificationDecision(doubt, objection, false, tests), "reconsider");
      assert.equal(verificationDecision(doubt, objection, true, tests), "stop");
    }
  }
});

test("agreement requires tests, including after pre-test clarification", () => {
  for (const reconsidered of [true, false]) {
    assert.equal(verificationDecision(false, false, reconsidered, false), reconsidered ? "missing" : "reconsider");
    assert.equal(verificationDecision(false, false, reconsidered, true), "accept");
  }
});
