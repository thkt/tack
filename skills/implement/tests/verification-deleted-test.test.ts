/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import { pendingVerification, verify } from "../scripts/verification.ts";
import { editId, assertStopped, assertSucceeded, fakeGh, fakeRounds, fixture, ISSUE_REPLY, run, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";

useLaunchFixture();

const passing = 'test("measured",()=>{});';

test("a correction that deletes a test with an unsupported expectation reaches the recheck without rerunning the deleted file", async () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { verify: [{ exit: 1 }] });
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  assertStopped(run(f, (plan.next as { args: string[] }).args), "verification-failed");
  const root = worktreeOf(f);
  const roles: string[] = [];
  const problem = await verify(preparedAt(root)!, ISSUE_REPLY.body, async (dir, prompt) => {
    const role = prompt.startsWith("Independent") ? "draft" : prompt.startsWith("Reconsider") ? "correct" : prompt.includes("Recheck once") ? "recheck" : "compare";
    roles.push(role);
    if (role === "draft") {
      writeFileSync(join(dir, "known.test.ts"), passing);
      writeFileSync(join(dir, "extra.test.ts"), passing);
    }
    if (role === "correct") unlinkSync(join(dir, "extra.test.ts"));
    const findings = role !== "compare" ? [] : [{
      kind: "test", targets: [{path:"extra.test.ts", name:"measured", id:editId("extra.test.ts",passing), replacement:null}], clause: "require", example: "extra.test.ts expects an outcome the agreement does not state",
      reason: "unsupported expectation", remaining: "remove it", paths: ["extra.test.ts"],
    }];
    const result = role === "draft" || role === "correct" ? { expected: "agreed outcome", findings } : { reason: "clause by clause", findings };
    return { session_id: role, result: JSON.stringify(result) };
  });
  assert.deepEqual(roles, ["draft", "compare", "correct", "recheck"]);
  assert.equal(problem, null);
  const { stored } = preparedAt(root)!;
  assert.equal(pendingVerification(stored), false);
  const accepted = stored.verification as { paths: string[]; dir: string; history: { execution?: { files: { path: string }[] } } };
  assert.deepEqual(accepted.paths, ["known.test.ts"]);
  assert.equal(existsSync(join(accepted.dir, "extra.test.ts")), false);
  assert.deepEqual((accepted.history.execution?.files ?? []).map(file => file.path), []);
});
