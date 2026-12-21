import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertSucceeded,
  CLEAN,
  decideFinding,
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
} from "./_launch-fixture.ts";
useLaunchFixture();
for (const selected of ["2", "3"])
  test(
    "repair receives the human resolution of conflicting expectations for outcome " +
      selected,
    () => {
      const f = proofImplemented();
      const item = {
        ...FINDING,
        ...QUOTED,
        condition: "read(null)",
        action: "return 2",
      };
      fakeReviewer(f, {
        ...CLEAN,
        self: {
          reply: shaped("self", [item, { ...item, condition: "read(1)" }]),
        },
      });
      const votes = { self: { expected: "2" }, independent: { expected: "3" } };
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({ initial: votes, reconsider: votes }),
      );
      assert.equal(reviewOut(f).verdict, "rejected");
      assertSucceeded(
        decideFinding(f, "1-self-2", "waive", "unrelated waiver reason"),
      );
      const reason =
        "Only " + selected + " applies under the existing contract";
      assertSucceeded(decideFinding(f, "1-self-1", "require", reason));
      fakeRepairer(f, REPAIR_REPLY);
      assertSucceeded(repair(f));
      const prompt = readFileSync(join(f.logs, "repair-stdin"), "utf8");
      assert.ok(prompt.includes(reason));
      const line = JSON.parse(
        prompt.split("\n").find((line) => line.startsWith('{"key"'))!,
      );
      assert.deepEqual(line.human_require, {
        round: 1,
        key: "1-self-1",
        reason,
      });
      assert.deepEqual(
        line.confirmed.map((v: { expected: string }) => v.expected),
        ["2", "3"],
      );
      assert.ok(!prompt.includes("unrelated waiver reason"));
    },
  );
