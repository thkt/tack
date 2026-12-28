import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertSucceeded,
  commitToBase,
  interceptGit,
  launchRecord,
  useLaunchFixture,
  startIssue,
} from "../../fixtures/_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
} from "../_replies.ts";
import {
  setup,
  freshVerification,
  twoCorrections,
  passing,
  stubBun,
} from "../_verification.ts";

useLaunchFixture();

for (const stage of ["comparison", "correction"]) {
  test(stage + " failure reports both unresolved inputs", () => {
    const question = finding("question", "V1 save or reject");
    const missing = finding("technical", "V9 mapping unavailable");
    const { start, resume } = setup({
      verify: [
        {
          reply: draft(
            "v",
            "",
            stage === "comparison" ? [question, missing] : [question],
          ),
        },
        { reply: draft("c", "invalid shared session") },
      ],
      compare: [
        stage === "comparison" ? { exit: 1 } : comparison("c", missing),
        comparison("c", missing),
      ],
    });
    for (const attempt of [start, resume]) {
      const stop = assertStopped(attempt(), "verification-conflict", "ask");
      assert.match(String(stop.detail), /V1 save or reject/);
      assert.match(String(stop.detail), /V9 mapping unavailable/);
      assert.match(String(stop.detail), /exited 1|Invalid correction/);
    }
  });
}

for (const fault of ["no cases", "edited test", "edited base"]) {
  test("remeasure only the affected file after " + fault, () => {
    const { start, resume, worktree, roles, f } = twoCorrections(
      passing,
      passing,
    );
    const path = fault === "edited base" ? "value.ts" : "b.test.ts";
    const action =
      fault === "no cases" ? "echo offline; exit 1" : "echo >> " + path;
    stubBun(f, 'if [ "$2" = ./b.test.ts ]; then ' + action + "; fi");
    const stopped = start();
    const record = () =>
      (
        launchRecord(worktree).verification as {
          history: {
            correction: { dir: string };
            execution: { files: { command: string[] }[] };
          };
        }
      ).history;
    const { correction, execution } = record();
    assertStopped(stopped, "verification-technical");
    assert.deepEqual(
      roles().filter((role) => role !== "implement"),
      ["verify", "compare", "verify"],
    );
    stubBun(f);
    if (fault !== "no cases") {
      const file = join(correction.dir, path);
      writeFileSync(file, readFileSync(file, "utf8").slice(0, -1));
    }
    assertSucceeded(resume());
    assert.deepEqual(record().execution.files[0], execution.files[0]);
    assert.notDeepEqual(
      record().execution.files[1].command,
      execution.files[1].command,
    );
    assert.equal(roles().filter((role) => role === "compare").length, 2);
  });
}

test("mixed notice retains both assessments and resumes once", () => {
  const question = finding("question", "save or reject V1");
  const missing = finding("technical", "missing V9 mapping");
  const { start, resume, read, roles } = setup({
    verify: [
      {
        files: { "a.test.ts": passing, "product.ts": "excluded" },
        reply: draft("v", "known", [question]),
      },
      { reply: draft("v2", "resolved") },
    ],
    compare: [comparison("c", missing), rechecked("c2", 2)],
  });
  const stop = assertStopped(start(), "verification-non-test", "resume");
  for (const text of [
    question.example,
    missing.example,
    missing.remaining,
    "product.ts",
  ])
    assert.ok(String(stop.detail).includes(text));
  assertSucceeded(resume());
  assert.equal(read("a.test.ts"), passing);
  assert.equal(roles().filter((role) => role === "verify").length, 2);
});

function zeroExit(paths: string[]) {
  const files = (body: string) =>
    Object.fromEntries(paths.map((path) => [path, body]));
  const { f } = freshVerification({
    verify: [
      { files: files("wrong"), reply: verified },
      {
        reply: draft(
          "v2",
          "correct",
          [],
          Object.fromEntries(
            paths.map((path) => [path, { replace: [passing] }]),
          ),
        ),
      },
    ],
    compare: [
      comparison("c", finding("test", "boundary", paths)),
      rechecked("c2"),
    ],
    implement: [{ exit: 1 }],
  });
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
[ "$1" = test ] || exit 0
file=\${3#./}
case "$file" in
  failure.test.ts) body='<failure/>' ;;
  error.test.ts) body='<error/>' ;;
  pass.test.ts) body='' ;;
  *) exit 2 ;;
esac
for arg; do :; done
printf '<testcase file="%s" name="check">%s</testcase>' "$file" "$body" > "\${arg#--reporter-outfile=}"
`,
    { mode: 0o755 },
  );
  commitToBase(f, {
    "package-lock.json": "{}",
    "package.json": JSON.stringify({ scripts: { test: "true" } }),
  });
  return startIssue(f);
}

test("zero exit with passing JUnit reaches implementation", () => {
  assertStopped(zeroExit(["pass.test.ts"]), "child-failed");
});

test("zero exit cannot hide either JUnit failure or error", () => {
  const outcome = zeroExit(["failure.test.ts", "error.test.ts"]);
  const { detail } = assertStopped(outcome, "verification-technical");
  assert.match(
    String(detail),
    /JUnit failure status disagrees with runner exit 0/,
  );
  assert.match(String(detail), /JUnit error during testcase execution/);
});

for (const mode of ["empty", "product", "still missing"]) {
  test("one chance to supply missing tests: " + mode, () => {
    const { worktree, start, resume, roles, read } = setup({
      verify: [
        {
          files: mode === "product" ? { "product.ts": "excluded" } : {},
          reply: verified,
        },
        {
          reply: draft(
            "v2",
            "known",
            [],
            mode === "still missing"
              ? undefined
              : { "new.test.ts": { append: passing } },
          ),
        },
      ],
      compare: [comparison("c"), comparison("c2")],
    });
    if (mode === "product")
      assertStopped(start(), "verification-non-test", "resume");
    if (mode === "still missing") {
      for (const attempt of [start, resume])
        assertStopped(attempt(), "verification-failed");
    } else {
      assertSucceeded(mode === "product" ? resume() : start());
      assert.equal(read("new.test.ts"), passing);
    }
    const { history } = launchRecord(worktree).verification as {
      history: { correction: { dir: string } };
    };
    assert.deepEqual(
      readdirSync(join(history.correction.dir, ".git")).filter((name) =>
        name.startsWith("verification-"),
      ),
      [],
    );
    assert.equal(roles().filter((role) => role === "verify").length, 2);
    assert.equal(roles().filter((role) => role === "compare").length, 2);
  });
}

test("without installation the first rerun uses one preflight tree after the correction snapshot", () => {
  const { f, start, worktree } = setup({
    verify: [
      { files: { "case.test.ts": "wrong" }, reply: verified },
      {
        reply: draft("v2", "fixed", [], {
          "case.test.ts": { replace: [passing] },
        }),
      },
    ],
    compare: [
      comparison("c", finding("test", "wrong", ["case.test.ts"])),
      rechecked("c2"),
    ],
  });
  interceptGit(
    f,
    'if echo " $* " | grep -Eq " (diff-index|write-tree) " && [ -d .git ] && grep -q node:test case.test.ts 2>/dev/null && [ ! -d .git/execution-* ]; then echo "$*" | grep -Eo "diff-index|write-tree" >> .git/preflight; fi',
  );
  assertSucceeded(start());
  const { history } = launchRecord(worktree).verification as {
    history: { correction: { dir: string } };
  };
  assert.equal(
    readFileSync(join(history.correction.dir, ".git", "preflight"), "utf8"),
    "write-tree\ndiff-index\n",
  );
});
