import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertSucceeded,
  CLEAN,
  fakeRepairer,
  fakeReviewer,
  FINDING,
  proofImplemented,
  QUOTED,
  repair,
  REPAIR_REPLY,
  reviewOut,
  shaped,
  useLaunchFixture,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

for (const expected of ["3", "4"])
  test(
    "repair distinguishes the original suggestion from confirmed outcome " +
      expected,
    () => {
      const f = proofImplemented();
      const item = {
        ...FINDING,
        ...QUOTED,
        condition: "read(null)",
        action: "return 2",
      };
      const other = {
        ...FINDING,
        ...QUOTED,
        action: "private suggestion",
        evidence: { ...QUOTED.evidence, occurrence: "hypothesis" },
      };
      fakeReviewer(f, {
        ...CLEAN,
        self: { reply: shaped("self", [item, other]) },
      });
      const vote = { expected, observed: "1" };
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({
          initial: {
            self: { ...vote, verification: "trace" },
            independent: { ...vote, verification: "source" },
          },
        }),
      );
      assert.equal(reviewOut(f).verdict, "rejected");
      fakeRepairer(f, REPAIR_REPLY);
      assertSucceeded(repair(f));
      const prompt = readFileSync(join(f.logs, "repair-stdin"), "utf8");
      assert.ok(!prompt.includes("private suggestion"));
      const lines = prompt
        .split("\n")
        .filter((line) => line.startsWith('{"key"'));
      assert.equal(lines.length, 1);
      const line = JSON.parse(lines[0]);
      assert.equal(line.action, "return 2");
      assert.deepEqual(
        line.confirmed.map((v: Record<string, string>) => [
          v.expected,
          v.observed,
          v.verification,
        ]),
        [
          [expected, "1", "trace"],
          [expected, "1", "source"],
        ],
      );
    },
  );
