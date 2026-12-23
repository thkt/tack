import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { assessments, rechecked } from "./_verification-replies.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { verify } from "../scripts/verification.ts";
import {
  checkedPackage,
  editId,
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
  replayVerification,
  replayFixture,
  replayStart,
  outputOf,
  worktreeOf,
  type Script,
} from "./_launch-fixture.ts";

useLaunchFixture();

function launch(script: Script = {}) {
  const f = replayVerification(["parallel"], fixture);
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS, ...script });
  const root = worktreeOf(f);
  const roles = () => roundCalls(f).map((call) => call.role);
  const start = () => run(f, ["resume", root]);
  return { f, root, roles, start };
}

function blockWorker(
  f: ReturnType<typeof fixture>,
  waiting: string,
  ready?: string,
) {
  const child = join(f.bin, "claude");
  const signal = ready ?? (waiting === "implement" ? "compare" : "implement");
  const marker = join(f.logs, "released");
  const hook = `
if (role === "verify" || role === "implement") {
  fs.writeFileSync(logs + "/" + role + "-cwd", process.cwd());
  fs.writeFileSync(logs + "/" + role + "-head", require("node:child_process").execFileSync("git", ["rev-parse","HEAD"]));
}
if (role === "${waiting}") {
  const end = Date.now() + 5000;
  while (!fs.existsSync(logs + "/${signal}-done") && Date.now() < end) Bun.sleepSync(25);
  if (fs.existsSync(logs + "/${signal}-done")) fs.writeFileSync(logs + "/released", role);
}
`;
  const stub = readFileSync(child, "utf8");
  assert.ok(
    stub.includes("const role = roleOf();") &&
      stub.includes("process.exit(turn.exit || 0);"),
  );
  writeFileSync(
    child,
    stub
      .replace("const role = roleOf();", (prefix) => prefix + hook)
      .replace(
        "process.exit(turn.exit || 0);",
        (end) => 'fs.writeFileSync(logs + "/" + role + "-done", role);\n' + end,
      ),
  );
  return marker;
}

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
      writeFileSync(
        join(f.bin, "bun"),
        `#!/bin/sh
case "$PWD" in
 */verification-*)
  if [ "$1" = install ] && [ -f CHANGE.md ] && [ ! -f .git/implementation.patch ]; then echo install >> "$LOGS/branch-done"; fi
  if [ "$1" = test ] && [ -f result.test.ts ] && [ ! -f CHANGE.md ]; then echo test >> "$LOGS/independent-run-done"; fi;;
esac
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
        { mode: 0o755 },
      );
      const marker = blockWorker(
        f,
        waiting,
        waiting === "implement" ? "independent-run" : "branch",
      );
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
        existsSync(marker),
        `the other worker did not finish while ${waiting} was waiting`,
      );
    },
  );
}

test("an independent comparison edited after its run cannot authorize integration", () => {
  const { f, root } = launch();
  const child = join(f.bin, "claude");
  writeFileSync(
    child,
    readFileSync(child, "utf8").replace(
      "const role = roleOf();",
      `const role = roleOf();
 if(role==="implement"){
 const deadline=Date.now()+5000;
 const parent=require("node:path").dirname(process.cwd());
 while(Date.now()<deadline){
 const copy=fs.readdirSync(parent).find(name=>name.startsWith("verification-") && fs.existsSync(parent+"/"+name+"/.git/runs.json"));
 if(copy){fs.writeFileSync(parent+"/"+copy+"/result.test.ts","edited");break;}
 Bun.sleepSync(10);
 }
 }`,
    ),
  );
  const stopped = assertStopped(
    run(f, ["resume", root], { LAUNCH_TEST_JOBS: "2" }),
    "verification-technical",
  );
  assert.match(String(stopped.detail), /Stale comparison copy/);
  assert.equal(existsSync(join(f.logs, "mapping-input")), false);
  assert.equal(launchRecord(root).integration, undefined);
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
    blockWorker(f, "verify");
    assert.notEqual(start().status, 0);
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
      assert.notEqual(interrupt(body).status, 0);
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
          assert.notEqual(interrupt(body + " changed").status, 0);
          assert.notEqual(interrupt(body).status, 0);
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
          assert.match(
            JSON.stringify(snapshot.verification),
            /current\.test\.ts/,
          );
        return {
          session_id: "obsolete",
          result: JSON.stringify({ expected: "obsolete", findings: [] }),
        };
      });
      const before = snapshot as Record<string, unknown> | undefined;
      assert.ok(before);
      const after = launchRecord(root);
      assert.equal(after.base, before.base);
      const active = (record: Record<string, unknown>) => {
        const result = record.verification as {
          patch?: string;
          dir?: string;
          expected?: string;
        };
        return [result?.patch, result?.dir, result?.expected];
      };
      assert.deepEqual(active(after), active(before));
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
    const record = launchRecord(root).verification as { dir: string };
    assert.equal(
      readFileSync(join(record.dir, "result.test.ts"), "utf8"),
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
      writeFileSync(
        join(f.bin, "bun"),
        `#!/bin/sh
[ "$1" = install ] && exit 0
exec '${process.execPath}' "$@"
`,
        { mode: 0o755 },
      );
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
            files: correct ? {} : { [path]: source(true) },
            ...answer("revision", { expected: clause, findings: [] }),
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

const response = (session_id: string, result: object) => ({
  session_id,
  result: JSON.stringify(result),
});
const accepted = (id: string) =>
  response(id, { expected: "10 is accepted", findings: [] });
const assessment = (id: string, findings: object[] = []) => ({
  reply: response(id, {
    reason: "compared assertion with the issue",
    findings,
  }),
});
const clarification = {
  kind: "summary",
  clause: "10 is accepted",
  example: "inclusive vs exclusive",
  reason: "the assertion includes ten",
  remaining: "clarify inclusive",
  paths: [],
};
const readLog = (f: ReturnType<typeof fixture>, name: string) =>
  readFileSync(join(f.logs, name), "utf8");
const observe = (f: ReturnType<typeof fixture>, code: string) => {
  const path = join(f.bin, "claude");
  const before = "if (turn.reply !== undefined)";
  const stub = readFileSync(path, "utf8");
  assert.ok(stub.includes(before));
  writeFileSync(
    path,
    stub.replace(before, () => code + "\n" + before),
  );
};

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
  blockWorker(f, "verify");
  observe(
    f,
    `
if (role === "verify" || role === "compare") {
  const tree = require("node:child_process").execFileSync("git", ["status", "--porcelain"]).toString();
  fs.writeFileSync(logs + "/" + role + index, JSON.stringify([args, stdin, tree, fs.existsSync("private.ts")]));
}
`,
  );
  assert.notEqual(start().status, 0);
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
    assert.notEqual(result.status, 0);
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
  for (const name of ["compare-0-stdin", "verify-1-stdin", "compare-1-stdin"]) {
    const input = readLog(f, name);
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
  assert.match(JSON.stringify(conflict.verification), /verify 0/);
  assert.notDeepEqual(conflict.verification, pending.verification);
  assertStopped(run(blocked.f, ["resume", blocked.root]), "test-conflict");
  assert.deepEqual(blocked.roles().sort(), ["compare", "implement", "verify"]);
});

const roundsBody =
  "## 範囲\n\n- Stop after three failures in the same agreement, ignoring successful rounds.";
const stopCode =
  "export const stops = (rounds: boolean[]) => rounds.filter(Boolean).length >= 3;\n";
const gap = (stop: boolean) =>
  'import { test, expect } from "bun:test";\nimport { stops } from "./settling";\n' +
  'test("gap", () => expect(stops([true,true,false,true])).toBe(' +
  stop +
  "));\n";
const roundsFixture = () =>
  replayStart(["rounds"], () => {
    const f = fixture();
    fakeGh(f, { ...ISSUE_REPLY, body: roundsBody });
    commitToBase(f, {
      "settling.ts": stopCode,
      ...checkedPackage("bun test"),
    });
    writeFileSync(
      join(f.bin, "bun"),
      '#!/bin/sh\n[ "$1" = install ] && exit 0\nexec "' +
        process.execPath +
        '" "$@"\n',
      { mode: 0o755 },
    );
    return f;
  });

for (const bothWrong of [false, true]) {
  test(
    "rounds 1,2,4 with identical summary and shared mistake=" + bothWrong,
    () => {
      const f = roundsFixture();
      const path = "gap.test.ts";
      const issue = {
        kind: bothWrong ? "test" : "summary",
        clause: roundsBody,
        example: "1,2,4 stop vs continue",
        reason: "exclude the third round",
        remaining: bothWrong ? "assert true" : "clarify the summary",
        paths: bothWrong ? [path] : [],
        targets: bothWrong
          ? [
              {
                path,
                name: "gap",
                suite: "",
                id: editId(
                  path,
                  gap(false),
                  "expect(stops([true,true,false,true])).toBe(false)",
                ),
              },
            ]
          : undefined,
      };
      fakeRounds(f, {
        ...CLEAN_REVIEWS,
        implement: [
          bothWrong
            ? {
                ...IMPLEMENTED,
                files: { "settling.ts": "export const stops = () => false;\n" },
              }
            : IMPLEMENTED,
        ],
        verify: [
          {
            files: { [path]: gap(!bothWrong) },
            reply: response("v", {
              expected: "three consecutive failures",
              findings: [],
            }),
          },
          {
            files: bothWrong ? { [path]: gap(true) } : {},
            reply: response("revision", { expected: roundsBody, findings: [] }),
          },
        ],
        compare: [assessment("first", [issue]), rechecked("second")],
        continue: [{ exit: 1 }],
      });
      observe(
        f,
        'if (role === "compare" && fs.existsSync("gap.test.ts")) fs.writeFileSync(logs + "/seen-" + index, fs.readFileSync("gap.test.ts"));',
      );
      const result = run(f, (f.plan.next as { args: string[] }).args);
      const input = JSON.parse(
        readLog(f, "compare-0-stdin").trim().split("\n").at(-1)!,
      );
      assert.equal(input.body, roundsBody);
      assert.ok(
        input.patch.includes(gap(!bothWrong).trim().split("\n").at(-1)!),
      );
      const root = worktreeOf(f);
      const roles = roundCalls(f).map((call) => call.role);
      if (bothWrong) {
        assert.notEqual(result.status, 0);
        assert.ok(roles.includes("continue"));
        assert.ok(!roles.includes("self") && !roles.includes("independent"));
        assert.match(readFileSync(join(root, "settling.ts"), "utf8"), /false/);
      } else {
        assertSucceeded(result);
        const sequence = roles.filter(
          (role) => role === "verify" || role === "compare",
        );
        assert.equal(sequence[0], "verify");
        assert.equal(sequence[1], "compare");
        assert.ok(
          sequence.every(
            (role, i) => role !== "compare" || sequence[i - 1] === "verify",
          ),
        );
        for (
          let i = 0;
          i < sequence.filter((role) => role === "compare").length;
          i++
        ) {
          assert.equal(readLog(f, "seen-" + i), gap(true));
        }
      }
      assert.equal(readFileSync(join(root, path), "utf8"), gap(true));
    },
  );
}

for (const waiting of ["implement", "verify"]) {
  test(
    "independent preflight, saved histories and checked review while waiting for " +
      waiting,
    () => {
      const f = roundsFixture();
      const joined = join(f.logs, "joined");
      const testSource =
        gap(true) +
        'if (require("node:fs").existsSync("CHANGE.md")) require("node:fs").writeFileSync(' +
        JSON.stringify(joined) +
        ", String(stops([true,true,false,true])));\n";
      fakeRounds(f, {
        ...CLEAN_REVIEWS,
        implement: [IMPLEMENTED],
        verify: [
          {
            files: { "gap.test.ts": testSource },
            reply: response("author", { expected: "stop", findings: [] }),
          },
        ],
      });
      const args = (f.plan.next as { args: string[] }).args;
      const root = worktreeOf(f);
      const marker = blockWorker(f, waiting);
      observe(
        f,
        `
const exec = require("node:child_process");
if (role === "verify" || role === "implement") {
  const gitDir = fs.readFileSync(${JSON.stringify(join(root, ".git"))}, "utf8").trim().replace(/^gitdir: /, "");
  const readState = () => JSON.parse(fs.readFileSync(gitDir + "/agent-gate/launch.json", "utf8"));
  const state = readState();
  if (role === "${waiting}") {
    const first = role === "verify" ? "implement" : "verification";
    const session = first === "implement" ? "s-1" : "author";
    const until = Date.now() + 10000;
    while (Date.now() < until) {
      const saved = readState()[first];
      if (saved?.session_id === session) {
        fs.writeFileSync(logs + "/first", JSON.stringify(saved));
        break;
      }
      Bun.sleepSync(30);
    }
  }
  fs.writeFileSync(logs + "/" + role + "-generation", JSON.stringify([state.base, state.agreement_generation]));
  const check = role === "verify" ? ["test", "./gap.test.ts"] : ["-e", 'process.exit(require("node:fs").readFileSync("CHANGE.md","utf8").trim() === "implement 0" ? 0 : 1)'];
  const path = role === "verify" ? "gap.test.ts" : "CHANGE.md";
  const original = fs.readFileSync(path, "utf8");
  const measure = () => exec.spawnSync(process.execPath, check).status;
  fs.writeFileSync(path, role === "verify" ? original.replace("toBe(true)", "toBe(false)") : "wrong");
  const bad = measure();
  fs.writeFileSync(path, original);
  const good = measure();
  fs.writeFileSync(logs + "/" + role + "-checks", JSON.stringify([bad, good]));
}
if (role === "self" || role === "independent") fs.writeFileSync(logs + "/" + role + "-result", fs.readFileSync(logs + "/joined"));
`,
      );
      assertSucceeded(run(f, args));
      const calls = roundCalls(f);
      const ids = new Set<string>();
      for (const role of ["verify", "implement", "compare"]) {
        const call = calls.find((item) => item.role === role)!;
        assert.ok(
          !call.args.includes("--resume") && !call.args.includes("--continue"),
        );
        const flag = call.args.indexOf("--session-id");
        if (flag >= 0) {
          const id = call.args[flag + 1]!;
          assert.ok(!ids.has(id));
          ids.add(id);
        }
        const input = readLog(f, role + "-0-stdin");
        assert.ok(input.includes("Stop after three failures"));
      }
      assert.ok(
        calls.findIndex((c) => c.role === "compare") >
          calls.findIndex((c) => c.role === "verify"),
      );
      assert.match(readLog(f, "compare-0-stdin"), /toBe\(true\)/);
      for (const role of ["implement", "verify"]) {
        const [bad, good] = JSON.parse(readLog(f, role + "-checks"));
        assert.equal(bad, 1);
        assert.equal(good, 0);
        const current = launchRecord(root);
        assert.equal(readLog(f, role + "-head").trim(), current.base);
        assert.equal(
          readLog(f, role + "-generation"),
          JSON.stringify([current.base, current.agreement_generation]),
        );
      }
      for (const reviewer of ["independent", "self"])
        assert.equal(readLog(f, reviewer + "-result"), "true");
      const saved = () => {
        const record = launchRecord(root);
        const impl = record.implement as {
          session_id: string;
          issue_digest: string;
          tree: string;
        };
        const draft = record.verification as {
          session_id: string;
          issue_digest: string;
          history: { original: { dir: string } };
        };
        assert.equal(impl.session_id, "s-1");
        assert.equal(draft.session_id, "author");
        assert.ok(impl.issue_digest && impl.tree);
        assert.equal(impl.issue_digest, draft.issue_digest);
        assert.equal(
          readFileSync(join(draft.history.original.dir, "gap.test.ts"), "utf8"),
          testSource,
        );
        return [impl, draft.history] as const;
      };
      const before = saved();
      assert.ok(
        existsSync(join(f.logs, "first")),
        `no completed side saved while ${waiting} waited`,
      );
      const first = JSON.parse(readLog(f, "first"));
      if (waiting === "verify") assert.deepEqual(first, before[0]);
      else assert.deepEqual(first.history.original, before[1]?.original);
      assertSucceeded(run(f, ["resume", root]));
      assert.deepEqual(saved(), before);
      assert.deepEqual(
        roundCalls(f)
          .map((c) => c.role)
          .sort(),
        ["compare", "implement", "independent", "self", "verify"],
      );
      assert.ok(existsSync(marker));
    },
  );
}

for (const late of ["implement", "verify"]) {
  for (const drift of ["agreement", "base"]) {
    test(
      "late " +
        late +
        " preserves new approvals and archived work after " +
        drift +
        " change",
      async () => {
        const { launchEnv, waitFor, rewriteLaunch } =
          await import("./_launch-fixture.ts");
        const f = fixture();
        commitToBase(f, { "edition.txt": "old base" });
        fakeGh(f, ISSUE_REPLY);
        fakeRounds(f, { verify: [{ exit: 1 }], implement: [{ exit: 1 }] });
        assert.notEqual(startIssue(f).status, 0);
        const previousCalls = (role: string) =>
          roundCalls(f).filter((call) => call.role === role).length;
        const lateIndex = previousCalls(late);
        const root = worktreeOf(f);
        const hold = join(f.logs, "hold");
        const release = join(f.logs, "release");
        const work = (id: string) => ({
          reply: { session_id: id, result: id },
          files: { "answer.txt": id },
        });
        const checks = (id: string) => ({
          files: { "result.test.ts": sampleTest(id) },
          reply: accepted(id),
        });
        fakeRounds(f, {
          ...CLEAN_REVIEWS,
          verify: [
            ...Array.from({ length: previousCalls("verify") }, () => ({})),
            checks("old-check"),
            checks("new-check"),
          ],
          implement: [
            ...Array.from({ length: previousCalls("implement") }, () => ({})),
            work("old-work"),
            work("new-work"),
          ],
          compare: [assessment("one"), assessment("two")],
          reread: [work("new-work")],
        });
        observe(
          f,
          `
if (role === "${late}" && index === ${lateIndex}) {
  fs.writeFileSync(logs + "/hold", role);
  const end = Date.now() + 150000;
  while (!fs.existsSync(logs + "/release") && Date.now() < end) Bun.sleepSync(40);
}
`,
        );
        const { spawn } = await import("node:child_process");
        const rounds = new URL("../scripts/rounds.ts", import.meta.url)
          .pathname;
        const command = `import { runRounds } from ${JSON.stringify(rounds)}; await runRounds({worktree: process.argv[1]});`;
        const child = spawn(process.execPath, ["-e", command, root], {
          env: launchEnv(f),
          stdio: ["ignore", "ignore", "pipe"],
        });
        let errors = "";
        child.stderr.on("data", (data) => {
          errors += data;
        });
        const exited = new Promise<void>((resolve) =>
          child.once("close", () => resolve()),
        );
        let approved: Record<string, unknown> | undefined;
        let archive: { dir: string; record: string } | undefined;
        let priorTree: string | undefined;
        let previousBase: unknown;
        try {
          await waitFor(
            () => existsSync(hold) || child.exitCode !== null,
            60000,
          );
          assert.ok(existsSync(hold), errors);
          const first = late === "implement" ? "verification" : "implement";
          const session = first === "verification" ? "old-check" : "old-work";
          const saved = await waitFor(() => {
            const result = launchRecord(root)[first] as
              { session_id?: string } | undefined;
            return result?.session_id === session;
          }, 10000);
          const old = launchRecord(root);
          previousBase = old.base;
          const script = JSON.parse(readLog(f, "script.json"));
          script.implement[previousCalls("implement")] = work("new-work");
          script.verify[previousCalls("verify")] = checks("new-check");
          writeFileSync(join(f.logs, "script.json"), JSON.stringify(script));
          if (drift === "agreement") {
            fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" });
            const changed = run(f, ["resume", root]);
            assert.notEqual(changed.status, 0);
            assert.match(changed.stdout, /requirements-changed/);
            fakeGh(f, ISSUE_REPLY);
          } else {
            commitToBase(f, { "edition.txt": "new base" });
            const base = git(f.repo, "rev-parse", "HEAD");
            git(root, "merge", "--ff-only", base);
            rewriteLaunch(f, (record) => ({ ...record, base }));
          }
          const startIndex = roundCalls(f).length;
          const current = startIssue(f);
          assertSucceeded(current);
          approved = launchRecord(root);
          if (drift === "agreement")
            assert.notEqual(
              approved.agreement_generation,
              old.agreement_generation,
            );
          else assert.notEqual(approved.base, old.base);
          const verification = approved.verification as {
            base: string;
            session_id: string;
          };
          assert.ok(verification);
          assert.equal(verification.base, approved.base);
          assert.equal(verification.session_id, "new-check");
          const fresh = roundCalls(f)
            .slice(startIndex)
            .map((call) => call.role);
          assert.ok(fresh.includes("verify") && fresh.includes("compare"));
          assert.ok(fresh.includes("implement") || fresh.includes("reread"));
          assert.ok(fresh.includes("independent") && fresh.includes("self"));
          assert.equal(
            readFileSync(join(root, "answer.txt"), "utf8"),
            "new-work",
          );
          assert.equal(child.exitCode, null);
          assert.ok(
            saved,
            "other side did not persist while first worker was still running",
          );
          if (late === "implement") {
            const previous = old.verification as {
              history: { original: { dir: string } };
            };
            const dir = previous.history.original.dir;
            assert.ok(
              (approved.invalidated_verification_dirs as string[]).includes(
                dir,
              ),
            );
            archive = {
              dir,
              record: readFileSync(
                join(dir, ".git", "verification.json"),
                "utf8",
              ),
            };
            assert.match(archive.record, /old-check/);
          } else {
            priorTree = (old.implement as { tree: string }).tree;
            assert.ok(priorTree);
            assert.ok(JSON.stringify(approved).includes(priorTree));
          }
        } finally {
          writeFileSync(release, "finish");
          await exited;
        }
        const after = launchRecord(root);
        for (const field of [
          "base",
          "agreement_generation",
          "implement",
          "verification",
          "reviews",
          "invalidated_verification_dirs",
        ]) {
          assert.deepEqual(after[field], approved[field], field);
        }
        const invalidated = after.invalidated_work as {
          reason: string;
          base: string;
          verification?: { session_id: string };
          implement?: { tree: string };
        }[];
        assert.ok(
          invalidated.some(
            (item) =>
              item.reason === drift &&
              item.base === previousBase &&
              (archive
                ? item.verification?.session_id === "old-check"
                : item.implement?.tree === priorTree),
          ),
        );
        if (archive) {
          assert.equal(
            readFileSync(
              join(archive.dir, ".git", "verification.json"),
              "utf8",
            ),
            archive.record,
          );
          assert.equal(JSON.parse(archive.record).base, previousBase);
          assert.equal(JSON.parse(archive.record).body, ISSUE_REPLY.body);
          assert.equal(
            readFileSync(join(archive.dir, "result.test.ts"), "utf8"),
            sampleTest("old-check"),
          );
        }
        if (priorTree) {
          assert.ok(JSON.stringify(after).includes(priorTree));
          assert.equal(
            git(root, "show", priorTree + ":answer.txt"),
            "old-work",
          );
        }
        assert.equal(
          readFileSync(join(root, "answer.txt"), "utf8"),
          "new-work",
        );
        assert.equal(
          readFileSync(join(root, "result.test.ts"), "utf8"),
          sampleTest("new-check"),
        );
      },
    );
  }
}

const parallel = "verification-parallel.test.ts";
const serial = "verification.test.ts";
const concern = {
  kind: "coverage",
  clause: "retain invalidation reasons",
  example: "late completion hides reason",
  reason: "inject loss after join and inspect reason",
  remaining: "measure both files",
  paths: [parallel, serial],
};
const disposition = {
  id: 0,
  clause: concern.clause,
  input: "late completion",
  expected: "reason survives",
  evidence: "the base tests check the retained tree",
  resolution: "the tree assertion covers retention",
  checks: [
    {
      owner: "mapping",
      requires: "joined implementation",
      observation: "detect dropped reason",
    },
  ],
};
const handoff = (routes: unknown, missing = false): Script => ({
  verify: [
    {
      files: {
        [parallel]: sampleTest("retained"),
        [serial]: sampleTest("ordered"),
      },
      reply: response("v", { expected: "retain", findings: [concern] }),
    },
    {
      files: {
        [parallel]: sampleTest("retained") + 'test("reason", () => {});\n',
      },
      reply: accepted("v2"),
    },
  ],
  compare: [
    {
      reply: response("c", {
        reason: "retention",
        assessments: routes,
        findings: missing ? [{ ...concern, paths: [parallel] }] : [],
      }),
    },
    {
      reply: response("c2", {
        reason: "reason now asserted",
        findings: [],
        assessments: [
          {
            ...disposition,
            checks: undefined,
            resolution: "the appended case checks the reason",
          },
        ],
      }),
    },
  ],
});

for (const waiting of ["implement", "verify"]) {
  test(
    "joined measurement survives interruption with delayed " + waiting,
    () => {
      const { start, root, roles, f } = launch(handoff([disposition]));
      blockWorker(f, waiting);
      const path = join(f.bin, "claude");
      const script = readFileSync(path, "utf8");
      const supply = (mode: string) =>
        writeFileSync(
          path,
          script.replace(
            "JSON.stringify({targets, reductionReviews",
            () =>
              "JSON.stringify({probes:data.checks.map(({ticket})=>({ticket:" +
              (mode === "stale" ? '"old"' : "ticket") +
              ",source:" +
              JSON.stringify(
                mode === "empty"
                  ? sampleTest("no assertions")
                  : 'import {test,expect} from "bun:test"; import {existsSync} from "node:fs"; test' +
                      (mode === "skip" ? ".skip" : "") +
                      '("measurement",()=>expect(existsSync("CHANGE.md") && existsSync("verification.test.ts")).toBe(true));',
              ) +
              "})),targets, reductionReviews",
          ),
        );
      assert.notEqual(start().status, 0);
      assert.ok(existsSync(join(f.logs, "mapping-input")));
      for (const mode of ["stale", "skip", "empty"]) {
        supply(mode);
        assert.notEqual(run(f, ["resume", root]).status, 0);
        assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
      }
      supply("pass");
      assertSucceeded(run(f, ["resume", root]));
      assert.deepEqual(roles().sort(), [
        "compare",
        "implement",
        "independent",
        "self",
        "verify",
      ]);
      assert.match(
        JSON.stringify(launchRecord(root).integration),
        /detect dropped reason/,
      );
    },
  );
}

test("mixed measurement and missing reason require only the designated addition", () => {
  const { start, root, roles, f } = launch(
    handoff([{ ...disposition, resolution: undefined, findings: [0] }], true),
  );
  assert.notEqual(start().status, 0);
  assert.match(readLog(f, "mapping-input"), /detect dropped reason/);
  assert.deepEqual(roles().sort(), [
    "compare",
    "compare",
    "implement",
    "verify",
    "verify",
  ]);
  assert.match(
    JSON.stringify(launchRecord(root).verification),
    /"phase":"rechecked"/,
  );
});

test("a joined check cannot substitute for an omitted correction", () => {
  const script = handoff(
    [{ ...disposition, resolution: undefined, findings: [0] }],
    true,
  );
  script.verify![1] = { reply: accepted("v2") };
  const { start, roles, root } = launch(script);
  assert.notEqual(start().status, 0);
  assert.match(
    JSON.stringify(launchRecord(root).verification),
    /No new independent case: verification-parallel.test.ts/,
  );
  assert.deepEqual(roles().sort(), [
    "compare",
    "implement",
    "verify",
    "verify",
  ]);
});

function supplyMeasurement(f: ReturnType<typeof fixture>, source: string) {
  const path = join(f.bin, "claude");
  const script = readFileSync(path, "utf8");
  writeFileSync(
    path,
    script
      .replace(
        'fs.writeFileSync(logs+"/mapping-input"',
        () => `
  if (data.failure) {
    fs.appendFileSync(logs+"/judgments",JSON.stringify(data.failure)+"\\n");
    if (!fs.existsSync(logs+"/judgment")) process.exit(1);
    const result = JSON.parse(fs.readFileSync(logs+"/judgment","utf8"));
    process.stdout.write(JSON.stringify({type:"result", session_id:"judge", result:JSON.stringify({ticket:data.failure.ticket,...result})}));
    process.exit(0);
  }
  if(data.omittedInput) Object.assign(data,JSON.parse(fs.readFileSync(data.omittedInput,"utf8")));
  fs.appendFileSync(logs+"/tickets",data.checks[0].ticket+"\\n");
  fs.writeFileSync(logs+"/mapping-input"`,
      )
      .replace(
        "JSON.stringify({targets, reductionReviews",
        () =>
          "JSON.stringify({probes:data.checks.map(({ticket})=>({ticket,source:" +
          JSON.stringify(source) +
          "})),targets, reductionReviews",
      ),
  );
}

for (const routes of [
  undefined,
  [{ ...disposition, evidence: "" }],
  [{ ...disposition, resolution: undefined }],
]) {
  test(
    "a draft gap cannot disappear or be deferred without accounting " +
      JSON.stringify(routes),
    () => {
      const { start, roles, root, f } = launch(handoff(routes));
      supplyMeasurement(
        f,
        'import {test,expect} from "bun:test";test("runs",()=>expect(1).toBe(1));',
      );
      const stop = assertStopped(start(), "verification-failed");
      assert.match(String(stop.detail), /Account for every concern/);
      assert.equal(existsSync(join(f.logs, "mapping-input")), false);
      assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
      assert.match(
        JSON.stringify(launchRecord(root).verification),
        /late completion hides reason/,
      );
    },
  );
}

const limitProbe =
  'import {test,expect} from "bun:test"; import {limit} from "../value"; test("limit",()=>expect(limit).toBe(10));';
const limitRun = (ordinary: boolean, correct: boolean, variant = "") => {
  const implementation = (limit: number) => ({
    ...IMPLEMENTED,
    files: {
      "value.ts": "export const limit = " + limit + ";",
      ...((variant === "noisy" || variant === "lost") && {
        "noisy.test.ts":
          sampleTest("always") +
          'console.log("x".repeat(300000));' +
          (variant === "lost"
            ? 'if (!require("node:fs").existsSync(".git/implementation.patch")) test("lost",()=>{});'
            : ""),
      }),
      ...(variant === "npm" && { "package-lock.json": "{}" }),
      ...(variant === "overflow" && { "large.txt": "x".repeat(50000) }),
    },
  });
  const script = handoff([
    {
      ...disposition,
      clause: "limit is ten",
      expected: "10",
      checks: [
        {
          owner: "mapping",
          requires: "new export",
          observation: "limit is ten",
        },
      ],
    },
  ]);
  script.verify![0].files = {
    "limit.test.ts": ordinary
      ? limitProbe.replace("../value", "./value")
      : sampleTest("loads") +
        (variant === "skip"
          ? 'test.skip("later",()=>{});'
          : variant === "timestamp"
            ? "console.log(Date.now());"
            : ""),
  };
  const run = launch({
    ...script,
    implement: [implementation(correct ? 10 : 9)],
    continue: [implementation(10)],
  });
  if (variant === "npm")
    writeFileSync(
      join(run.f.bin, "npm"),
      '#!/bin/sh\nif [ "$1" = test ]; then shift 2; echo "$PWD"; exec bun test "$@"; fi\n',
      { mode: 0o755 },
    );
  supplyMeasurement(
    run.f,
    correct ? limitProbe.replace("toBe(10)", "toBe(9)") : limitProbe,
  );
  return run;
};

for (const variant of ["noisy", "lost"]) {
  test("bounded integration stop with full original logs: " + variant, () => {
    const { start, f } = limitRun(false, true, variant);
    const result = start();
    const { detail } = assertStopped(result, "verification-technical");
    const archive = join(String(detail).split(": ")[0], ".git");
    assert.ok(result.stdout.length < 20000, String(result.stdout.length));
    const summary = JSON.parse(
      String(detail).slice(String(detail).indexOf("{")),
    );
    assert.equal(summary.references.joined.file, join(archive, "runs.json"));
    const files = JSON.parse(
      readFileSync(summary.references.joined.file, "utf8"),
    );
    assert.ok(
      files
        .find((file: { path: string }) => file.path === "noisy.test.ts")
        .output.includes("x".repeat(300000)),
    );
    const record = JSON.parse(readFileSync(summary.record, "utf8"));
    if (variant === "lost") {
      assert.match(
        String(detail),
        /Missing, duplicate or unexecuted original cases/,
      );
      assert.match(summary.issue, /implementation.*noisy.test.ts.*lost/);
      assert.equal(record.issue, summary.issue);
      const branch = JSON.parse(
        readFileSync(summary.references.implementation.file, "utf8"),
      );
      assert.ok(
        branch.some((file: { output: string }) =>
          file.output.includes("x".repeat(300000)),
        ),
      );
    } else {
      assert.match(readLog(f, "judgments"), /toBe/);
      assert.equal(summary.outcome, "unexecuted");
      assert.equal(summary.record, join(archive, "integration.json"));
      assert.equal(record.measurements[0].failed, true);
      assert.equal(summary.ticket, record.measurements[0].ticket);
    }
  });
}

for (const ordinary of [true, false]) {
  test(
    "repair and measure a new tree when " +
      (ordinary ? "both checks fail" : "only the probe detects the defect"),
    () => {
      const { f, root, start, roles } = limitRun(ordinary, false);
      writeFileSync(
        join(f.logs, "judgment"),
        JSON.stringify({
          verdict: "implementation",
          evidence: "exported nine instead of ten",
        }),
      );
      writeFileSync(join(f.logs, "interrupt-mapping"), "continue");
      assertStopped(start(), "verification-failed");
      const first = launchRecord(root).integration as {
        outcome: string;
        measurements: { passed: boolean }[];
      };
      assert.equal(first.outcome, "repair");
      assert.equal(first.measurements[0].passed, false);
      assert.equal(existsSync(join(f.logs, "judgments")), !ordinary);
      if (!ordinary)
        assert.match(
          readLog(f, "continue-0-stdin"),
          /exported nine instead of ten/,
        );
      assertSucceeded(run(f, ["resume", root]));
      assert.equal(new Set(readLog(f, "tickets").trim().split("\n")).size, 2);
      assert.equal(
        (
          launchRecord(root).integration as {
            measurements: { passed: boolean }[];
          }
        ).measurements[0].passed,
        true,
      );
      assert.deepEqual(roles().sort(), [
        "compare",
        "continue",
        "implement",
        "independent",
        "self",
        "verify",
      ]);
    },
  );
}

function failedProbe(variant: string) {
  const { f, start } = limitRun(false, true, variant);
  assertStopped(start(), "verification-technical");
  return f;
}
const pendingProbe = replayFixture(() => failedProbe("correct"));

for (const mode of [
  "correct",
  "wrong",
  "unsupported",
  "stale",
  "skip",
  "npm",
  "timestamp",
  "overflow",
  "tamper",
  "unreadable",
]) {
  test(
    "probe-only failure requires one evidenced judgment and a measured replacement: " +
      mode,
    () => {
      const f = [
        "correct",
        "wrong",
        "unsupported",
        "stale",
        "tamper",
        "unreadable",
      ].includes(mode)
        ? pendingProbe()
        : failedProbe(mode);
      const root = worktreeOf(f);
      const roles = () => roundCalls(f).map((c) => c.role);
      assert.match(readLog(f, "judgments"), /toBe/);
      writeFileSync(
        join(f.logs, "judgment"),
        JSON.stringify({
          ...(mode === "stale" && { ticket: "previous version" }),
          verdict: "probe",
          evidence:
            mode === "unsupported" ? "" : "expected nine instead of ten",
          source:
            mode === "wrong"
              ? limitProbe.replace("toBe(10)", "toBe(8)")
              : limitProbe,
        }),
      );
      if (mode === "tamper" || mode === "unreadable") {
        if (mode === "tamper") {
          const { references } = JSON.parse(readLog(f, "mapping-input"));
          writeFileSync(references.joined.file, "[]");
        } else {
          const { dir } = preparedAt(root)!.gate;
          const saved = readdirSync(dir).filter((name) =>
            name.startsWith("probe-mapping-"),
          );
          assert.equal(saved.length, 1);
          writeFileSync(join(dir, saved[0]), "{");
        }
        const { detail } = assertStopped(
          run(f, ["resume", root]),
          "verification-technical",
        );
        assert.match(String(detail), /changed mapping evidence/);
        return;
      }
      const resumed = run(f, ["resume", root]);
      if (["correct", "skip", "npm", "timestamp", "overflow"].includes(mode)) {
        assertSucceeded(resumed);
        assert.deepEqual(roles().sort(), [
          "compare",
          "implement",
          "independent",
          "self",
          "verify",
        ]);
      } else {
        assertStopped(resumed, "verification-technical");
        assertStopped(run(f, ["resume", root]), "verification-technical");
        assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
      }
      if (mode === "overflow") {
        const { omittedInput } = JSON.parse(readLog(f, "mapping-input"));
        const receipt = launchRecord(root).integration as {
          dir: string;
          overflow: string;
        };
        assert.ok(readFileSync(omittedInput, "utf8").length > 48000);
        assert.equal(receipt.overflow, omittedInput);
        const { stage_timing } = outputOf(resumed).summary as ReturnType<
          typeof import("../scripts/stage-timing.ts").stageTimingOf
        >;
        assert.equal(
          stage_timing.history.findLast((row) => row.stage === "workflow")
            ?.counters?.mapping_reused,
          1,
        );
        assert.equal(
          existsSync(join(receipt.dir, ".git", "mapping-input.json")),
          false,
        );
      }
      const judgments = readLog(f, "judgments").trim().split("\n");
      assert.deepEqual(judgments, [judgments[0], judgments[0]]);
      assert.equal(readLog(f, "tickets").trim().split("\n").length, 1);
    },
  );
}

test("environment recovery retains the draft concern and joined check across both correction stages", () => {
  const { resolution: _, ...basis } = disposition;
  const assessments = [{ ...basis, findings: [0] }];
  const script = handoff(assessments, true);
  const blocked = { reply: response("blocked", { preflight: "bun-lint" }) };
  script.verify!.splice(1, 0, blocked);
  script.compare!.splice(1, 0, blocked);
  const { f, root, start, roles } = launch(script);
  supplyMeasurement(
    f,
    'import {test,expect} from "bun:test";import {existsSync} from "node:fs";test("joined",()=>expect(existsSync("CHANGE.md")).toBe(true));',
  );
  for (const stage of ["correction", "recheck"]) {
    const stopped = assertStopped(
      stage === "correction" ? start() : run(f, ["resume", root]),
      "check-environment",
      "resume",
    );
    assert.equal(stopped.detail, stage + ": bun-lint");
    const saved = launchRecord(root).verification as {
      history: {
        original: { findings: unknown[] };
        comparison: { assessments: unknown[] };
      };
    };
    assert.deepEqual(saved.history.original.findings, [concern]);
    assert.deepEqual(saved.history.comparison.assessments, assessments);
  }
  assertSucceeded(run(f, ["resume", root]));
  assert.match(readLog(f, "mapping-input"), /detect dropped reason/);
  assert.equal(
    (launchRecord(root).integration as { measurements: { passed: boolean }[] })
      .measurements[0].passed,
    true,
  );
  assert.deepEqual(roles().sort(), [
    "compare",
    "compare",
    "compare",
    "implement",
    "independent",
    "self",
    "verify",
    "verify",
    "verify",
  ]);
});

for (const defect of ["implementation", "probe"]) {
  test(
    "a thrown exception before the first assertion reaches " +
      defect +
      " correction once",
    () => {
      const implementation = (body: string) => ({
        ...IMPLEMENTED,
        files: { "value.ts": "export function limit() {" + body + "}" },
      });
      const good = implementation("return 10;");
      const { f, root, start, roles } = launch({
        ...handoff([disposition]),
        implement: [
          defect === "implementation"
            ? implementation('throw Error("bug");')
            : good,
        ],
        continue: [good],
      });
      const source = limitProbe.replace("expect(limit)", "expect(limit())");
      supplyMeasurement(
        f,
        defect === "implementation"
          ? source
          : source.replace("limit()", "limit.missing()"),
      );
      writeFileSync(
        join(f.logs, "judgment"),
        JSON.stringify({
          verdict: defect,
          evidence:
            defect === "implementation"
              ? "limit throws instead of returning ten"
              : "call limit directly",
          ...(defect === "probe" && { source }),
        }),
      );
      assertSucceeded(start());
      const failure = JSON.parse(readLog(f, "judgments"));
      assert.equal(failure.cases[0].assertions, "0");
      assert.equal(failure.cases[0].failed, true);
      const final = (
        launchRecord(root).integration as {
          measurements: { passed: boolean; ticket: string }[];
        }
      ).measurements[0];
      assert.equal(final.passed, true);
      assert.equal(
        final.ticket !== failure.ticket,
        defect === "implementation",
      );
      assert.deepEqual(roles().sort(), [
        "compare",
        ...(defect === "implementation" ? ["continue"] : []),
        "implement",
        "independent",
        "self",
        "verify",
      ]);
    },
  );
}

for (const mode of [
  "omitted",
  "unmapped",
  "empty evidence",
  "partial",
  "remaining",
  "resolved",
]) {
  test(
    "recheck accounts for open technical findings after initial assessments: " +
      mode,
    () => {
      const item = { ...concern, kind: "technical" };
      const { checks: _, ...resolved } = disposition;
      const findings =
        mode === "partial"
          ? [item, { ...item, remaining: "inspect the archive" }]
          : [item];
      const script = handoff([]);
      script.verify![0].reply = response("v", {
        expected: "retain",
        findings: [concern, item],
      });
      script.verify![1] = { reply: accepted("v2") };
      script.compare = [
        {
          reply: response("c", {
            reason: "archive pending",
            findings,
            assessments: [
              resolved,
              {
                ...resolved,
                id: 1,
                resolution: undefined,
                findings: findings.map((_, index) => index),
              },
            ],
          }),
        },
        {
          reply: response("c2", {
            reason: "ok",
            findings: mode === "remaining" || mode === "unmapped" ? [item] : [],
            assessments:
              mode === "omitted" || mode === "unmapped"
                ? undefined
                : mode === "remaining"
                  ? [{ ...resolved, resolution: undefined, findings: [0] }]
                  : [
                      {
                        ...resolved,
                        evidence:
                          mode === "empty evidence"
                            ? ""
                            : "the existing archive test checks the saved reason",
                      },
                    ],
          }),
        },
      ];
      const { start, f, root, roles } = launch(script);
      const result = start();
      if (mode === "resolved") assertSucceeded(result);
      else {
        assert.notEqual(result.status, 0);
        assert.ok(
          !roles().includes("self") && !roles().includes("independent"),
        );
        const stored = launchRecord(root).verification as {
          history: { phase: string };
        };
        if (mode === "remaining")
          assert.equal(stored.history.phase, "rechecked");
        else assert.match(String(result.stdout), /Account for every concern/);
      }
      assert.deepEqual(
        JSON.parse(readLog(f, "compare-1-stdin").trim().split("\n").at(-1)!)
          .concerns,
        findings,
      );
    },
  );
}

for (const mode of ["omitted", "explicit", "unmapped", "partial", "resolved"]) {
  test(
    "recheck retains findings added without draft assessments: " + mode,
    () => {
      const first = { ...concern, kind: "technical" };
      const other = {
        ...first,
        clause: "check deletion",
        remaining: "verify deletion",
      };
      const both = mode === "partial" || mode === "resolved";
      const script = handoff([]);
      script.verify![0].reply = response("v", {
        expected: "retain",
        findings: both ? [first] : [],
      });
      script.verify![1] = { reply: accepted("v2") };
      const { checks: _, ...resolved } = disposition;
      script.compare = [
        {
          reply: response("c", {
            reason: "pending",
            assessments: mode === "explicit" ? [] : undefined,
            findings: mode === "partial" ? [first, other] : [other],
          }),
        },
        {
          reply: response("c2", {
            reason: "ok",
            findings: mode === "unmapped" ? [first] : [],
            assessments:
              mode === "resolved"
                ? [
                    resolved,
                    { ...resolved, id: 1, evidence: "deletion is asserted" },
                  ]
                : both
                  ? [resolved]
                  : undefined,
          }),
        },
      ];
      const { start, roles, f } = launch(script);
      const result = start();
      if (mode === "resolved") assertSucceeded(result);
      else {
        assert.notEqual(result.status, 0);
        assert.match(String(result.stdout), /Account for every concern/);
        assert.ok(
          !roles().includes("self") && !roles().includes("independent"),
        );
      }
      assert.deepEqual(
        JSON.parse(readLog(f, "compare-1-stdin").trim().split("\n").at(-1)!)
          .concerns,
        both ? [first, other] : [other],
      );
    },
  );
}
