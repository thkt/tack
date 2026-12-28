import { setup, stubBun } from "./_verification.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assessments, rechecked } from "./_replies.ts";
import { preparedAt } from "../../scripts/launch-state.ts";
import { verify } from "../../scripts/verification/verify.ts";
import {
  checkedPackage,
  editId,
  assertNoReview,
  assertStopped,
  assertSucceeded,
  commitToBase,
  moveBaseToParent,
  CLEAN_REVIEWS,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  startIssue,
  planFor,
  worktreeOf,
  roundWorker,
} from "../fixtures/_launch-fixture.ts";

import {
  launch,
  blocking,
  response,
  accepted,
  assessment,
  clarification,
  readLog,
} from "./_workers.ts";
useLaunchFixture();
for (const waiting of ["implement", "verify"]) {
  test(
    `while ${waiting} waits the other side can finish and both reach review once`,
    { timeout: 60000 },
    () => {
      const { f, root, roles } = launch({
        implement: [
          {
            ...IMPLEMENTED,
            files: { "package.json": "{}", "bun.lock": "{}" },
            reply: { session_id: "s-1", result: "finished-private-answer" },
          },
        ],
      });
      stubBun(
        f,
        `case "$PWD" in
 */verification-*)
  if [ ! -f "$LOGS/released" ]; then exit 1; fi
  if [ "$1" = install ] && [ -f CHANGE.md ] && [ ! -f .git/implementation.patch ]; then echo install >> "$LOGS/branch-done"; fi
  if [ "$1" = test ] && [ -f result.test.ts ] && [ ! -f CHANGE.md ]; then echo test >> "$LOGS/independent-run-done"; fi;;
esac`,
      );
      roundWorker(f, blocking(waiting));
      const outcome = run(f, ["resume", root], { LAUNCH_TEST_JOBS: "2" });
      assertSucceeded(outcome);
      const log = (name: string) =>
        readFileSync(join(f.logs, name), "utf8").trim();
      assert.equal(log("branch-done"), "install");
      assert.equal(log("independent-run-done"), "test");
      assert.notEqual(log("verify-cwd"), log("implement-cwd"));
      for (const side of ["verify", "implement"])
        assert.equal(log(side + "-head"), launchRecord(root).base);
      assert.doesNotMatch(
        log("verify-0-stdin"),
        /implement 0|finished-private-answer/,
      );
      assert.equal(
        readFileSync(join(root, "result.test.ts"), "utf8"),
        sampleTest("verify 0"),
      );
      assert.equal(
        readFileSync(join(root, "CHANGE.md"), "utf8"),
        "implement 0\n",
      );
      assert.equal(git(root, "status", "--porcelain"), "");
      assert.deepEqual(roles().sort(), [
        "compare",
        "implement",
        "independent",
        "self",
        "verify",
      ]);
      assert.ok(
        existsSync(join(f.logs, "released")),
        `the other worker did not finish while ${waiting} was waiting`,
      );
    },
  );
}

test("independent comparison edited during measurement cannot authorize integration", () => {
  const { f, start, roles, worktree } = setup({}, true);
  stubBun(
    f,
    'if [ "$1" = test ] && [ "$2" = ./result.test.ts ] && [ ! -f .git/implementation.patch ]; then echo altered > mutation.txt; fi',
  );
  const stop = assertStopped(start(), "verification-technical");
  assert.match(String(stop.detail), /Tests changed the copy/);
  assertNoReview(roles());
  assert.equal(existsSync(join(f.logs, "mapping-input")), false);
  assert.equal(launchRecord(worktree).integration, undefined);
});

test(
  "verification interruption retains the completed implementation across resume",
  { timeout: 60000 },
  () => {
    const files = { "result.test.ts": sampleTest("retry") };
    const reply = {
      session_id: "retry",
      result: JSON.stringify({ expected: "observable outcome", findings: [] }),
    };
    const { f, root, roles, start } = launch({
      verify: [{ exit: 1 }, { files, reply }],
    });
    roundWorker(f, blocking("verify"));
    assertStopped(start(), "verification-failed", "ask");
    assert.deepEqual(roles().sort(), ["implement", "verify"]);
    const change = () => readFileSync(join(root, "CHANGE.md"), "utf8");
    assert.equal(change(), "implement 0\n");
    assertSucceeded(run(f, ["resume", root]));
    assert.deepEqual(roles().sort(), [
      "compare",
      "implement",
      "independent",
      "self",
      "verify",
      "verify",
    ]);
    assert.equal(change(), "implement 0\n");
    assert.equal(
      readFileSync(join(root, "result.test.ts"), "utf8"),
      files["result.test.ts"],
    );
  },
);

