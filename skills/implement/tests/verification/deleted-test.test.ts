import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assessments } from "./_replies.ts";
import { preparedAt } from "../../scripts/launch-state.ts";
import {
  joinTests,
  pendingVerification,
  verify,
} from "../../scripts/verification/verify.ts";
import {
  editId,
  assertStopped,
  fakeRounds,
  fixture,
  ISSUE_REPLY,
  implementAt,
  prepareVerification,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

const passing = 'test("measured",()=>{});';

test("a correction that deletes a test with an unsupported expectation reaches the recheck without rerunning the deleted file", async () => {
  const f = fixture();
  prepareVerification(f);
  fakeRounds(f, { verify: [{ exit: 1 }] });
  assertStopped(implementAt(f), "verification-failed");
  const root = worktreeOf(f);
  const roles: string[] = [];
  const problem = await verify(
    preparedAt(root)!,
    ISSUE_REPLY.body,
    async (dir, _prompt, role) => {
      roles.push(role);
      if (role === "draft") {
        writeFileSync(join(dir, "known.test.ts"), passing);
        writeFileSync(join(dir, "extra.test.ts"), passing);
      }

      const findings =
        role !== "comparison"
          ? []
          : [
              {
                kind: "test",
                targets: [
                  {
                    path: "extra.test.ts",
                    name: "measured",
                    id: editId("extra.test.ts", passing),
                    replacement: null,
                  },
                ],
                clause: "require",
                example:
                  "extra.test.ts expects an outcome the agreement does not state",
                reason: "unsupported expectation",
                remaining: "remove it",
                paths: ["extra.test.ts"],
              },
            ];
      const result =
        role === "draft" || role === "correction"
          ? {
              expected: "agreed outcome",
              findings,
              changes:
                role === "correction"
                  ? { "extra.test.ts": { replace: [""] } }
                  : undefined,
            }
          : {
              reason: "clause by clause",
              findings,
              assessments: role === "recheck" ? assessments() : undefined,
            };
      return { session_id: role, result: JSON.stringify(result) };
    },
  );
  assert.deepEqual(roles, ["draft", "comparison", "correction", "recheck"]);
  assert.equal(problem, null);
  const prepared = preparedAt(root)!;
  assert.equal(pendingVerification(prepared.stored), false);
  const draft = joinTests(prepared, "implementation");
  assert.ok(!("reason" in draft));
  assert.deepEqual(draft.paths, ["known.test.ts"]);
  assert.equal(existsSync(join(draft.dir, "extra.test.ts")), false);
  const accepted = prepared.stored.verification as {
    history: { execution?: { files: { path: string }[] } };
  };
  assert.deepEqual(
    (accepted.history.execution?.files ?? []).map((file) => file.path),
    [],
  );
});
