/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import {
  joinTests,
  pendingVerification,
  verify,
} from "../scripts/verification.ts";
import {
  assertStopped,
  assertSucceeded,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  ISSUE_REPLY,
  run,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const stages = ["draft", "comparison", "correction", "recheck"];
const faults = [
  "launch",
  "timeout",
  "invalid",
  "scope",
  "unavailable",
  "changed",
  "mixed",
  "interrupt",
];
const question = (example: string) => ({
  kind: "question",
  clause: "require",
  example,
  reason: "save or reject",
  remaining: "confirm",
});
const file = "known.test.ts";
const passing = 'import test from "node:test"; test("measured",()=>{});\n';

for (const [index, stage] of stages.entries())
  for (const fault of faults) {
    test(stage + " / " + fault, async () => {
      const f = fixture();
      fakeGh(f, ISSUE_REPLY);
      fakeRounds(f, { verify: [{ exit: 1 }] });
      const plan = assertSucceeded(
        run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
      );
      assertStopped(
        run(f, (plan.next as { args: string[] }).args),
        "verification-failed",
      );
      const root = worktreeOf(f);
      const state = () => preparedAt(root)!;
      const markers = new Set<string>();
      const dirs: string[] = [];
      const counts = [0, 0, 0, 0];
      const attempt = async () =>
        verify(state(), ISSUE_REPLY.body, async (dir, _prompt, role) => {
          const n = ["draft", "comparison", "correction", "recheck"].indexOf(
            role,
          );
          assert.notEqual(n, -1);
          counts[n]!++;
          const hit = n === index;
          if (hit) dirs.push(dir);
          if (hit && fault === "interrupt" && counts[n] === 1)
            throw new Error("interrupted");
          if (hit && (fault === "launch" || fault === "timeout")) return fault;
          if (n === 0) writeFileSync(join(dir, file), passing);
          if (n === 2) writeFileSync(join(dir, "added.test.ts"), passing);
          if (hit && ["scope", "mixed"].includes(fault))
            writeFileSync(join(dir, "source.ts"), "changed");
          const marker = "evidence-" + n;
          markers.add(marker);
          const findings: unknown[] = [question(marker)];
          if (hit && fault === "invalid") findings.push({});
          if (hit && (fault === "unavailable" || fault === "mixed")) {
            markers.add("missing-version");
            findings.push({
              ...question("missing-version"),
              kind: "technical",
            });
          }
          if (hit && fault === "changed")
            git(
              dir,
              "-c",
              "user.name=test",
              "-c",
              "user.email=test@example.com",
              "commit",
              "--allow-empty",
              "-qm",
              "moved",
            );
          const result =
            n % 2
              ? { reason: marker, findings }
              : { expected: marker, findings };
          return {
            session_id: n + "-" + counts[n],
            result: JSON.stringify(result),
          };
        });
      if (fault === "interrupt") await assert.rejects(attempt(), /interrupted/);
      for (let pass = 0; pass < 2; pass++) {
        const problem = await attempt();
        assert.ok(problem);
        const prepared = state();
        const { stop, ...record } = prepared.stored.verification as Record<
          string,
          unknown
        >;
        const history = JSON.stringify(record);
        if (fault === "launch" || fault === "timeout")
          assert.ok(problem.detail.includes(fault));
        if (fault === "launch" || fault === "timeout")
          assert.ok(JSON.stringify(stop)?.includes(fault));
        for (const marker of markers) {
          assert.ok(history.includes(marker), "history " + marker);
          assert.ok(problem.detail.includes(marker), "stop " + marker);
        }
        if (index === 3) assert.ok(history.includes("measured"));
        if (history.includes('"verified":true'))
          assert.ok(problem.detail.includes("measured"));
        assert.ok(pendingVerification(prepared.stored));
        assert.ok(joinTests(prepared, "implementation"));
        if (index >= 2 && ["launch", "timeout", "interrupt"].includes(fault)) {
          const interrupted = fault === "interrupt";
          const count = interrupted ? 1 : pass + 1;
          assert.equal(counts[index], interrupted ? 2 : count);
          assert.equal(new Set(dirs).size, dirs.length);
          const attempts = (record.history as { attempts: unknown[] }).attempts;
          if (!interrupted) {
            assert.equal(problem.reason, "verification-technical");
            assert.equal(problem.next?.action, "resume");
            assert.deepEqual(problem.next?.args, ["resume", root]);
            assert.ok(problem.next?.instruction.trim());
            assert.deepEqual(stop, problem);
            assert.deepEqual(
              JSON.parse(problem.detail).attempt,
              attempts.at(-1),
            );
          }
          assert.deepEqual(
            attempts,
            dirs
              .slice(0, count)
              .map((dir, i) => ({ stage, count: i + 1, dir, reason: fault })),
          );
        } else assert.ok(counts[2]! <= 1 && counts[3]! <= 1);
      }
      assert.ok(counts[index]! > 0);
    });
  }
