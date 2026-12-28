import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readLog } from "../_workers.ts";
import test from "node:test";
import { failedCheckOf } from "../../../scripts/check.ts";
import { mappingRuns } from "../../../scripts/verification/integration.ts";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  useLaunchFixture,
  roundWorker,
} from "../../fixtures/_launch-fixture.ts";
import { setup } from "../_verification.ts";

useLaunchFixture();

for (const count of [2, 800]) {
  test("compact only matching passes across three runs of " + count, () => {
    const cases = Array.from({ length: count }, (_, i) => ({
      suite: "suite " + i,
      name: "same",
      assertions: "2",
      nodeAssertions: 1,
      skipped: false,
      failed: false,
    }));
    const output =
      "warning: check setup\n" +
      cases
        .map((item) => "(pass) " + item.suite + " > same [0.01ms]")
        .join("\n");
    const file = { path: "other.test.ts", cases, code: 0, output };
    const required = { ...file, path: "required.test.ts" };
    const failure = {
      ...file,
      path: "failed.test.ts",
      code: 1,
      cases: [],
      output: "cannot load module",
    };
    const originals = [file, required, failure];
    const before = JSON.stringify(originals);
    const runs = mappingRuns(originals, originals, originals, [required.path]);
    for (const files of Object.values(runs)) {
      assert.deepEqual(files[0], {
        path: file.path,
        identicalPassed: count,
        code: 0,
        output: "warning: check setup",
      });
      assert.deepEqual(files[1], {
        ...required,
        output: "warning: check setup",
      });
      assert.deepEqual(files[2], failure);
    }
    assert.equal(JSON.stringify(originals), before);
    for (const difference of [
      { skipped: true },
      { error: true },
      { failed: true },
      { suite: "other" },
      { nodeAssertions: 0 },
      { assertions: "1" },
    ]) {
      const changed = {
        ...file,
        cases: [{ ...cases[0], ...difference }, ...cases.slice(1)],
      };
      const details = mappingRuns([file], [changed], [file], []);
      assert.ok(
        typeof details.implementation[0] !== "number" &&
          typeof details.joined[0] !== "number" &&
          "cases" in details.implementation[0] &&
          "cases" in details.joined[0],
      );
      assert.deepEqual(details.implementation[0].cases, changed.cases);
      assert.deepEqual(details.joined[0].cases, cases);
    }
  });
}

test("a shared skip keeps the skipped identity without repeating 800 successful cases", () => {
  const passed = Array.from({ length: 800 }, (_, i) => ({
    name: "test " + i,
    failed: false,
    skipped: false,
  }));
  const skipped = { name: "later", skipped: true, failed: false };
  const file = {
    path: "other.test.ts",
    code: 0,
    cases: [...passed, skipped],
    output:
      passed.map((item) => "(pass) " + item.name).join("\n") +
      "\nwarning: check setup",
  };
  const summary = mappingRuns([file], [file], [file], []);
  assert.deepEqual(summary.joined, [
    {
      path: file.path,
      code: 0,
      identicalPassed: 800,
      skipped: [skipped],
      output: "warning: check setup",
    },
  ]);
});

test("large failures retain warning, identity and pointers within both prompt budgets", () => {
  const output =
    "failure details".repeat(40000) +
    "\nwarning: check setup\n" +
    "stack trace".repeat(60000);
  const file = {
    path: "broken.test.ts",
    cases: [{ name: "broken", failed: true, skipped: false }],
    code: 1,
    output,
  };
  const summary = mappingRuns([file], [], [file], [file.path]);
  assert.ok(JSON.stringify(summary).length < 4000);
  assert.ok(
    typeof summary.joined[0] !== "number" && "cases" in summary.joined[0],
  );
  assert.match(
    summary.joined[0].output,
    /omitted.*[\s\S]*warning: check setup/,
  );
  assert.deepEqual(summary.joined[0].cases, file.cases);
  const repair = failedCheckOf({
    verification: { seal: "verified" },
    integration: {
      dir: "/copy",
      outcome: "repair",
      passed: false,
      seal: "verified",
      files: [file],
      measurements: [{ evidence: output }],
    },
  });
  assert.ok(repair?.joined);
  assert.ok(!("n" in repair) && !("exit_code" in repair));
  const evidence = repair.evidence();
  assert.ok(evidence.length < 8000);
  assert.match(evidence, /runs.json/);
  assert.match(evidence, /broken.test.ts/);
  assert.equal(file.output, output);
});

