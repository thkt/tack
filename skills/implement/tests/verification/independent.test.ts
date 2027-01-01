import { sha256 } from "../../scripts/launch/state.ts";

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  sampleTest,
  assertStopped,
  assertSucceeded,
  CLEAN_REVIEWS,
  twoReviews,
  REAGREEMENT,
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
  useLaunchFixture,
  useIsolatedHome,
  startIssue,
  plannedFixture,
  planFor,
  worktreeOf,
} from "../fixtures/launcher.ts";
import { draft, finding, verified } from "./fixtures/replies.ts";
import { setup, freshVerification } from "./fixtures/setup.ts";

useLaunchFixture();
useIsolatedHome();
function assertSequence(roles: string[], ...expected: string[]) {
  assert.deepEqual(
    roles.filter((role) => role !== "implement"),
    expected,
  );
}
test("the test author works without hypotheses and is not repeated on implementation retry", () => {
  const { f, worktree, start, resume, roles, read } = freshVerification({
    implement: [{ exit: 1, change: true }, IMPLEMENTED],
  });
  assertStopped(start(), "child-failed");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const prompt = (role: string) =>
    readFileSync(join(f.logs, role + "-0-stdin"), "utf8");
  assert.match(prompt("implement"), /wrong hypothesis/);
  assert.deepEqual(roles(), ["verify", "implement"]);
  assertSucceeded(resume());
  assert.deepEqual(
    JSON.parse(prompt("verify").split("\n").at(-1)!),
    f.plan.verification,
  );
  assert.doesNotMatch(prompt("verify"), /wrong hypothesis/);
  assert.equal(read("result.test.ts"), sampleTest("verify 0"));
  assert.equal(git(worktree, "status", "--porcelain"), "");
  const calls = roles().slice(0, 3);
  assert.equal(calls.filter((role) => role === "implement").length, 2);
  assert.equal(calls[0], "verify");
  assertSequence(calls, "verify");
  assert.deepEqual(roles().slice(3).sort(), ["independent"]);
});

test("verification cannot borrow dependencies from the project or its ancestors", () => {
  const { f, start, worktree } = setup({});
  const env = { HOME: process.env.HOME!, XDG_DATA_HOME: join(f.repo, ".data") };
  assertSucceeded(start(env));
  const initial = launchRecord(worktree);
  fakeRounds(f, REAGREEMENT);
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " updated" });
  assertSucceeded(run(f, planFor(f), env));
  const copies = [initial, launchRecord(worktree)].flatMap((record) => [
    originalDir(record),
    (record.integration as { dir: string }).dir,
  ]);
  const resolve = (dir: string) =>
    createRequire(join(dir, "index.js")).resolve("only-in-parent");
  const assertIsolated = () => {
    for (const dir of copies)
      assert.throws(() => resolve(dir), { code: "MODULE_NOT_FOUND" });
  };
  assertIsolated();
  for (const parent of [f.repo, f.root]) {
    const dep = join(parent, "node_modules", "only-in-parent");
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dep, "index.js"), "module.exports=1");
    assert.equal(resolve(parent), join(dep, "index.js"));
  }
  assertIsolated();
});

test("a fixture cannot replace an executable test", () => {
  const path = "test/fixtures/server.ts";
  const { start, roles } = setup(
    {
      verify: [{ files: { [path]: "export const id = 0;" }, reply: verified }],
    },
    false,
    ISSUE_REPLY.body,
    { [path]: "export const id = 1;" },
  );
  const stop = assertStopped(start(), "verification-failed");
  assert.match(String(stop.detail), /Missing required tests/);
  assert.deepEqual(roles(), ["verify"]);
});