for (const drift of ["A to B to A", "base only"]) {
  test(
    `late verification after ${drift} cannot replace current state`,
    { timeout: 60000 },
    async () => {
      const f = fixture();
      commitToBase(f, { "version.txt": "second" });
      const interrupt = (body: string) => {
        fakeGh(f, { ...ISSUE_REPLY, body });
        return startIssue(f);
      };
      fakeRounds(f, {
        verify: [{ exit: 1 }, { exit: 1 }, { exit: 1 }],
        implement: [IMPLEMENTED],
      });
      const body = ISSUE_REPLY.body;
      assertStopped(interrupt(body), "verification-failed", "ask");
      const root = worktreeOf(f);
      const old = preparedAt(root)!;
      let snapshot: Record<string, unknown> | undefined;
      let submitted = false;
      await verify(old, body, async (dir) => {
        if (submitted) return "late assessment";
        submitted = true;
        writeFileSync(join(dir, "obsolete.test.ts"), sampleTest("obsolete"));
        if (drift === "base only") {
          moveBaseToParent(f);
          assert.notEqual(preparedAt(root)!.launch.base, old.launch.base);
        } else {
          assertStopped(
            interrupt(body + " changed"),
            "verification-failed",
            "ask",
          );
          assertStopped(interrupt(body), "verification-failed", "ask");
          assert.equal(
            roundCalls(f).filter((call) => call.role === "verify").length,
            3,
          );
        }
        if (drift !== "base only") {
          let drafted = false;
          await verify(preparedAt(root)!, body, async (current) => {
            if (drafted) return "comparison pending";
            drafted = true;
            writeFileSync(
              join(current, "current.test.ts"),
              sampleTest("current"),
            );
            return {
              session_id: "current",
              result: JSON.stringify({ expected: "current", findings: [] }),
            };
          });
        }
        snapshot = launchRecord(root);
        if (drift !== "base only")
          assert.partialDeepStrictEqual(snapshot.verification, {
            history: { original: { paths: ["current.test.ts"] } },
          });
        return {
          session_id: "obsolete",
          result: JSON.stringify({ expected: "obsolete", findings: [] }),
        };
      });
      const before = snapshot as Record<string, unknown> | undefined;
      assert.ok(before);
      const after = launchRecord(root);
      assert.equal(after.base, before.base);
      assert.deepEqual(after.verification, before.verification);
    },
  );
}

test(
  "neither reviewer starts while both edits to the same test await integration",
  { timeout: 60000 },
  () => {
    const files = { "result.test.ts": sampleTest("implementation") };
    const { root, start, roles } = launch({
      implement: [{ ...IMPLEMENTED, files }],
    });
    assertStopped(start(), "test-conflict");
    assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
    const record = launchRecord(root).verification as {
      history: { original: { dir: string } };
    };
    assert.equal(
      readFileSync(join(record.history.original.dir, "result.test.ts"), "utf8"),
      sampleTest("verify 0"),
    );
    assert.equal(
      readFileSync(join(root, "result.test.ts"), "utf8"),
      files["result.test.ts"],
    );
  },
);

