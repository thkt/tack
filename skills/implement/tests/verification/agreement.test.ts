import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { draft } from "./fixtures/replies.ts";
import { stubBun } from "./fixtures/setup.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";

import {
  type Fixture,
  checkedPackage,
  assertSucceeded,
  assertStopped,
  launchEnv,
  rewriteLaunch,
  commitToBase,
  SCRIPT,
  CLEAN_REVIEWS,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  launchPathOf,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  startIssue,
  replayFixture,
  plannedFixture,
  worktreeOf,
  roundWorker,
} from "../fixtures/launcher.ts";
import { waitFor } from "../fixtures/process.ts";

import { accepted, readLog } from "./fixtures/workers.ts";
useLaunchFixture();
const roundsBody =
  "## 範囲\n\n- Stop after three failures in the same agreement, ignoring successful rounds.";
const stopCode =
  "export const stops = (rounds: boolean[]) => rounds.filter(Boolean).length >= 3;\n";
const gap =
  'import {test,expect} from "bun:test";\nimport {stops} from "./settling";\ntest("gap", () => expect(stops([true,true,false,true])).toBe(true));\n';
const roundsFixture = replayFixture(() => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: roundsBody });
  commitToBase(f, {
    "settling.ts": stopCode,
    ...checkedPackage("bun test"),
  });
  stubBun(f);
  return plannedFixture(f);
});

