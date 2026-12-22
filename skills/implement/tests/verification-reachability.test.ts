/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { reject, scenario } from "./_verification.ts";
import {
  assertStopped,
  assertSucceeded,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import { judged } from "./_judgment.ts";

useLaunchFixture();

for (const style of ["expect", "strict", "require"])
  for (const mode of [
    "target",
    "partial target",
    "partial kept",
    "partial conflict",
    "partial conflict returns",
    "repair returns",
    "base failure",
    "partial addition",
    "product throws",
    "product removed",
  ]) {
    if (
      style === "require" &&
      !["base failure", "partial addition", "product throws"].includes(mode)
    )
      continue;
    test("joined assertion reachability " + mode + " " + style, async () => {
      const { args, partial, repair, skipped } = scenario(mode, style);
      const judgment = judged(...args);
      let result = await judgment.start();
      if (partial) {
        assertStopped(result, "verification-technical");
        result = await judgment.resume();
      }
      if (repair) {
        assertSucceeded(result);
        assert.equal(judgment.integration()?.outcome, "repair");
        result = await judgment.repair();
      }
      if (skipped) reject(assertStopped(result, "verification-technical"));
      else {
        assertSucceeded(result);
        assert.equal(judgment.integration()?.outcome, "review");
      }
    });
  }
