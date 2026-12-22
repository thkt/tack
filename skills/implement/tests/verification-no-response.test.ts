import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assessments } from "./_verification.ts";
import { judged } from "./_judgment.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify } from "../scripts/verification.ts";
import {
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeGh,
  fakeProvider,
  fakeRounds,
  providerCalls,
  replay,
  replayStart,
  fixture,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  worktreeOf,
  type Fixture,
  type Turn,
} from "./_launch-fixture.ts";

useLaunchFixture();

const question = {
  kind: "question",
  clause: "V1",
  example: "save or reject seven",
  reason: "ambiguous",
  remaining: "resolve",
};
const gap = { ...question, kind: "coverage", paths: ["extra.test.ts"] };
const original = { "known.test.ts": sampleTest("known") };
const extra = { "extra.test.ts": sampleTest("extra") };
const draft = {
  session_id: "v",
  result: JSON.stringify({ expected: "known", findings: [] }),
};
const comparison = {
  session_id: "c",
  result: JSON.stringify({ reason: "gap", findings: [question, gap] }),
};
const correction = {
  session_id: "v2",
  result: JSON.stringify({ expected: "fixed", findings: [] }),
};
const recheck = {
  session_id: "c2",
  result: JSON.stringify({
    reason: "resolved",
    findings: [],
    assessments: assessments(2),
  }),
};

const script = (f: Fixture, verify: Turn[], compare: Turn[]) =>
  fakeRounds(f, {
    verify,
    compare,
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });

function setup(verifyTurns: Turn[], compareTurns: Turn[]) {
  const f = replayStart(["no-response"], fixture);
  script(f, verifyTurns, compareTurns);
  const { plan } = f;
  const root = worktreeOf(f);
  const roles = () =>
    roundCalls(f)
      .map((call) => call.role)
      .filter((role) => role !== "implement");
  const start = () => run(f, (plan.next as { args: string[] }).args);
  const resume = () => run(f, ["resume", root]);
  const record = () =>
    launchRecord(root).verification as {
      stop: unknown;
      history: { attempts: unknown[] };
    };
  const checkTree = (joined: boolean) => {
    assert.equal(
      roundCalls(f).filter((call) => call.role === "implement").length,
      1,
    );
    assert.equal(
      readFileSync(join(root, "CHANGE.md"), "utf8"),
      "implement 0\n",
    );
    for (const [path, source] of Object.entries({ ...original, ...extra })) {
      if (joined) assert.equal(readFileSync(join(root, path), "utf8"), source);
      else assert.ok(!existsSync(join(root, path)));
    }
    assert.ok(!existsSync(join(root, "abandoned.test.ts")));
  };
  return { f, root, roles, start, resume, record, checkTree };
}

const absent = [
  { reason: "exit", turn: { exit: 7 } },
  { reason: "missing-result", turn: { reply: { session_id: "empty" } } },
  { reason: "missing-session", turn: { reply: { result: "{}" } } },
  { reason: "missing-result", turn: { reply: {} } },
];

for (const stage of ["correction", "recheck"]) {
  const correcting = stage === "correction";
  const before = correcting
    ? ["verify", "compare"]
    : ["verify", "compare", "verify"];
  const role = correcting ? "verify" : "compare";
  const turnsWith = (turns: Turn[]) => ({
    verify: [
      { files: original, reply: draft },
      ...(correcting ? turns : []),
      { files: extra, reply: correction },
    ],
    compare: [
      { reply: comparison },
      ...(correcting ? [] : turns),
      { reply: recheck },
    ],
  });
  const scenario = (turns: Turn[]) => {
    const { verify, compare } = turnsWith(turns);
    return setup(verify, compare);
  };
  for (const [i, { reason, turn }] of absent.entries()) {
    test(
      stage + " resumes after " + reason + " " + i,
      { timeout: 60000 },
      () => {
        const { root, roles, start, resume, record, checkTree } = scenario([
          { ...turn, files: { "abandoned.test.ts": "partial" } },
        ]);
        const stop = assertStopped(start(), "verification-technical", "resume");
        assert.deepEqual((stop.next as { args: string[] }).args, [
          "resume",
          root,
        ]);
        assert.ok(String(stop.detail).includes(question.example));
        const { attempt } = JSON.parse(String(stop.detail));
        assert.deepEqual(attempt, {
          stage,
          count: 1,
          dir: attempt.dir,
          reason,
          ...(reason === "exit" ? { code: 7 } : {}),
        });
        assert.equal(
          readFileSync(join(attempt.dir, "abandoned.test.ts"), "utf8"),
          "partial",
        );
        const saved = record();
        assert.deepEqual(saved.stop, {
          reason: stop.reason,
          detail: stop.detail,
          next: stop.next,
        });
        assert.deepEqual(saved.history.attempts, [attempt]);
        assert.deepEqual(roles(), [...before, role]);
        checkTree(false);
        writeFileSync(join(attempt.dir, "known.test.ts"), "late");
        assertSucceeded(resume());
        assert.deepEqual(record().history.attempts, [attempt]);
        assert.deepEqual(roles().slice(0, 5), [
          ...before,
          role,
          role,
          ...(correcting ? ["compare"] : []),
        ]);
        checkTree(true);
      },
    );
  }

  test(
    stage + " preflight preserves the exchange and completed implementation",
    () => {
      const blocked = {
        session_id: "blocked",
        result: '{"preflight":"bun-lint"}',
      };
      const { start, resume, roles, record, checkTree } = scenario([
        { reply: blocked },
      ]);
      const stop = assertStopped(start(), "check-environment", "resume");
      assert.match(String(stop.detail), new RegExp(stage + ".*bun-lint"));
      assert.equal(record().history.attempts, undefined);
      checkTree(false);
      assertSucceeded(resume());
      assert.deepEqual(roles().slice(0, 5), [
        ...before,
        role,
        role,
        ...(correcting ? ["compare"] : []),
      ]);
      checkTree(true);
    },
  );

  const valid = correcting ? correction : recheck;
  for (const [fault, turn] of Object.entries<Turn>({
    malformed: { reply: { ...valid, result: "{" } },
    incomplete: { reply: { ...valid, result: "{}" } },
    reused: { reply: { ...valid, session_id: "v" } },
    rewrite: {
      reply: valid,
      files: { "known.test.ts": sampleTest("rewritten") },
    },
    scope: { reply: valid, files: { "source.ts": "out of scope" } },
  })) {
    test(stage + " consumes a returned response with " + fault, async () => {
      const { start, resume, roles, worktree } = judged(turnsWith([turn]));
      const consumed = async (act: typeof start) => {
        assert.equal((await act()).status, 1);
        assert.deepEqual(roles(), [...before, role]);
        for (const path of ["known.test.ts", "extra.test.ts"])
          assert.ok(!existsSync(join(worktree, path)));
      };
      await consumed(start);
      await consumed(resume);
    });
  }
}