for (const mode of ["intact", "missing", "swapped"]) {
  test(
    "mapper reads original diagnostics before accepting evidence: " + mode,
    () => {
      const { start, f, roles } = setup({}, false, undefined, {
        "other.test.ts":
          'import {test,expect} from "bun:test"; console.warn("warning: inspect me"); for(let i=0;i<800;i++) test("same "+i,()=>expect(1).toBe(1));',
      });
      roundWorker(f, {
        mapping: `
  const { independent, implementation, joined } = data.references;
  for (const [key, ref] of Object.entries(data.references)) {
    const raw = JSON.parse(fs.readFileSync(ref.file, "utf8"));
    const i = data.runs[key].findIndex(file => file.path === "other.test.ts");
    if (!ref.tree || raw[i].cases[0].name !== "same 0" || data.runs[key][i].identicalPassed !== 800 || !raw[i].output.includes("warning: inspect me") ||
        !data.runs[key][i].output.includes("warning: inspect me")) process.exit(1);
  }
  if ("${mode}" === "missing") fs.unlinkSync(joined.file);
  if ("${mode}" === "swapped") fs.copyFileSync(implementation.file, independent.file);
`,
      });
      if (mode === "intact") assertSucceeded(start());
      else {
        const stopped = assertStopped(start(), "verification-technical");
        assert.match(String(stopped.detail), /changed mapping evidence/);
        assert.ok(!roles().includes("self"));
      }
    },
  );
}

for (const corrupt of [false, true]) {
  test(
    "oversized mapping input is readable and verified, corrupt=" + corrupt,
    () => {
      const { start, f } = setup({
        implement: [
          {
            ...IMPLEMENTED,
            files: {
              "branch with space.test.ts":
                'import {test} from "bun:test";test("branch",()=>{});',
              "large.ts": "export const text = '" + "x".repeat(50000) + "';",
            },
          },
        ],
      });
      roundWorker(f, {
        mapping: `
  if (stdin.length > 52000 || !data.omittedInput) process.exit(1);
  if (data.implementation.length < 50000 || JSON.stringify(data.required)!==JSON.stringify(["result.test.ts", "branch with space.test.ts"])) process.exit(1);
  if (${corrupt}) fs.writeFileSync(data.omittedInput, "{}");
`,
      });
      if (corrupt)
        assert.match(
          String(assertStopped(start(), "verification-technical").detail),
          /changed mapping evidence/,
        );
      else assertSucceeded(start());
    },
  );
}

test("compact quiet passes while retaining file, suite and escaped case names in evidence", () => {
  const { start, f, worktree } = setup({}, false, undefined, {
    "existing & other_test.ts":
      'import {describe,test} from "bun:test";for(const suite of ["left","right"])describe(suite,()=>test("a & b\\nline",()=>{}));',
    "same.test.ts":
      'import {test,expect} from "bun:test"; test("same",()=>expect(1).toBe(1));',
  });
  assertSucceeded(start());
  const record = launchRecord(worktree).integration as {
    files: { path: string; cases: { suite: string; name: string }[] }[];
  };
  const cases = record.files.find(
    (f) => f.path === "existing & other_test.ts",
  )!.cases;
  assert.deepEqual(
    cases.map((c) => [c.suite, c.name]),
    [
      ["left", "a & b\nline"],
      ["right", "a & b\nline"],
    ],
  );
  const { runs, references, patch, resolution, resolutionFrom } = JSON.parse(
    readLog(f, "mapping-input"),
  );
  assert.match(patch, /verify 0/);
  assert.equal(resolutionFrom, "patch");
  assert.equal(resolution, undefined);
  const index = runs.independent.findIndex(
    (row: unknown) => Array.isArray(row) && row[0] === "same.test.ts",
  );
  assert.deepEqual(runs.independent[index], ["same.test.ts", 1]);
  for (const side of ["independent", "implementation", "joined"]) {
    const files = JSON.parse(readFileSync(references[side].file, "utf8"));
    const i = files.findIndex(
      (file: { path: string }) => file.path === "same.test.ts",
    );
    assert.equal(files[i].cases[0].name, "same");
    if (side !== "independent") assert.equal(runs[side][i], index);
  }
  assert.ok(
    runs.joined.some(
      (file: { path: string }) => file.path === "result.test.ts",
    ),
  );
});

test("GitHub Actions groups are quiet only for the matching file and preserve diagnostics", () => {
  const path = "nested/same.test.ts";
  const summary = (output: string) => {
    const file = {
      path,
      code: 0,
      cases: [{ name: "same", failed: false, skipped: false }],
      output,
    };
    const row = mappingRuns([file], [file], [file], []).joined[0];
    return typeof row === "number" || !("output" in row) ? "" : row.output;
  };
  const header = "::group::" + path + ":";
  const end = "::endgroup::";
  assert.equal(summary([header, "(pass) same [0.03ms]", end].join("\n")), "");
  assert.equal(
    summary([header, "::warning::keep", end].join("\n")),
    "::warning::keep",
  );
  assert.equal(summary(header), header);
  assert.equal(summary(end), end);
  const other = "::group::other.test.ts:\n" + end;
  assert.equal(summary(other), other);
});