test("the test author runs first and the implementation uses the same checkout before both reviews", () => {
  const f = roundsFixture();
  const joined = join(f.logs, "joined");
  const testSource =
    gap +
    'if (require("node:fs").existsSync("CHANGE.md")) require("node:fs").writeFileSync(' +
    JSON.stringify(joined) +
    ", String(stops([true,true,false,true])));\n";
  fakeRounds(f, {
    ...CLEAN_REVIEWS,
    implement: [IMPLEMENTED],
    verify: [
      {
        files: { "gap.test.ts": testSource },
        reply: draft("author", "stop"),
      },
    ],
  });
  const args = f.plan.next.args;
  const root = worktreeOf(f);
  roundWorker(f, {
    beforeReply: `
const exec = require("node:child_process");
if (role === "verify" || role === "implement") {
  const gitDir = fs.readFileSync(${JSON.stringify(join(root, ".git"))}, "utf8").trim().replace(/^gitdir: /, "");
  const readState = () => JSON.parse(fs.readFileSync(gitDir + "/agent-gate/launch.json", "utf8"));
  const state = readState();
  if(role==="verify" && (state.implement||fs.existsSync("CHANGE.md"))) process.exit(1);
if(role==="implement" && !fs.existsSync("gap.test.ts")) process.exit(2);
fs.writeFileSync(logs+"/"+role+"-cwd",process.cwd());
fs.writeFileSync(logs+"/"+role+"-head",exec.execFileSync("git",["rev-parse","HEAD"]));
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
  });
  assertSucceeded(run(f, args));
  const calls = roundCalls(f);
  const current = launchRecord(root);
  const ids = new Set<string>();
  for (const role of ["verify", "implement"]) {
    const call = calls.find((item) => item.role === role);
    assert.ok(call, role);
    assert.ok(!call.args.includes("--continue"));
    assert.ok(!call.args.includes("--resume"));
    const flag = call.args.indexOf("--session-id");
    if (flag >= 0) {
      const id = call.args[flag + 1]!;
      assert.ok(!ids.has(id));
      ids.add(id);
    }
    const input = readLog(f, role + "-0-stdin");
    assert.ok(input.includes("Stop after three failures"));
    assert.deepEqual(JSON.parse(readLog(f, role + "-checks")), [1, 0]);
    assert.equal(readLog(f, role + "-head").trim(), current.base);
    assert.equal(
      readLog(f, role + "-generation"),
      JSON.stringify([current.base, current.agreement_generation]),
    );
  }
  assert.ok(
    (current.integration as { required: string[] }).required.includes(
      "gap.test.ts",
    ),
  );
  for (const reviewer of ["independent", "self"])
    assert.equal(readLog(f, reviewer + "-result"), "true");
  const saved = (record: Record<string, unknown>) => {
    const impl = record.implement as {
      session_id: string;
      issue_digest: string;
      tree: string;
    };
    const draft = record.verification as {
      issue_digest: string;
      history: { original: { dir: string; session_id: string } };
    };
    assert.equal(impl.session_id, "s-1");
    assert.equal(draft.history.original.session_id, "author");
    assert.ok(impl.issue_digest && impl.tree);
    assert.equal(impl.issue_digest, draft.issue_digest);
    assert.equal(
      readFileSync(join(draft.history.original.dir, "gap.test.ts"), "utf8"),
      testSource,
    );
    return { impl, history: draft.history };
  };
  const before = saved(current);
  assert.equal(readLog(f, "verify-cwd"), readLog(f, "implement-cwd"));
  assert.deepEqual(
    calls.slice(0, 2).map((c) => c.role),
    ["verify", "implement"],
  );
  assertSucceeded(run(f, ["resume", root]));
  assert.deepEqual(saved(launchRecord(root)), before);
  assert.deepEqual(
    roundCalls(f)
      .map((c) => c.role)
      .sort(),
    ["implement", "independent", "self", "verify"],
  );
});
const beforeLateCompletion = replayFixture(() => {
  const f = fixture();
  commitToBase(f, { "edition.txt": "old base" });
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { verify: [{ exit: 1 }], implement: [{ exit: 1 }] });
  assertStopped(startIssue(f), "verification-failed");
  return f;
});

async function changeWhileWaiting(f: Fixture, late: string, drift: string) {
  const calls = roundCalls(f);
  const previousCalls = (role: string) =>
    calls.filter((call) => call.role === role).length;
  const lateIndex = previousCalls(late);
  const root = worktreeOf(f);
  const hold = join(f.logs, "hold");
  const release = join(f.logs, "release");
  const work = (id: string, session = id) => ({
    reply: { session_id: session, result: id },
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
      ...(late === "implement" ? [work("old-work")] : []),
      work("new-work"),
    ],
    reread: [work("new-work")],
  });
  roundWorker(f, {
    beforeReply: `
if (role === "${late}" && index === ${lateIndex}) {
  fs.writeFileSync(logs + "/hold", role);
  waitForValue(() => fs.existsSync(logs + "/release"), 150000, 40);
}
`,
  });

  const child = spawn(
    process.execPath,
    [
      "-e",
      `import { runLogged } from ${JSON.stringify(SCRIPT)}; await runLogged({worktree:process.argv[1]},process.argv[2]);`,
      root,
      dirname(launchPathOf(f)),
    ],
    { env: launchEnv(f), stdio: ["ignore", "ignore", "pipe"] },
  );
  const errors = text(child.stderr);
  const exited = once(child, "close");
  try {
    await waitFor(() => existsSync(hold) || child.exitCode !== null, 60000);
    if (child.exitCode !== null) assert.fail(await errors);
    assert.ok(existsSync(hold), "worker did not reach the hold");
    if (late === "verify")
      assert.equal(launchRecord(root).implement, undefined);
    else assert.ok(roundCalls(f).some((call) => call.role === "verify"));
    const old = launchRecord(root);
    if (drift === "agreement") {
      fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" });
      const changed = run(f, ["resume", root]);
      assertStopped(changed, "requirements-changed", "verify");
      fakeGh(f, ISSUE_REPLY);
    } else {
      commitToBase(f, { "edition.txt": "new base" });
      const base = git(f.repo, "rev-parse", "HEAD");
      git(root, "merge", "--ff-only", base);
      rewriteLaunch(f, (record) => ({ ...record, base }));
    }
    const startIndex = roundCalls(f).length;
    assertSucceeded(startIssue(f));

    const approved = launchRecord(root);
    const fresh = roundCalls(f)
      .slice(startIndex)
      .map((call) => call.role);
    assert.ok(fresh.includes("verify"));
    assert.ok(fresh.includes("implement") || fresh.includes("reread"));
    assert.ok(fresh.includes("independent") && fresh.includes("self"));
    assert.equal(readFileSync(join(root, "answer.txt"), "utf8"), "new-work");
    assert.equal(child.exitCode, null);
    return { old, approved };
  } finally {
    writeFileSync(release, "finish");
    const [code] = await exited;
    assert.equal(code, 0, await errors);
  }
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
        const f = beforeLateCompletion();
        const root = worktreeOf(f);
        const { old, approved } = await changeWhileWaiting(f, late, drift);
        if (drift === "agreement")
          assert.notEqual(
            approved.agreement_generation,
            old.agreement_generation,
          );
        else assert.notEqual(approved.base, old.base);
        const verification = approved.verification as {
          base: string;
          history: { original: { session_id: string } };
        };
        assert.ok(verification);
        assert.equal(verification.base, approved.base);
        assert.equal(verification.history.original.session_id, "new-check");
        const after = launchRecord(root);
        for (const field of [
          "base",
          "agreement_generation",
          "implement",
          "verification",
          "reviews",
          "invalidated_verification_dirs",
          "invalidated_work",
        ]) {
          assert.deepEqual(after[field], approved[field], field);
        }

        const archived = (
          after.invalidated_work as Record<string, unknown>[]
        ).find((item) => item.reason === drift && item.base === old.base);
        assert.ok(archived);
        if (late === "implement") {
          assert.deepEqual(archived.verification, old.verification);
          assert.deepEqual(archived.implement, old.implement);
        } else {
          assert.equal(archived.implement, undefined);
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
