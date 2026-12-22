import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  accepted,
  concern,
  disposition,
  handoff,
  limitScript,
  limitSource,
  probeJudgment,
  response,
} from "./_handoff.ts";
import { judged, measuringWith } from "./_judgment.ts";
import {
  assertStopped,
  assertSucceeded,
  launchRecord,
  useLaunchFixture,
  writeCommand,
} from "./_launch-fixture.ts";

useLaunchFixture();

test("mixed measurement and missing reason require only the designated addition", async () => {
  const { start, worktree, roles, mappings } = judged(
    handoff([{ ...disposition, resolution: undefined, findings: [0] }], true),
  );
  assert.notEqual((await start()).status, 0);
  assert.match(JSON.stringify(mappings), /detect dropped reason/);
  assert.deepEqual(roles(), ["verify", "compare", "verify", "compare"]);
  assert.match(
    JSON.stringify(launchRecord(worktree).verification),
    /"phase":"rechecked"/,
  );
});

test("a joined check cannot substitute for an omitted correction", async () => {
  const script = handoff(
    [{ ...disposition, resolution: undefined, findings: [0] }],
    true,
  );
  script.verify![1] = { reply: accepted("v2") };
  const { start, roles, worktree } = judged(script);
  assert.notEqual((await start()).status, 0);
  assert.match(
    JSON.stringify(launchRecord(worktree).verification),
    /No new independent case: verification-parallel.test.ts/,
  );
  assert.deepEqual(roles(), ["verify", "compare", "verify"]);
});

for (const routes of [
  undefined,
  [{ ...disposition, evidence: "" }],
  [{ ...disposition, resolution: undefined }],
]) {
  test(
    "a draft gap cannot disappear or be deferred without accounting " +
      JSON.stringify(routes),
    async () => {
      const { start, roles, worktree, mappings } = judged(handoff(routes));
      const stop = assertStopped(await start(), "verification-failed");
      assert.match(String(stop.detail), /Account for every concern/);
      assert.deepEqual(mappings, []);
      assert.deepEqual(roles(), ["verify", "compare"]);
      assert.match(
        JSON.stringify(launchRecord(worktree).verification),
        /late completion hides reason/,
      );
    },
  );
}
const judgedLimit = (variant: string) => {
  let judgment: object | undefined;
  const run = judged(
    limitScript(false, true, variant),
    false,
    undefined,
    undefined,
    measuringWith(limitSource(true), () => judgment),
  );
  if (variant === "npm")
    writeCommand(
      join(run.f.bin, "npm"),
      '#!/bin/sh\nif [ "$1" = test ]; then shift 2; echo "$PWD"; exec bun test "$@"; fi\n',
    );
  const judge = (answer: object) => {
    judgment = answer;
    return run.resume();
  };
  const failures = () =>
    run.mappings.flatMap(({ failure }) => (failure ? [failure] : []));
  return { ...run, judge, failures };
};

for (const variant of ["noisy", "lost"]) {
  test(
    "bounded integration stop with full original logs: " + variant,
    async () => {
      const { start, failures } = judgedLimit(variant);
      const result = await start();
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
        assert.match(JSON.stringify(failures()), /toBe/);
        assert.equal(summary.outcome, "unexecuted");
        assert.equal(summary.record, join(archive, "integration.json"));
        assert.equal(record.measurements[0].failed, true);
        assert.equal(summary.ticket, record.measurements[0].ticket);
      }
    },
  );
}

for (const mode of [
  "correct",
  "wrong",
  "unsupported",
  "stale",
  "skip",
  "npm",
  "timestamp",
  "tamper",
]) {
  test(
    "probe-only failure requires one evidenced judgment and a measured replacement: " +
      mode,
    async () => {
      const { start, resume, judge, failures, mappings, roles } =
        judgedLimit(mode);
      assertStopped(await start(), "verification-technical");
      assert.match(JSON.stringify(failures()), /toBe/);
      if (mode === "tamper")
        writeFileSync(mappings.at(0)!.references.joined.file, "[]");
      const resumed = await judge(probeJudgment(mode));
      if (["correct", "skip", "npm", "timestamp"].includes(mode))
        assertSucceeded(resumed);
      else assertStopped(resumed, "verification-technical");
      if (mode === "tamper") return;
      if (resumed.status)
        assertStopped(await resume(), "verification-technical");
      assert.deepEqual(roles(), ["verify", "compare"]);
      assert.deepEqual(failures(), [failures()[0], failures()[0]]);
      assert.equal(mappings.length, failures().length + 1);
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
    async () => {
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
      const { start, worktree, prompts } = judged(script);
      const result = await start();
      if (mode === "resolved") assertSucceeded(result);
      else {
        assert.notEqual(result.status, 0);
        const stored = launchRecord(worktree).verification as {
          history: { phase: string };
        };
        if (mode === "remaining")
          assert.equal(stored.history.phase, "rechecked");
        else assert.match(String(result.stdout), /Account for every concern/);
      }
      assert.deepEqual(
        JSON.parse(prompts("compare")[1]!.split("\n").at(-1)!).concerns,
        findings,
      );
    },
  );
}

for (const mode of ["omitted", "explicit", "unmapped", "partial", "resolved"]) {
  test(
    "recheck retains findings added without draft assessments: " + mode,
    async () => {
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
      const { start, prompts } = judged(script);
      const result = await start();
      if (mode === "resolved") assertSucceeded(result);
      else {
        assert.notEqual(result.status, 0);
        assert.match(String(result.stdout), /Account for every concern/);
      }
      assert.deepEqual(
        JSON.parse(prompts("compare")[1]!.split("\n").at(-1)!).concerns,
        both ? [first, other] : [other],
      );
    },
  );
}
