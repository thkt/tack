import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../scripts/launch-state.ts";
import { verify } from "../../scripts/verification/verify.ts";
import {
  planFor,
  assertStopped,
  assertSucceeded,
  fakeGh,
  fakeProvider,
  providerCalls,
  replayFixture,
  fixture,
  ISSUE_REPLY,
  launchRecord,
  run,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";
import {
  question,
  original,
  draft,
  comparison,
  correction,
  recheck,
  setup,
} from "./_no-response.ts";

useLaunchFixture();

const interruptedVerification = replayFixture(() => {
  const state = setup(
    [{ exit: 1 }, { reply: correction }],
    [{ reply: recheck }],
  );
  assertStopped(state.start(), "verification-failed");
  return { ...state.f, state };
});

for (const stage of ["correction", "recheck"])
  for (const reason of ["interrupt", "timeout", "launch"]) {
    test(
      stage + " isolates a " + reason + " after implementation",
      { timeout: 60000 },
      async () => {
        const correcting = stage === "correction";
        const { root, resume, roles, checkTree, record } =
          interruptedVerification().state;
        checkTree(false);
        const dirs: string[] = [];
        const inject = () =>
          verify(preparedAt(root)!, ISSUE_REPLY.body, async (dir) => {
            dirs.push(dir);
            if (dirs.length === 1) {
              writeFileSync(
                join(dir, "known.test.ts"),
                original["known.test.ts"],
              );
              return draft;
            }
            if (dirs.length === 2) return comparison;
            if (!correcting && dirs.length === 3) {
              return correction;
            }
            writeFileSync(join(dir, "abandoned.test.ts"), "partial");
            if (reason === "interrupt") throw new Error("interrupted");
            return reason;
          });
        const expected = () => ({ stage, count: 1, dir: dirs.at(-1), reason });
        if (reason === "interrupt") {
          await assert.rejects(inject(), /interrupted/);
          assert.partialDeepStrictEqual(record().history, {
            phase: correcting ? "compared" : "corrected",
            dir: dirs.at(-1),
          });
        } else {
          const stop = await inject();
          assert.equal(stop?.reason, "verification-technical");
          assert.equal(stop.next?.action, "resume");
          assert.deepEqual(stop.next.args, ["resume", root]);
          assert.ok(stop.next.condition.trim());
          assert.ok(stop.detail.includes(question.example));
          assert.deepEqual(JSON.parse(stop.detail).attempt, expected());
          assert.deepEqual(record().stop, stop);
          assert.deepEqual(record().history.attempts, [expected()]);
        }
        assert.equal(dirs.length, correcting ? 3 : 4);
        assert.deepEqual(roles(), ["verify"]);
        checkTree(false);
        writeFileSync(join(dirs.at(-1)!, "known.test.ts"), "late");
        assertSucceeded(resume());
        assert.deepEqual(record().history.attempts, [expected()]);
        assert.deepEqual(
          roles().filter((role) => ["verify", "compare"].includes(role)),
          correcting ? ["verify", "verify", "compare"] : ["verify", "compare"],
        );
        checkTree(true);
      },
    );
  }

for (const provider of ["codex", "agy"] as const)
  for (const stage of ["correction", "recheck"]) {
    test(
      provider +
        " requires a completed " +
        stage +
        " before classifying the session",
      { timeout: 60000 },
      () => {
        const f = fixture();
        fakeGh(f, ISSUE_REPLY);
        const attempts = [{ id: "sid", incomplete: true }, {}, { id: "sid" }];
        fakeProvider(
          f,
          provider,
          {
            draft: [{ id: "v", body: draft.result, files: original }],
            comparison: [{ id: "c", body: comparison.result }],
            correction:
              stage === "correction"
                ? attempts
                : [{ id: "v2", body: correction.result }],
            recheck: attempts,
            implement: [
              {
                id: "worker",
                body: "finished",
                files: { "CHANGE.md": "done" },
              },
            ],
          },
          `
const stdin = fs.readFileSync(0, "utf8");
const prompt = ${provider === "codex" ? "stdin" : "JSON.parse(stdin).message.content"};
const role = process.env.TACK_LAUNCH_ROLE;
`,
          `
recordCall({});
for (const [path, content] of Object.entries(turn.files ?? {})) fs.writeFileSync(path, content);
const body = turn.body ?? "{";
if ("${provider}" === "codex") {
  if (turn.id) say({ type: "thread.started", thread_id: turn.id });
  say({ type: "item.completed", item: { type: "agent_message", text: body } });
  if (!turn.incomplete) say({ type: "turn.completed" });
} else {
  if (turn.id) say({ event: "init", conversation_id: turn.id });
  say({ event: "result", result: { status: turn.incomplete ? "ERROR" : "SUCCESS", conversation_id: turn.id, response: body } });
}
`,
        );
        const root = worktreeOf(f);
        const args = planFor(f);
        const resume = () => run(f, ["resume", root]);
        const count = () =>
          providerCalls(f, provider).filter((call) => call.role === stage)
            .length;
        for (const [i, reason] of [
          "missing-result",
          "missing-session",
        ].entries()) {
          const stop = assertStopped(
            i ? resume() : run(f, [...args, "--provider", provider]),
            "verification-technical",
            "resume",
          );
          assert.deepEqual((stop.next as { args: string[] }).args, [
            "resume",
            root,
          ]);
          const { attempt, technical } = JSON.parse(String(stop.detail));
          assert.equal(attempt.stage, stage);
          assert.equal(attempt.reason, reason);
          assert.equal(attempt.count, i + 1);
          assert.equal(count(), i + 1);
          if (!i)
            assert.ok(
              technical.includes(
                provider === "codex" ? "no turn.completed" : "status ERROR",
              ),
            );
          const saved = launchRecord(root).verification as {
            history: { attempts: unknown[] };
          };
          assert.deepEqual(saved.history.attempts.at(-1), attempt);
        }
        assert.equal(resume().status, 1);
        assert.equal(count(), 3);
        assert.equal(resume().status, 1);
        assert.equal(count(), 3);
      },
    );
  }
