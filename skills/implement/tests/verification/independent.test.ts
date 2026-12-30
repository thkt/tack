import { sha256 } from "../../scripts/launch/state.ts";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  fakeGh,
  fakeRounds,
  git,
  IMPLEMENTED,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  roundCalls,
  review,
  run,
  SCOPE_LINE,
  useLaunchFixture,
  startIssue,
  plannedFixture,
  worktreeOf,
} from "../fixtures/launcher.ts";
import { verified } from "./fixtures/replies.ts";
import {
  reducedAssertions,
  twoReviews,
  setup,
  freshVerification,
} from "./fixtures/setup.ts";

useLaunchFixture();
function assertSequence(roles: string[], ...expected: string[]) {
  assert.deepEqual(
    roles.filter((role) => role !== "implement"),
    expected,
  );
}
test("verification compares concrete tests without hypotheses and survives implementation failure", () => {
  const { f, worktree, start, resume, roles, read } = freshVerification({
    implement: [{ exit: 1, change: true }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) =>
    readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.deepEqual(
    JSON.parse(prompt("verify").split("\n").at(-1)!),
    f.plan.verification,
  );
  const saved = launchRecord(worktree).verification as {
    history: { original: { patch: string; dir: string } };
  };
  assert.match(saved.history.original.patch, /verify 0/);
  assert.doesNotMatch(prompt("verify"), /wrong hypothesis/);
  assert.match(prompt("implement"), /wrong hypothesis/);
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  assert.equal(git(worktree, "status", "--porcelain"), "");
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter((role) => role === "implement").length, 2);
  assert.equal(calls.at(-1), "implement");
  assertSequence(calls, "verify");
  assert.deepEqual(roles().slice(3).sort(), ["independent", "self"]);
});

test("verification conflict preserves both edits without partial application", () => {
  const { start, resume, worktree, read, roles } = setup({
    implement: [
      {
        ...IMPLEMENTED,
        files: { "result.test.ts": sampleTest("implement 0") },
      },
    ],
  });
  assertStopped(start(), "test-conflict");
  assert.equal(read("result.test.ts"), sampleTest("implement 0"));
  const record = launchRecord(worktree).verification as {
    history: { original: { dir: string } };
  };
  assert.equal(
    readFileSync(join(record.history.original.dir, "result.test.ts"), "utf8"),
    sampleTest("verify 0"),
  );
  writeFileSync(join(worktree, "branch.test.ts"), read("result.test.ts"));
  writeFileSync(join(worktree, "result.test.ts"), sampleTest("verify 0"));
  assertSucceeded(resume());
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  const calls = roles().slice(0, 2);
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertSequence(calls, "verify");
  assert.deepEqual(roles().slice(2).sort(), ["independent", "self"]);
});

test("verification rejects Issue drift after implementation without committing either side", () => {
  const issue = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
  const { f, start, resume, worktree, read, roles } = setup({
    implement: [{ ...IMPLEMENTED, issue }],
  });
  assertStopped(start(), "requirements-changed");
  assertStopped(resume(), "requirements-changed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  assert.equal(git(worktree, "rev-parse", "HEAD"), launchRecord(worktree).base);
  const calls = roles();
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assertSequence(calls, "verify");
  fakeRounds(f, {
    verify: [
      {},
      { files: { "result.spec.ts": sampleTest("verify 1") }, reply: verified },
    ],
    implement: [{}, IMPLEMENTED],
    reread: [IMPLEMENTED],
    ...CLEAN_REVIEWS,
  });
  const { plan: revised } = plannedFixture(f);
  assertSucceeded(run(f, (revised.next as { args: string[] }).args));
  assert.equal(read("result.spec.ts"), sampleTest("verify 1"));
  assert.equal(
    (launchRecord(worktree).verification as { issue_digest: string })
      .issue_digest,
    revised.issue_digest,
  );
});

test("verification catches a missed boundary before either review, then checks the integrated fix", () => {
  const { start, worktree, roles, f } = setup(
    {
      verify: [{ acceptance: true, reply: verified }],
      continue: [{ exit: 1 }],
    },
    true,
  );
  assertStopped(start(), "child-failed");
  const testAt = (file: string) =>
    spawnSync(process.execPath, ["test", file], { cwd: worktree }).status;
  assert.equal(testAt("implementation.test.ts"), 0);
  assert.equal(testAt("acceptance.test.ts"), 1);
  const calls = roles();
  assert.equal(calls.filter((role) => role === "implement").length, 1);
  assert.equal(calls.at(-1), "continue");
  assertSequence(calls, "verify", "continue");
  writeFileSync(
    join(worktree, "value.ts"),
    "export const allowed = (n:number) => n <= 10;",
  );
  fakeRounds(f, { continue: [{}, IMPLEMENTED], ...CLEAN_REVIEWS });
  assertSucceeded(run(f, ["resume", worktree]));
  assert.deepEqual(
    (launchRecord(worktree).checks as { outcome: string }[]).map(
      (row) => row.outcome,
    ),
    ["passed"],
  );
  assert.deepEqual(roles().slice(-2).sort(), ["independent", "self"]);
  writeFileSync(join(worktree, "package.json"), "{}");
  git(worktree, "commit", "-am", "remove check", "--amend");
  assertStopped(review(f), "check-unverified");
  assert.equal(roles().length, 6);
});

function assertExcludedGuidance(
  stopped: Record<string, unknown>,
  ...paths: string[]
) {
  assert.deepEqual(stopped.next, { action: "ask", condition: "joined-diff" });
  const detail = String(stopped.detail);
  for (const path of paths) assert.ok(detail.includes(path), path);

  const sentences = detail.toLowerCase().split(/[.!?]\s+/);
  function expectTogether(...phrases: string[]) {
    assert.ok(
      sentences.some((sentence) =>
        phrases.every((phrase) => sentence.includes(phrase)),
      ),
      `Missing guidance: ${phrases.join(" + ")}`,
    );
  }
  expectTogether("nothing", "integrated", "including", "tests");
  expectTogether("resume cannot", "approve", "regenerate");
  expectTogether("ask whether", "stopped", "inspection", "no progress");
  expectTogether("explicitly authorize", "separate run", "fresh checkout");
  expectTogether("helpers", "inside test files");
  expectTogether("implementation", "verification", "run again");
  expectTogether("after the answer", "operator", "originals untouched");
  expectTogether("checks local and remote publication", "before starting");
  expectTogether("--no-publish", "same mandatory checks", "capture");
  expectTogether("preserve both", "workspaces", "records", "either case");
  expectTogether("no in-place approval", "regeneration");
}

function originalDir(record: ReturnType<typeof launchRecord>) {
  const verification = record.verification as {
    history: { original: { dir: string } };
  };
  return verification.history.original.dir;
}

function assertResumeBlocked(
  { worktree, resume, roles }: ReturnType<typeof setup>,
  before: ReturnType<typeof launchRecord>,
  stopped: Record<string, unknown>,
) {
  const calls = roles();
  const resumed = assertStopped(resume(), "verification-non-test", "ask");
  assert.deepEqual(resumed.next, stopped.next);
  assert.equal(resumed.detail, stopped.detail);
  assert.deepEqual(roles(), calls);
  const after = launchRecord(worktree);
  assert.deepEqual(after.verification, before.verification);
  assert.deepEqual(after.implement, before.implement);
  assert.equal(git(worktree, "rev-parse", "HEAD"), before.base);
}

test("mixed verification preserves the reviewed test and reports excluded files before integration", () => {
  const files = {
    "accepted.test.ts": sampleTest("test"),
    "product.ts": "wrong",
    "README.md": "wrong",
  };
  const scenario = setup({
    verify: [
      { files, reply: verified },
      { files: { "accepted.test.ts": "clean" }, reply: verified },
    ],
    implement: [{ ...IMPLEMENTED, files: { "implementation.ts": "kept" } }],
  });
  const { start, worktree, read, roles, f } = scenario;
  const stopped = assertStopped(start(), "verification-non-test", "ask");
  assert.ok(!existsSync(join(f.logs, "mapping-input")));
  const instruction = readFileSync(join(f.logs, "implement-0-stdin"), "utf8");
  assert.ok(instruction.includes(SCOPE_LINE));
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(read("README.md"), "readme\n");
  for (const path of ["product.ts", "accepted.test.ts"])
    assert.equal(existsSync(join(worktree, path)), false);
  const saved = launchRecord(worktree);
  const dir = originalDir(saved);
  assertExcludedGuidance(stopped, dir, worktree, "product.ts", "README.md");
  for (const [path, text] of Object.entries(files))
    assert.equal(readFileSync(join(dir, path), "utf8"), text);
  assertResumeBlocked(scenario, saved, stopped);
  assert.ok(!existsSync(join(worktree, "accepted.test.ts")));
  assert.equal(roles().filter((role) => role === "verify").length, 1);
  assert.equal(read("implementation.ts"), "kept");
  assert.equal(roles().filter((role) => role === "implement").length, 1);
  for (const [path, text] of Object.entries(files))
    assert.equal(readFileSync(join(dir, path), "utf8"), text);
});

test("resume checks the saved patch even when its path list claims only tests", () => {
  const scenario = setup({
    implement: [{ exit: 1 }, IMPLEMENTED],
  });
  const { start, resume, f, read, worktree } = scenario;
  assertStopped(start(), "child-failed");
  rewriteLaunch(f, (stored) => {
    const record = stored.verification as {
      history: { original: { patch: string } };
      body: string;
    };
    const { history } = record;
    history.original.patch = history.original.patch.replaceAll(
      "result.test.ts",
      "other.ts",
    );
    const seal = sha256(
      JSON.stringify([stored.base, stored.issue_digest, record.body, history]),
    );
    return { ...stored, verification: { ...record, seal } };
  });
  const saved = launchRecord(worktree);
  const original = originalDir(saved);
  const originalTest = readFileSync(join(original, "result.test.ts"), "utf8");
  const stopped = assertStopped(resume(), "verification-non-test", "ask");
  assertExcludedGuidance(stopped, original, worktree, "other.ts");
  assert.equal(read("CHANGE.md"), "implement 1\n");
  const implemented = launchRecord(worktree);
  assert.deepEqual(implemented.verification, saved.verification);
  assertResumeBlocked(scenario, implemented, stopped);
  assert.equal(read("CHANGE.md"), "implement 1\n");
  for (const path of ["other.ts", "result.test.ts"])
    assert.equal(existsSync(join(worktree, path)), false);
  assert.equal(
    readFileSync(join(original, "result.test.ts"), "utf8"),
    originalTest,
  );
});

test("a newly agreed Issue resumes a mixed reread without losing earlier work", () => {
  const { start, f, worktree, read } = setup({
    verify: [
      {
        files: { "first.test.ts": sampleTest("original") },
        reply: verified,
      },
      {
        files: {
          "second.spec.ts": sampleTest("new"),
          "source.ts": "invalid",
        },
        reply: verified,
      },
    ],
    reread: [{ ...IMPLEMENTED, files: { "feature.ts": "revised" } }],
    ...twoReviews,
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  const stopped = assertStopped(
    run(f, (revised.next as { args: string[] }).args),
    "verification-non-test",
    "ask",
  );
  assert.match(String(stopped.detail), /source.ts/);
  assert.equal(read("first.test.ts"), sampleTest("original"));
  assertStopped(run(f, ["resume", worktree]), "verification-non-test");
  for (const path of ["feature.ts", "source.ts", "second.spec.ts"])
    assert.ok(!existsSync(join(worktree, path)));
  assert.equal(roundCalls(f).filter((c) => c.role === "reread").length, 0);
});
test("explicit continue keeps an interrupted reread for the next resume", () => {
  const { start, resume, f, worktree, roles, read } = setup({
    verify: [
      { files: { "first.test.ts": sampleTest("original") }, reply: verified },
      {
        files: { ...reducedAssertions, "second.spec.ts": sampleTest("new") },
        reply: verified,
      },
    ],
    reread: [
      { ...IMPLEMENTED, files: { "feature.ts": "revised" } },
      { ...IMPLEMENTED, files: { "feature.ts": "repeated" } },
    ],
    continue: [IMPLEMENTED],
    ...twoReviews,
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  writeFileSync(join(f.logs, "interrupt-mapping"), "reread");
  assertStopped(
    run(f, (revised.next as { args: string[] }).args),
    "verification-failed",
  );
  assertSucceeded(run(f, ["resume", worktree, "--recover", "continue"]));
  assertSucceeded(resume());
  assert.equal(roles().filter((role) => role === "reread").length, 1);
  assert.equal(read("feature.ts"), "revised");
  const record = launchRecord(worktree);
  assert.equal((record.rereads as unknown[]).length, 1);
  assert.equal(record.pending_turn, undefined);
  assert.equal(record.pending_reread, undefined);
});

test("a successful return to A repeats verification, integration and review even with the original tree", () => {
  const { f, start, worktree } = setup({});
  assertSucceeded(start());
  const change = (body: string) => {
    fakeGh(f, { ...ISSUE_REPLY, body });
    return startIssue(f);
  };
  fakeRounds(f, {
    verify: [
      {},
      { exit: 1 },
      { files: { "result.test.ts": sampleTest("verify 0") }, reply: verified },
    ],
    reread: [IMPLEMENTED],
    self: [{}, ...CLEAN_REVIEWS.self],
    independent: [{}, ...CLEAN_REVIEWS.independent],
  });
  assertStopped(change(ISSUE_REPLY.body + " B"), "verification-failed");
  assertSucceeded(change(ISSUE_REPLY.body));
  const record = launchRecord(worktree);
  assert.equal((record.rereads as unknown[]).length, 1);
  assert.equal((record.reviews as unknown[]).length, 2);
});

const formatBase = {
  "skills/prior.test.ts": "// keep  spacing\n",
  "package.json": JSON.stringify({
    scripts: {
      format: "bun fmt --no-script bin skills",
      "format:check": "bun run format --check",
    },
  }),
};

test("formatter errors stop before the joined audit", () => {
  const { start, f } = setup(
    {
      verify: [
        { files: { "skills/broken.test.ts": "const = ;" }, reply: verified },
      ],
    },
    false,
    ISSUE_REPLY.body,
    formatBase,
  );
  const result = assertStopped(start(), "verification-failed");
  assert.match(String(result.detail), /Cannot format independent tests/);
  assert.ok(!existsSync(join(f.logs, "mapping-input")));
});

test("review and integration receive formatted new tests only inside Bun formatter roots", () => {
  const raw =
    'import {test,expect} from "bun:test";test("help",()=>expect(1).toBe(1));\n';
  const existing = formatBase["skills/prior.test.ts"];
  const { f, start, read } = setup(
    {
      verify: [
        {
          files: {
            "skills/help.test.ts": raw,
            "skills/prior.test.ts": existing + raw,
            "outside.test.ts": raw,
          },
          reply: verified,
        },
      ],
    },
    false,
    ISSUE_REPLY.body,
    formatBase,
  );
  assertSucceeded(start());
  const { patch } = (
    launchRecord(worktreeOf(f)).verification as {
      history: { original: { patch: string } };
    }
  ).history.original;
  assert.match(patch, /\+test\("help", \(\) => expect\(1\).toBe\(1\)\);/);
  assert.equal(
    read("skills/help.test.ts"),
    'import { test, expect } from "bun:test";\ntest("help", () => expect(1).toBe(1));\n',
  );
  assert.equal(read("skills/prior.test.ts"), existing + raw);
  assert.equal(read("outside.test.ts"), raw);
});