test("changing a submitted fixture blocks acceptance even when its test still passes", () => {
  const path = "test/fixtures/server.ts";
  const { start, roles, read } = setup(
    {
      verify: [
        {
          files: {
            "server.test.ts": sampleTest("server"),
            [path]: "export const id = 0;",
          },
          reply: verified,
        },
      ],
      implement: [
        { ...IMPLEMENTED, files: { [path]: "export const id = 2;" } },
      ],
    },
    false,
    ISSUE_REPLY.body,
    { [path]: "export const id = 1;" },
  );
  const stop = assertStopped(start(), "verification-failed");
  assert.match(String(stop.detail), /Independent tests changed/);
  assert.equal(read(path), "export const id = 2;");
  assert.deepEqual(roles(), ["verify", "implement"]);
});

test("implementation cannot replace a base test outside the independent patch", () => {
  const { start } = setup(
    {
      implement: [
        {
          ...IMPLEMENTED,
          files: { "implementation.test.ts": sampleTest("replacement") },
        },
      ],
    },
    true,
  );
  const stop = assertStopped(start(), "verification-failed");
  assert.match(
    String(stop.detail),
    /Independent tests changed after submission: implementation\.test\.ts/,
  );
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
  const stop = assertStopped(start(), "verification-failed");
  assert.match(String(stop.detail), /Independent tests changed/);
  assert.equal(read("result.test.ts"), sampleTest("implement 0"));
  assert.match(JSON.stringify(launchRecord(worktree).verification), /verify 0/);
  assertStopped(resume(), "verification-failed");
  assert.deepEqual(roles(), ["verify", "implement"]);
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

const above =
  'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("above",()=>expect(allowed(11)).toBe(false));';

function boundary(limit: number) {
  const files = {
    "value.ts": `export const allowed=(n:number)=>n<=${limit};`,
    "above.test.ts": above,
  };
  return setup(
    {
      verify: [{ acceptance: true, reply: verified }],
      implement: [{ ...IMPLEMENTED, files }],
    },
    true,
  );
}

for (const [limit, file] of [
  [9, "acceptance.test.ts"],
  [11, "above.test.ts"],
] as const) {
  test(`${file} blocks review and commit for limit ${limit}`, () => {
    const { start, worktree, roles } = boundary(limit);
    const failure = assertStopped(start(), "verification-failed");
    assert.equal(
      String(failure.detail).split("\n")[0],
      `Acceptance failed: ${file}`,
    );
    assert.deepEqual(roles(), ["verify", "implement"]);
    assert.equal(
      git(worktree, "rev-parse", "HEAD"),
      launchRecord(worktree).base,
    );
  });
}

test("review requires a checked change including the new regression test", () => {
  const fixed = boundary(10);
  assertSucceeded(fixed.start());
  assert.equal(git(fixed.worktree, "show", "HEAD:above.test.ts"), above);
  assert.deepEqual(fixed.roles().slice(-1), ["independent"]);
  writeFileSync(join(fixed.worktree, "package.json"), "{}");
  git(fixed.worktree, "commit", "-am", "remove check", "--amend");
  assertStopped(review(fixed.f), "check-unverified");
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
  expectTogether("helpers", "test/fixtures/", "tests/fixtures/");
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
    "src/fixtures/product.ts": "wrong",
    "README.md": "wrong",
  };
  const scenario = setup(
    {
      verify: [
        { files, reply: draft("v", "pending", [finding("limit unclear")]) },
        { files: { "accepted.test.ts": "clean" }, reply: verified },
      ],
      implement: [{ ...IMPLEMENTED, files: { "implementation.ts": "kept" } }],
    },
    false,
    ISSUE_REPLY.body,
    { "src/fixtures/base.ts": "export {};" },
  );
  const { start, worktree, read, roles } = scenario;
  const stopped = assertStopped(start(), "verification-non-test", "ask");
  assert.match(String(stopped.detail), /limit unclear/);
  assert.deepEqual(roles(), ["verify"]);
  assert.ok(!existsSync(join(worktree, "implementation.ts")));
  assert.equal(read("README.md"), "readme\n");
  for (const path of ["src/fixtures/product.ts", "accepted.test.ts"])
    assert.equal(existsSync(join(worktree, path)), false);
  const saved = launchRecord(worktree);
  const dir = originalDir(saved);
  assertExcludedGuidance(
    stopped,
    dir,
    worktree,
    "src/fixtures/product.ts",
    "README.md",
  );
  for (const [path, text] of Object.entries(files))
    assert.equal(readFileSync(join(dir, path), "utf8"), text);
  assertResumeBlocked(scenario, saved, stopped);
  assert.ok(!existsSync(join(worktree, "accepted.test.ts")));
  assert.equal(roles().filter((role) => role === "verify").length, 1);

  assert.equal(roles().filter((role) => role === "implement").length, 0);
  for (const [path, text] of Object.entries(files))
    assert.equal(readFileSync(join(dir, path), "utf8"), text);
});

test("resume checks the saved patch even when its path list claims only tests", () => {
  const scenario = setup({
    verify: [
      {
        files: {
          "base.test.ts":
            'import {test,expect} from "bun:test";test("base",()=>expect(Bun.file("CHANGE.md").size).toBe(0));',
        },
        reply: verified,
      },
    ],
  });
  const { start, resume, f, read, worktree } = scenario;

  assertStopped(start(), "verification-failed");
  rewriteLaunch(f, (stored) => {
    const record = stored.verification as {
      history: { original: { patch: string } };
      body: string;
    };
    const { history } = record;
    history.original.patch = history.original.patch.replaceAll(
      "base.test.ts",
      "other.ts",
    );
    const seal = sha256(
      JSON.stringify([stored.base, stored.issue_digest, record.body, history]),
    );
    return { ...stored, verification: { ...record, seal } };
  });
  const saved = launchRecord(worktree);
  const original = originalDir(saved);
  const originalTest = readFileSync(join(original, "base.test.ts"), "utf8");
  const stopped = assertStopped(resume(), "verification-non-test", "ask");
  assertExcludedGuidance(stopped, original, worktree, "other.ts");
  assert.equal(read("CHANGE.md"), "implement 0\n");
  const implemented = launchRecord(worktree);
  assert.deepEqual(implemented.verification, saved.verification);
  assertResumeBlocked(scenario, implemented, stopped);
  assert.equal(read("CHANGE.md"), "implement 0\n");
  assert.ok(!existsSync(join(worktree, "other.ts")));
  assert.equal(read("base.test.ts"), originalTest);
  assert.equal(
    readFileSync(join(original, "base.test.ts"), "utf8"),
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
  assert.ok(!existsSync(join(worktree, "feature.ts")));
  for (const path of ["source.ts", "second.spec.ts"])
    assert.ok(!existsSync(join(worktree, path)));
  assert.equal(roundCalls(f).filter((c) => c.role === "reread").length, 0);
});
test("explicit continue keeps an interrupted reread for the next resume", () => {
  const { start, resume, f, worktree, roles, read } = setup({
    verify: [
      { files: { "first.test.ts": sampleTest("original") }, reply: verified },
      {
        files: { "second.spec.ts": sampleTest("new") },
        reply: verified,
      },
    ],
    reread: [{ exit: 1, files: { "feature.ts": "revised" } }, IMPLEMENTED],
    continue: [IMPLEMENTED],
    ...twoReviews,
  });
  assertSucceeded(start());
  fakeGh(f, { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " revised" });
  const revised = assertSucceeded(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );

  assertStopped(
    run(f, (revised.next as { args: string[] }).args),
    "child-failed",
  );
  assertSucceeded(run(f, ["resume", worktree, "--recover", "continue"]));
  assertSucceeded(resume());
  assert.equal(roles().filter((role) => role === "reread").length, 2);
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
    ...REAGREEMENT,
    verify: [{}, { exit: 1 }, REAGREEMENT.verify[1]],
    reread: [IMPLEMENTED],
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

test("formatter errors stop before implementation", () => {
  const { start, roles } = setup(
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
  assert.deepEqual(roles(), ["verify"]);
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
