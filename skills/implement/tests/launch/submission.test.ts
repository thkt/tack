import { fresh, start, args, resume, rejectCommit } from "./fixture.ts";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import {
  assertSucceeded,
  checkedPackage,
  commitToBase,
  rewriteLaunch,
  git,
  headOf,
  twoReviews,
  IMPLEMENTED,
  ISSUE_REPLY,
  assertStopped,
  fakeGh,
  fakeRounds,
  roundCalls,
  roundWorker,
  launchRecord,
  run,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/launcher.ts";
import { logLines } from "../fixtures/command.ts";
import { stubBun } from "../verification/fixtures/setup.ts";

useLaunchFixture();

const names = ["lint", "test:run", "test:dom", "typecheck", "build:check"];
function submission(failure?: string, rejectOnce = false) {
  const f = fresh();
  stubBun(f);
  const pkg = checkedPackage("exit 0");
  const manifest = JSON.parse(pkg["package.json"]);
  delete manifest.scripts["check:feedback"];
  manifest.scripts["check:development"] = "exit 0";
  for (const name of names)
    manifest.scripts[name] =
      `echo ${name} >> "${f.logs}/submission"; echo "$REIN_FULL $PWD" >> "${f.logs}/copies"; if [ "$CHECK_OFFLINE" = yes ]; then exit 5; fi; exit ${name === failure ? 5 : 0}`;
  commitToBase(f, {
    ...pkg,
    "package.json": JSON.stringify(manifest),
  });
  fakeRounds(f, {
    implement: [IMPLEMENTED],
    ...twoReviews,
    continue: [{ reply: { session_id: "s-1", result: "unchanged" } }],
  });
  if (rejectOnce)
    rejectCommit(
      f,
      'if [ ! -f "$LOGS/rejected" ]; then touch "$LOGS/rejected"; exit 1; fi',
    );
  const plan = start(f, "--no-publish");
  const before = git(f.repo, "rev-parse", "HEAD");
  const result = run(f, [...args(plan), "--checks", names.join(",")]);
  const root = worktreeOf(f);
  const checks = launchRecord(root).checks as {
    script?: string;
    results: Record<string, number | null>;
  }[];
  return {
    f,
    before,
    result,
    root,
    checks,
    calls: () => logLines(f, "submission"),
  };
}
test("submission rejects changing a selected check or using shell syntax", () => {
  const f = fresh();
  const pkg = checkedPackage("exit 0");
  const manifest = JSON.parse(pkg["package.json"]);
  manifest.scripts["lint"] = manifest.scripts["lint;true"] = "exit 0";
  commitToBase(f, { ...pkg, "package.json": JSON.stringify(manifest) });
  const command = ["start", "42", "--repo", f.repo, "--no-publish", "--checks"];
  const plan = assertSucceeded(run(f, [...command, "lint"]));
  assert.deepEqual(plan.required_scripts, ["lint"]);
  const changed = args(plan).with(-1, "check:feedback");
  assertStopped(run(f, changed), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
  const open = args(start(f, "--no-publish"));
  assertStopped(run(f, [...open, "--checks", "lint;true"]), "check-unverified");
  fakeGh(f, { ...ISSUE_REPLY, comments: [{ body: "updated" }] });
  assertStopped(run(f, [...open, "--checks", "lint"]), "confirmation-mismatch");
  assert.equal(existsSync(worktreeOf(f)), false);
});

test("a failed typecheck stops submission before commit without retrying", () => {
  const { result, root, before, checks, calls } = submission("typecheck");
  const stop = assertStopped(result, "check-failed");
  assert.ok(String(stop.detail).startsWith("typecheck exited 5 "));
  assert.equal(git(root, "rev-parse", "HEAD"), before);
  assert.equal(checks.length, 1);
  for (const check of checks)
    assert.deepEqual(check.results, {
      lint: 0,
      "test:run": 0,
      "test:dom": 0,
      typecheck: 5,
      "build:check": null,
    });
  assert.equal(checks.at(-1)?.script, "typecheck");
  const ran = names.slice(0, 4);
  assert.deepEqual(calls(), ran);
});
test("submission runs in one isolated copy and only repeats when the order changes", () => {
  const { f, result, root, before, checks, calls } = submission();
  assertSucceeded(result);
  assert.notEqual(git(root, "rev-parse", "HEAD"), before);
  assert.equal(checks.length, 1);
  assert.deepEqual(
    checks[0].results,
    Object.fromEntries(names.map((name) => [name, 0])),
  );
  assert.deepEqual(calls(), names);
  const copies = logLines(f, "copies");
  assert.equal(copies.length, names.length);
  assert.equal(new Set(copies).size, 1);
  assert.match(copies[0], /^1 \/./);
  assert.notEqual(copies[0], "1 " + root);
  assert.notEqual(copies[0], "1 " + f.repo);
  resume(f, start(f));
  assert.deepEqual(calls(), names);
  const reversed = names.toReversed();
  resume(f, start(f, "--checks", reversed.join(",")));
  assert.deepEqual(calls(), [...names, ...reversed]);
  assert.equal((launchRecord(root).checks as unknown[]).length, 2);
});

function rejectedSubmission() {
  const { f, result, root, before, calls } = submission(undefined, true);
  const retry = assertStopped(result, "commit-failed");
  assert.equal(headOf(f), before);
  assert.deepEqual(calls(), names);
  return { f, root, before, calls, retry: args(retry) };
}

test("retry after hook rejection rechecks before commit and skips checks after commit", () => {
  const { f, root, before, calls, retry } = rejectedSubmission();
  assertSucceeded(run(f, retry));
  assert.notEqual(headOf(f), before);
  assert.deepEqual(calls(), [...names, ...names]);
  assertSucceeded(run(f, ["resume", root], { CHECK_OFFLINE: "yes" }));
  assert.deepEqual(calls(), [...names, ...names]);
});

test("a previously passing check that fails on retry stops without calling a repair worker", () => {
  const { f, before, calls, retry } = rejectedSubmission();
  const blocked = assertStopped(
    run(f, retry, { CHECK_OFFLINE: "yes" }),
    "check-failed",
    "verify",
  );
  assert.equal(headOf(f), before);
  assert.deepEqual(calls(), [...names, names[0]]);
  assertSucceeded(run(f, args(blocked)));
  assert.notEqual(headOf(f), before);
  assert.deepEqual(calls(), [...names, names[0], ...names]);
  assert.ok(
    !roundCalls(f).some(({ role }) => role === "continue" || role === "repair"),
  );
});

test("renewed review starts isolation before the reviewer replies even after a passing check", () => {
  const { f, calls, retry } = rejectedSubmission();
  rewriteLaunch(f, (stored) => ({ ...stored, reviews: [] }));
  roundWorker(f, {
    beforeReply: String.raw`
if (role === "independent") {
  const started = () => fs.readFileSync(logs + "/copies", "utf8").split("\n")[${names.length}]?.startsWith("1 ");
  if (!waitForValue(started, 5000)) process.exit(1);
}`,
  });
  assertSucceeded(run(f, retry));
  assert.equal(
    roundCalls(f).filter(({ role }) => role === "independent").length,
    2,
  );
  assert.deepEqual(calls(), [...names, ...names]);
});
