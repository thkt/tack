/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  editId,
  sampleTest,
  assertStopped,
  assertSucceeded,
  commitToBase,
  IMPLEMENTED,
  interceptGit,
  launchRecord,
  roundCalls,
  run,
  useLaunchFixture,
} from "./_launch-fixture.ts";
import {
  rechecked,
  verified,
  finding,
  draft,
  comparison,
  resolved,
} from "./_verification-replies.ts";
import {
  setup,
  freshVerification,
  twoCorrections,
  passing,
  legacyMatch,
} from "./_verification.ts";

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
    for (const result of [start(), resume()]) {
      const stop = assertStopped(result, "verification-conflict", "ask");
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
    const bun = join(f.bin, "bun");
    const script = readFileSync(bun, "utf8");
    const path = fault === "edited base" ? "value.ts" : "b.test.ts";
    const action =
      fault === "no cases" ? "echo offline; exit 1" : "echo >> " + path;
    writeFileSync(
      bun,
      script.replace(
        "exec ",
        'if [ "$2" = ./b.test.ts ]; then ' + action + "; fi\nexec ",
      ),
    );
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
    writeFileSync(bun, script);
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

for (const conflict of [true, false]) {
  test(
    "legacy acceptance waits for integration after reread, conflict=" +
      conflict,
    () => {
      const path = "ten.test.ts";
      const { f, start, resume, read } = setup({
        verify: [
          { files: { [path]: sampleTest("old") }, reply: verified },
          {
            files: { [path]: sampleTest("check") },
            reply: draft("v2", "fixed"),
          },
        ],
        compare: [
          comparison("c"),
          comparison("fresh", {
            ...finding("test", "ten", [path]),
            targets: [
              {
                path,
                name: "old",
                replacement: { name: "check" },
                id: editId(path, sampleTest("old"), '"old"'),
              },
            ],
          }),
          rechecked("again"),
        ],
        reread: conflict
          ? [
              { ...IMPLEMENTED, change: false },
              { ...IMPLEMENTED, change: false },
            ]
          : [{ exit: 1 }, { exit: 1 }],
      });
      assertSucceeded(start());
      legacyMatch(f);
      for (const result of [resume(), resume()])
        assertStopped(result, conflict ? "test-conflict" : "child-failed");
      assert.equal(read(path), sampleTest("old"));
      assert.equal(
        roundCalls(f).filter((call) => call.role === "reread").length,
        conflict ? 1 : 2,
      );
    },
  );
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

for (const result of ["failure", "error", "pass"]) {
  test("zero exit preserves JUnit " + result, () => {
    const { f } = freshVerification({
      verify: [
        { files: { "check.test.ts": "wrong" }, reply: verified },
        { files: { "check.test.ts": passing }, reply: draft("v2", "correct") },
      ],
      compare: [
        comparison("c", finding("test", "boundary", ["check.test.ts"])),
        rechecked("c2"),
      ],
      implement: [{ exit: 1 }],
    });
    const body = result === "pass" ? "" : "<" + result + "/>";
    writeFileSync(
      join(f.bin, "npm"),
      '#!/bin/sh\n[ "$1" = test ] || exit 0\nfor arg; do :; done\necho \'<testcase file="check.test.ts" name="check">' +
        body +
        '</testcase>\' > "${arg#--reporter-outfile=}"\n',
      { mode: 0o755 },
    );
    commitToBase(f, {
      "package-lock.json": "{}",
      "package.json": JSON.stringify({ scripts: { test: "true" } }),
    });
    const plan = assertSucceeded(
      run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
    );
    const outcome = run(f, (plan.next as { args: string[] }).args);
    if (result === "pass") assertStopped(outcome, "child-failed");
    else
      assert.match(
        String(assertStopped(outcome, "verification-technical").detail),
        new RegExp("JUnit " + result),
      );
  });
}

for (const replace of [true, false]) {
  test(
    "resolved doubt can only add to an existing independent test, replace=" +
      replace,
    () => {
      const original = passing + "\n";
      const changed = (replace ? "" : original) + 'test("resolved",()=>{});\n';
      const { start, read } = setup({
        verify: [
          {
            files: { "known.test.ts": original },
            reply: draft("v", "known", [finding("question", "ten")]),
          },
          {
            files: { "known.test.ts": changed },
            reply: draft("v2", "resolved"),
          },
        ],
        compare: [comparison("c"), resolved("c2", "ten", "ten is included")],
      });
      if (replace)
        assert.match(
          String(assertStopped(start(), "verification-conflict").detail),
          /Invalid correction scope/,
        );
      else {
        assertSucceeded(start());
        assert.equal(read("known.test.ts"), changed);
      }
    },
  );
}

for (const mode of ["empty", "product", "still missing"]) {
  test("one chance to supply missing tests: " + mode, () => {
    const { start, resume, roles, read } = setup({
      verify: [
        {
          files: mode === "product" ? { "product.ts": "excluded" } : {},
          reply: verified,
        },
        {
          files: mode === "still missing" ? {} : { "new.test.ts": passing },
          reply: draft("v2", "known"),
        },
      ],
      compare: [comparison("c"), comparison("c2")],
    });
    if (mode === "product")
      assertStopped(start(), "verification-non-test", "resume");
    if (mode === "still missing") {
      for (const reply of [start(), resume()])
        assertStopped(reply, "verification-failed");
    } else {
      assertSucceeded(mode === "product" ? resume() : start());
      assert.equal(read("new.test.ts"), passing);
    }
    assert.equal(roles().filter((role) => role === "verify").length, 2);
    assert.equal(roles().filter((role) => role === "compare").length, 2);
  });
}

test("without installation the first rerun uses one preflight tree after the correction snapshot", () => {
  const { f, start } = setup({
    verify: [
      { files: { "case.test.ts": "wrong" }, reply: verified },
      { files: { "case.test.ts": passing }, reply: draft("v2", "fixed") },
    ],
    compare: [
      comparison("c", finding("test", "wrong", ["case.test.ts"])),
      rechecked("c2"),
    ],
  });
  interceptGit(
    f,
    'if echo " $* " | grep -q " write-tree " && [ -f .git/tests.patch ] && [ -f case.test.ts ] && [ ! -d .git/execution-* ]; then echo tree >> "$LOGS/preflight"; fi',
  );
  assertSucceeded(start());
  assert.equal(readFileSync(join(f.logs, "preflight"), "utf8"), "tree\n");
});