for (const correct of [true, false]) {
  test(
    `same summary, rounds 1,2,4 initially expect stop=${correct}: keep the stopping assertion at integration`,
    { timeout: 60000 },
    () => {
      const f = fixture();
      const clause =
        "同じ合意、同じ行で新たな反例が3巡あれば停止。成功した巡は除外し、連続は問わない。";
      const body = "## 範囲\n\n- " + clause;
      fakeGh(f, { ...ISSUE_REPLY, body });
      commitToBase(f, {
        "settling.ts":
          'export const stops = (rounds: string[]) => rounds.filter(r => r === "fails").length >= 3;\n',
        ...checkedPackage("bun test"),
      });
      stubBun(f);
      const path = "gap.test.ts";
      const source = (
        stop: boolean,
      ) => `import { test, expect } from "bun:test";
import { stops } from "./settling";
test("gap", () => expect(stops(["fails","fails","passes","fails"])).toBe(${stop}));
`;
      const issue = {
        kind: correct ? "summary" : "test",
        clause,
        example: "1,2,4 stop vs continue",
        reason: "round 3 is excluded",
        remaining: correct ? "clarify summary" : "expect true",
        paths: correct ? [] : [path],
        targets: correct
          ? undefined
          : [
              {
                path,
                name: "gap",
                id: editId(
                  path,
                  source(false),
                  'expect(stops(["fails","fails","passes","fails"])).toBe(false)',
                ),
              },
            ],
      };
      const answer = (session_id: string, result: object) => ({
        reply: { session_id, result: JSON.stringify(result) },
      });
      fakeRounds(f, {
        implement: [IMPLEMENTED],
        ...CLEAN_REVIEWS,
        verify: [
          {
            files: { [path]: source(correct) },
            ...answer("author", {
              expected: "連続する3巡で停止",
              findings: [],
            }),
          },
          {
            ...answer("revision", {
              expected: clause,
              findings: [],
              changes: correct
                ? undefined
                : {
                    [path]: {
                      replace: [
                        'expect(stops(["fails","fails","passes","fails"])).toBe(true)',
                      ],
                    },
                  },
            }),
          },
        ],
        compare: [
          answer("comparison", { reason: issue.reason, findings: [issue] }),
          answer("recheck", {
            reason: "1,2,4 stop",
            findings: [],
            assessments: assessments(),
          }),
        ],
      });
      const result = startIssue(f);
      const prompt = readFileSync(join(f.logs, "compare-0-stdin"), "utf8");
      const data = JSON.parse(prompt.trim().split("\n").at(-1)!);
      assert.equal(data.body, body);
      assert.ok(
        data.patch.includes(source(correct).trim().split("\n").at(-1)!),
      );
      assertSucceeded(result);
      assert.equal(
        readFileSync(join(worktreeOf(f), path), "utf8"),
        source(true),
      );
    },
  );
}

test("verification retry and summary reconsideration remain isolated from completed implementation", () => {
  const files = {
    "ten.test.ts":
      'import { test, expect } from "bun:test"; test("ten", () => expect(10 <= 10).toBe(true));',
  };
  const { f, root, start } = launch({
    implement: [
      {
        files: { "private.ts": "export const delta = 'patch-secret';" },
        reply: { session_id: "private", result: "plan-secret reading-secret" },
      },
    ],
    verify: [
      { exit: 1 },
      { files, reply: accepted("draft") },
      { reply: accepted("revision") },
    ],
    compare: [assessment("first", [clarification]), rechecked("second")],
  });
  roundWorker(f, {
    ...blocking("verify"),
    beforeReply: `
if (role === "verify" || role === "compare") {
  const tree = require("node:child_process").execFileSync("git", ["status", "--porcelain"]).toString();
  fs.writeFileSync(logs + "/" + role + index, JSON.stringify([args, stdin, tree, fs.existsSync("private.ts")]));
}
`,
  });
  assertStopped(start(), "verification-failed", "ask");
  assertSucceeded(run(f, ["resume", root]));
  for (const name of ["verify0", "verify1", "verify2", "compare0"]) {
    const record = readLog(f, name);
    assert.doesNotMatch(
      record,
      /plan-secret|reading-secret|patch-secret|private\.ts/,
    );
    assert.equal(JSON.parse(record)[3], false);
  }
  assert.match(readFileSync(join(root, "private.ts"), "utf8"), /patch-secret/);
  assert.equal(
    roundCalls(f).filter((call) => call.role === "implement").length,
    1,
  );
  assert.ok(
    roundCalls(f).findIndex((call) => call.role === "implement") <
      roundCalls(f).findLastIndex((call) => call.role === "verify"),
  );
  assert.ok(existsSync(join(f.logs, "released")));
});

