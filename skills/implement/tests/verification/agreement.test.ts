import { spawn } from "node:child_process";
import { stubBun } from "./_verification.ts";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { rechecked } from "./_replies.ts";
import {
  checkedPackage,
  editId,
  assertSucceeded,
  assertStopped,
  launchEnv,
  waitFor,
  rewriteLaunch,
  commitToBase,
  CLEAN_REVIEWS,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  interruptedId,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  startIssue,
  replayFixture,
  plannedFixture,
  worktreeOf,
  roundWorker,
} from "../fixtures/_launch-fixture.ts";

import {
  blocking,
  response,
  accepted,
  assessment,
  readLog,
} from "./_workers.ts";
useLaunchFixture();
const roundsBody =
  "## 範囲\n\n- Stop after three failures in the same agreement, ignoring successful rounds.";
const stopCode =
  "export const stops = (rounds: boolean[]) => rounds.filter(Boolean).length >= 3;\n";
const gap = (stop: boolean) =>
  'import { test, expect } from "bun:test";\nimport { stops } from "./settling";\n' +
  'test("gap", () => expect(stops([true,true,false,true])).toBe(' +
  stop +
  "));\n";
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
            reply: response("revision", {
              expected: roundsBody,
              findings: [],
              changes: bothWrong
                ? {
                    [path]: {
                      replace: [
                        "expect(stops([true,true,false,true])).toBe(true)",
                      ],
                    },
                  }
                : undefined,
            }),
          },
        ],
        compare: [assessment("first", [issue]), rechecked("second")],
        continue: [{ exit: 1 }],
      });
      roundWorker(f, {
        beforeReply:
          'if (role === "compare" && fs.existsSync("gap.test.ts")) fs.writeFileSync(logs + "/seen-" + index, fs.readFileSync("gap.test.ts"));',
      });
      const result = run(f, f.plan.next.args);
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
        assertStopped(result, "child-failed", "ask");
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
      const args = f.plan.next.args;
      const root = worktreeOf(f);
      roundWorker(f, {
        ...blocking(waiting),
        beforeReply: `
const exec = require("node:child_process");
if (role === "verify" || role === "implement") {
  const gitDir = fs.readFileSync(${JSON.stringify(join(root, ".git"))}, "utf8").trim().replace(/^gitdir: /, "");
  const readState = () => JSON.parse(fs.readFileSync(gitDir + "/agent-gate/launch.json", "utf8"));
  const state = readState();
  if (role === "${waiting}") {
    const first = role === "verify" ? "implement" : "verification";
    const session = first === "implement" ? "s-1" : "author";
    const saved = waitForValue(() => {
      const entry = readState()[first];
      return (first==="implement" ? entry?.session_id === session : entry?.history?.phase==="compared" && entry.history.original.session_id===session) && entry;
    }, 10000, 30);
    if (saved) fs.writeFileSync(logs + "/first", JSON.stringify(saved));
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
      });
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
      assert.ok(existsSync(join(f.logs, "released")));
    },
  );
}

const beforeLateCompletion = replayFixture(() => {
  const f = fixture();
  commitToBase(f, { "edition.txt": "old base" });
  fakeGh(f, ISSUE_REPLY);
  fakeRounds(f, { verify: [{ exit: 1 }], implement: [{ exit: 1 }] });
  assertStopped(startIssue(f), "verification-failed", "ask");
  return f;
});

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
        const previousCalls = (role: string) =>
          roundCalls(f).filter((call) => call.role === role).length;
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
            work("old-work", interruptedId(f)),
            work("new-work"),
          ],
          compare: [assessment("one"), assessment("two")],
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
        const rounds = new URL("../../scripts/rounds.ts", import.meta.url)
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
        let archive: { dir: string; record: unknown } | undefined;
        let priorTree: string | undefined;
        let previousBase: unknown;
        try {
          await waitFor(
            () => existsSync(hold) || child.exitCode !== null,
            60000,
          );
          assert.ok(existsSync(hold), errors);
          const first = late === "implement" ? "verification" : "implement";
          const saved = await waitFor(() => {
            const result = launchRecord(root)[first] as
              | {
                  history?: { phase: string; original: { session_id: string } };
                  reply?: string;
                  tree?: string;
                }
              | undefined;
            return first === "verification"
              ? result?.history?.phase === "compared" &&
                  result.history.original.session_id === "old-check"
              : result?.reply === "old-work" && !!result.tree;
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
            assertStopped(changed, "requirements-changed", "verify");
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
            history: { original: { session_id: string } };
          };
          assert.ok(verification);
          assert.equal(verification.base, approved.base);
          assert.equal(verification.history.original.session_id, "new-check");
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
            archive = { dir, record: previous };
            assert.partialDeepStrictEqual(previous, {
              base: previousBase,
              body: ISSUE_REPLY.body,
              history: { original: { session_id: "old-check" } },
            });
          } else {
            priorTree = (old.implement as { tree: string }).tree;
            assert.ok(priorTree);
            assert.partialDeepStrictEqual(approved.invalidated_work, [
              { implement: { tree: priorTree } },
            ]);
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
          "invalidated_work",
        ]) {
          assert.deepEqual(after[field], approved[field], field);
        }
        const invalidated = after.invalidated_work as {
          reason: string;
          base: string;
          verification?: unknown;
          implement?: { tree: string };
        }[];
        assert.ok(
          invalidated.some(
            (item) =>
              item.reason === drift &&
              item.base === previousBase &&
              (archive
                ? JSON.stringify(item.verification) ===
                  JSON.stringify(archive.record)
                : item.implement?.tree === priorTree),
          ),
        );
        if (archive) {
          assert.equal(
            readFileSync(join(archive.dir, "result.test.ts"), "utf8"),
            sampleTest("old-check"),
          );
        }
        if (priorTree) {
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
