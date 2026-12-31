import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  assertSucceeded,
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
} from "../../fixtures/launcher.ts";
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
        independent: {
          reply: shaped("review", [item, { ...item, condition: "read(1)" }]),
        },
      });
      const evaluations = {
        judgment: "human-decision",
        question: "Which value applies?",
        expected: selected,
      };
      writeFileSync(
        join(f.logs, "assessment.json"),
        JSON.stringify({ initial: evaluations }),
      );
      assert.equal(reviewOut(f).verdict, "rejected");
      assertSucceeded(
        decideFinding(f, "1-independent-2", "waive", "unrelated waiver reason"),
      );
      const reason =
        "Only " + selected + " applies under the existing contract";
      assertSucceeded(decideFinding(f, "1-independent-1", "require", reason));
      fakeRepairer(f, REPAIR_REPLY);
      assertSucceeded(repair(f));
      const prompt = readFileSync(join(f.logs, "repair-stdin"), "utf8");
      assert.ok(prompt.includes(reason));
      const line = JSON.parse(
        prompt.split("\n").find((line) => line.startsWith('{"key"'))!,
      );
      assert.deepEqual(line.human_require, {
        round: 1,
        key: "1-independent-1",
        reason,
      });
      assert.deepEqual(
        line.confirmed.map((v: { expected: string }) => v.expected),
        [selected],
      );
      assert.ok(!prompt.includes("unrelated waiver reason"));
    },
  );
