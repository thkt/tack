import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  renameSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../scripts/launch-state.ts";
import {
  assertStopped,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  roundCalls,
  run,
  sampleTest,
  useLaunchFixture,
  replayFixture,
  outputOf,
  worktreeOf,
} from "./_launch-fixture.ts";

import { launch, readLog } from "./_verification-workers.ts";
import {
  handoff,
  disposition,
  limitProbe,
  supplyMeasurement,
} from "./_probe.ts";
useLaunchFixture();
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

function mappingFile(root: string) {
  const { dir } = preparedAt(root)!.gate;
  const saved = readdirSync(dir).filter((name) =>
    name.startsWith("probe-mapping-"),
  );
  assert.equal(saved.length, 1);
  return join(dir, saved[0]);
}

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
      const judge = (evidence = "expected nine instead of ten") =>
        writeFileSync(
          join(f.logs, "judgment"),
          JSON.stringify({
            ...(mode === "stale" && { ticket: "previous version" }),
            verdict: "probe",
            evidence,
            source:
              mode === "wrong"
                ? limitProbe.replace("toBe(10)", "toBe(8)")
                : limitProbe,
          }),
        );
      judge(mode === "unsupported" ? "" : undefined);
      if (mode === "tamper" || mode === "unreadable") {
        if (mode === "tamper") {
          const { references } = JSON.parse(readLog(f, "mapping-input"));
          writeFileSync(references.joined.file, "[]");
        } else {
          writeFileSync(mappingFile(root), "{");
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
        const { stage_timing } = outputOf(
          run(f, ["resume", root, "--inspect", "local"]),
        ).summary as ReturnType<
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
      if (mode === "unsupported") {
        const file = mappingFile(root);
        renameSync(file, file + ".old");
        judge();
        assertSucceeded(run(f, ["resume", root]));
        assert.equal(readLog(f, "judgments").trim().split("\n").length, 3);
      }
    },
  );
}