test("equal rules remain a question after exchange without a patch and on resume", () => {
  const f = fixture();
  const body = "## 範囲\n\n- Accept input 7.\n- Reject input 7.";
  fakeGh(f, { ...ISSUE_REPLY, body });
  const question = {
    kind: "question",
    clause: body,
    example: "accept or reject input 7",
    reason: "equal priority",
    remaining: "choose one outcome",
    paths: [],
  };
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
    verify: ["first", "second"].map((id) => ({
      reply: response(id, { expected: "", findings: [question] }),
    })),
    compare: [assessment("c1", [question]), rechecked("c2", 1, question)],
  });
  const args = planFor(f);
  const root = worktreeOf(f);
  for (const request of [args, ["resume", root]]) {
    const result = run(f, request);
    assertStopped(result, "verification-conflict", "ask");
    const stop = (
      launchRecord(root).verification as {
        stop: { reason: string; detail: string; next: { action: string } };
      }
    ).stop;
    assert.equal(stop.reason, "verification-conflict");
    assert.equal(stop.next.action, "ask");
    assert.match(stop.detail, /accept or reject input 7/);
    assert.deepEqual(
      roundCalls(f)
        .map((call) => call.role)
        .filter((role) => role !== "implement"),
      ["verify", "compare", "verify", "compare"],
    );
  }
  const author = readLog(f, "verify-0-stdin");
  const editor = readLog(f, "verify-1-stdin");
  const comparison = readLog(f, "compare-0-stdin");
  const recheck = readLog(f, "compare-1-stdin");
  assert.match(author, /new test file by default/);
  assert.match(editor, /edits[.]append/);
  assert.match(editor, /edits[.]targets/);
  assert.doesNotMatch(editor, /new test file by default/);
  assert.doesNotMatch(comparison + editor, /sites PATH|UTF-8 offsets|site id/);
  assert.doesNotMatch(recheck, /sites PATH|For replace omit replacement/);
  assert.match(author, /Run your added or changed tests/);
  assert.doesNotMatch(editor, /Run your added or changed tests/);
  assert.match(
    editor,
    /launcher installs dependencies and measures changed tests/,
  );
  for (const writer of [author, editor])
    assert.match(writer, /repository formatter/);
  for (const reader of [comparison, recheck]) {
    assert.match(reader, /Do not edit/);
    assert.doesNotMatch(
      reader,
      /Run (the independent|your added or changed) tests/,
    );
  }
  for (const input of [comparison, editor, recheck]) {
    assert.match(input, /Accept input 7/);
    assert.match(input, /Reject input 7/);
  }
});

test("unread agreement, interrupted verification and blocked integration resume different work", () => {
  const unread = launch();
  fakeGh(unread.f, null);
  assertStopped(unread.start(), "issue-unreadable");
  assert.deepEqual(unread.roles(), []);
  const initial = existsSync(unread.root)
    ? launchRecord(unread.root)
    : undefined;
  fakeGh(unread.f, ISSUE_REPLY);
  assertSucceeded(
    initial ? run(unread.f, ["resume", unread.root]) : unread.start(),
  );
  assert.deepEqual(unread.roles().sort(), [
    "compare",
    "implement",
    "independent",
    "self",
    "verify",
  ]);

  const files = { "result.test.ts": sampleTest("retry") };
  const interrupted = launch({
    verify: [{ exit: 1 }, { files, reply: accepted("retry") }],
  });
  assertStopped(interrupted.start(), "verification-failed");
  const pending = launchRecord(interrupted.root);
  assert.notDeepEqual(pending.verification, initial?.verification);
  assertSucceeded(run(interrupted.f, ["resume", interrupted.root]));
  assert.deepEqual(interrupted.roles().sort(), [
    "compare",
    "implement",
    "independent",
    "self",
    "verify",
    "verify",
  ]);

  const blocked = launch({ implement: [{ ...IMPLEMENTED, files }] });
  assertStopped(blocked.start(), "test-conflict");
  const conflict = launchRecord(blocked.root);
  assert.match(
    (conflict.verification as { history: { original: { patch: string } } })
      .history.original.patch,
    /verify 0/,
  );
  assert.notDeepEqual(conflict.verification, pending.verification);
  assertStopped(run(blocked.f, ["resume", blocked.root]), "test-conflict");
  assert.deepEqual(blocked.roles().sort(), ["compare", "implement", "verify"]);
});