const beforeRetry = replay(() => {
  const arranged = setup([{ exit: 1 }], []);
  assertStopped(arranged.start(), "verification-failed");
  return arranged;
});

for (const stage of ["correction", "recheck"])
  for (const reason of ["interrupt", "timeout", "launch"]) {
    test(
      stage + " isolates a " + reason + " after implementation",
      { timeout: 60000 },
      async () => {
        const correcting = stage === "correction";
        const { f, root, resume, roles, checkTree, record } = beforeRetry();
        script(
          f,
          [{ exit: 1 }, { files: extra, reply: correction }],
          [{ reply: recheck }],
        );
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
              writeFileSync(join(dir, "extra.test.ts"), extra["extra.test.ts"]);
              return correction;
            }
            writeFileSync(join(dir, "abandoned.test.ts"), "partial");
            if (reason === "interrupt") throw new Error("interrupted");
            return reason;
          });
        const expected = () => ({ stage, count: 1, dir: dirs.at(-1), reason });
        if (reason === "interrupt")
          await assert.rejects(inject(), /interrupted/);
        else {
          const stop = await inject();
          assert.equal(stop?.reason, "verification-technical");
          assert.equal(stop.next?.action, "resume");
          assert.deepEqual(stop.next.args, ["resume", root]);
          assert.ok(stop.next.instruction.trim());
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

test(
  "both stages preserve failures in order and restart their own count",
  { timeout: 60000 },
  () => {
    const { root, roles, start, resume, record, checkTree } = setup(
      [
        { files: original, reply: draft },
        { exit: 1 },
        { exit: 2 },
        { files: extra, reply: correction },
      ],
      [{ reply: comparison }, { exit: 3 }, { reply: recheck }],
    );
    const attempts = [];
    for (const [i, role] of ["verify", "verify", "compare"].entries()) {
      const stop = assertStopped(
        i ? resume() : start(),
        "verification-technical",
        "resume",
      );
      assert.deepEqual((stop.next as { args: string[] }).args, [
        "resume",
        root,
      ]);
      const { attempt } = JSON.parse(String(stop.detail));
      attempts.push({
        stage: role === "verify" ? "correction" : "recheck",
        count: i === 2 ? 1 : i + 1,
        dir: attempt.dir,
        reason: "exit",
        code: i + 1,
      });
      assert.deepEqual(attempt, attempts.at(-1));
      assert.deepEqual(record().history.attempts, attempts);
      assert.deepEqual(
        roles(),
        ["verify", "compare", "verify", "verify", "verify", "compare"].slice(
          0,
          [3, 4, 6][i],
        ),
      );
      checkTree(false);
    }
    assertSucceeded(resume());
    assert.deepEqual(record().history.attempts, attempts);
    checkTree(true);
  },
);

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
                : [{ id: "v2", body: correction.result, files: extra }],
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
fs.appendFileSync(log, role + " {}\\n");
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
        const plan = assertSucceeded(
          run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
        );
        const resume = () => run(f, ["resume", root]);
        const count = () =>
          providerCalls(f, provider).filter((call) => call.role === stage)
            .length;
        for (const [i, reason] of [
          "missing-result",
          "missing-session",
        ].entries()) {
          const stop = assertStopped(
            i
              ? resume()
              : run(f, [
                  ...(plan.next as { args: string[] }).args,
                  "--provider",
                  provider,
                ]),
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

test("a restored baseline cannot reopen a submitted recheck or clear unresolved evidence", () => {
  const blocked = { session_id: "blocked", result: '{"preflight":"baseline"}' };
  const remaining = [
    question,
    gap,
    { ...question, kind: "technical", example: "assertion failed" },
  ];
  const final = {
    ...recheck,
    result: JSON.stringify({
      reason: "still open",
      findings: remaining,
      assessments: assessments(2, 2),
    }),
  };
  const { start, resume, roles } = setup(
    [
      { files: original, reply: draft },
      { files: extra, reply: correction },
    ],
    [{ reply: comparison }, { reply: blocked }, { reply: final }],
  );
  assertStopped(start(), "check-environment", "resume");
  const stop = assertStopped(resume(), "verification-conflict", "ask");
  assert.deepEqual(JSON.parse(String(stop.detail)).pending, remaining);
  const completed = roles();
  assertStopped(resume(), "verification-conflict", "ask");
  assert.deepEqual(roles(), completed);
});
