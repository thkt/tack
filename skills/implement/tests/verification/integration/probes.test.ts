import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  assertStopped,
  assertNoReview,
  roundWorker,
  assertSucceeded,
  IMPLEMENTED,
  launchRecord,
  rewriteLaunch,
  run,
  sampleTest,
  useLaunchFixture,
} from "../../fixtures/_launch-fixture.ts";

import { launch, blocking, response, accepted, readLog } from "../_workers.ts";
import {
  handoff,
  retentionDraft,
  disposition,
  concern,
  limitProbe,
  supplyMeasurement,
} from "../_probe.ts";
useLaunchFixture();
for (const waiting of ["implement", "verify"]) {
  test(
    "joined measurement survives interruption with delayed " + waiting,
    () => {
      const { start, root, roles, f } = launch(handoff([disposition]));
      roundWorker(f, blocking(waiting));
      const source =
        'import {test,expect} from "bun:test"; import {existsSync} from "node:fs"; test("measurement",()=>expect(existsSync("CHANGE.md") && existsSync("verification.test.ts")).toBe(true));';
      const unconfirmed = (result: ReturnType<typeof run>, probes: number) => {
        const stop = assertStopped(result, "verification-technical", "resume");
        const raw = String(stop.detail);
        const detail = JSON.parse(raw.slice(raw.indexOf("{")));
        assert.equal(detail.outcome, "unexecuted");
        assert.equal(detail.probes, probes);
        assert.equal(detail.requiredProbes, 1);
        assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
      };
      unconfirmed(start(), 0);
      assert.ok(existsSync(join(f.logs, "mapping-input")));
      if (waiting === "implement") {
        supplyMeasurement(f, source, "old");
        unconfirmed(run(f, ["resume", root]), 0);
        for (const invalid of [
          source.replace("test(", "test.skip("),
          sampleTest("no assertions"),
        ]) {
          supplyMeasurement(f, invalid);
          unconfirmed(run(f, ["resume", root]), 1);
        }
      }
      supplyMeasurement(f, source);
      assertSucceeded(run(f, ["resume", root]));
      assert.deepEqual(roles().sort(), [
        "compare",
        "implement",
        "independent",
        "self",
        "verify",
      ]);
      assert.partialDeepStrictEqual(launchRecord(root).integration, {
        checks: [{ observation: "detect dropped reason" }],
      });
    },
  );
}

test("resume measures again when both integration records claim success without the required result", () => {
  const { start, root, f } = launch(handoff([disposition]));
  supplyMeasurement(
    f,
    'import {test,expect} from "bun:test";test("joined",()=>expect(1).toBe(1));',
  );
  assertSucceeded(start());
  const { integration } = launchRecord(root) as {
    integration: { dir: string; measurements: unknown[] };
  };
  assert.equal(integration.measurements.length, 1);
  const missing = { ...integration, measurements: [] };
  writeFileSync(
    join(integration.dir, ".git", "integration.json"),
    JSON.stringify(missing),
  );
  rewriteLaunch(f, (stored) => ({ ...stored, integration: missing }));
  const resumed = assertSucceeded(run(f, ["resume", root]));
  assert.partialDeepStrictEqual(resumed.steps, [{ action: "integrate" }]);
  assert.partialDeepStrictEqual(launchRecord(root).integration, {
    measurements: [{ passed: true }],
  });
});

test("mixed measurement and missing reason require only the designated addition", () => {
  const { start, root, roles, f } = launch(
    handoff([{ ...disposition, resolution: undefined, findings: [0] }], true),
  );
  assertStopped(start(), "verification-technical", "resume");
  assert.match(readLog(f, "mapping-input"), /detect dropped reason/);
  assert.deepEqual(roles().sort(), [
    "compare",
    "compare",
    "implement",
    "verify",
    "verify",
  ]);
  assert.partialDeepStrictEqual(launchRecord(root).verification, {
    history: { phase: "rechecked" },
  });
});

test("a joined check cannot substitute for an omitted correction", () => {
  const script = handoff(
    [{ ...disposition, resolution: undefined, findings: [0] }],
    true,
  );
  script.verify![1] = { reply: accepted("v2") };
  const { start, roles, root } = launch(script);
  assertStopped(start(), "verification-failed", "ask");
  const { history } = launchRecord(root).verification as {
    history: { failure: { detail: string } };
  };
  assert.match(
    history.failure.detail,
    /No new independent case: verification-parallel\.test\.ts/,
  );
  assert.deepEqual(roles().sort(), [
    "compare",
    "implement",
    "verify",
    "verify",
  ]);
});

for (const routes of [
  undefined,
  [{ ...disposition, evidence: "" }],
  [{ ...disposition, resolution: undefined }],
]) {
  test(
    "a draft gap cannot disappear or be deferred without accounting " +
      JSON.stringify(routes),
    () => {
      const { start, roles, root, f } = launch(handoff(routes));
      supplyMeasurement(
        f,
        'import {test,expect} from "bun:test";test("runs",()=>expect(1).toBe(1));',
      );
      const stop = assertStopped(start(), "verification-failed");
      assert.match(String(stop.detail), /Account for every concern/);
      assert.equal(existsSync(join(f.logs, "mapping-input")), false);
      assert.deepEqual(roles().sort(), ["compare", "implement", "verify"]);
      assert.partialDeepStrictEqual(launchRecord(root).verification, {
        history: {
          original: { findings: [{ example: "late completion hides reason" }] },
        },
      });
    },
  );
}

test("correction exit and blocked recheck both preserve the draft concern and joined check", () => {
  const { resolution: _, ...basis } = disposition;
  const assessments = [{ ...basis, findings: [0] }];
  const script = handoff(assessments, true);
  const blocked = { reply: response("blocked", { preflight: "bun-lint" }) };
  script.verify!.splice(1, 0, { exit: 7 });
  script.compare!.splice(1, 0, blocked);
  const { f, root, start, roles } = launch(script);
  supplyMeasurement(
    f,
    'import {test,expect} from "bun:test";import {existsSync} from "node:fs";test("joined",()=>expect(existsSync("CHANGE.md")).toBe(true));',
  );
  const checkHandoff = () => {
    const saved = launchRecord(root).verification as {
      history: {
        original: { findings: unknown[] };
        comparison: { assessments: unknown[] };
      };
    };
    assert.deepEqual(saved.history.original.findings, [concern]);
    assert.deepEqual(saved.history.comparison.assessments, assessments);
  };
  const aborted = assertStopped(start(), "verification-technical", "resume");
  assert.partialDeepStrictEqual(JSON.parse(String(aborted.detail)).attempt, {
    stage: "correction",
    reason: "exit",
    code: 7,
  });
  checkHandoff();
  const stopped = assertStopped(
    run(f, ["resume", root]),
    "check-environment",
    "resume",
  );
  assert.equal(stopped.detail, "recheck: bun-lint");
  checkHandoff();
  assertSucceeded(run(f, ["resume", root]));
  assert.match(readLog(f, "mapping-input"), /detect dropped reason/);
  assert.equal(
    (launchRecord(root).integration as { measurements: { passed: boolean }[] })
      .measurements[0].passed,
    true,
  );
  assert.deepEqual(roles().sort(), [
    "compare",
    "compare",
    "compare",
    "implement",
    "independent",
    "self",
    "verify",
    "verify",
    "verify",
  ]);
});

for (const defect of ["implementation", "probe"]) {
  test(
    "a thrown exception before the first assertion reaches " +
      defect +
      " correction once",
    () => {
      const implementation = (body: string) => ({
        ...IMPLEMENTED,
        files: { "value.ts": "export function limit() {" + body + "}" },
      });
      const good = implementation("return 10;");
      const { f, root, start, roles } = launch({
        ...handoff([disposition]),
        implement: [
          defect === "implementation"
            ? implementation('throw Error("bug");')
            : good,
        ],
        continue: [good],
      });
      const source = limitProbe.replace("expect(limit)", "expect(limit())");
      supplyMeasurement(
        f,
        defect === "implementation"
          ? source
          : source.replace("limit()", "limit.missing()"),
      );
      writeFileSync(
        join(f.logs, "judgment"),
        JSON.stringify({
          verdict: defect,
          evidence:
            defect === "implementation"
              ? "limit throws instead of returning ten"
              : "call limit directly",
          ...(defect === "probe" && { source }),
        }),
      );
      assertSucceeded(start());
      const failure = JSON.parse(readLog(f, "judgments"));
      assert.equal(failure.cases[0].assertions, "0");
      assert.equal(failure.cases[0].failed, true);
      const final = (
        launchRecord(root).integration as {
          measurements: { passed: boolean; ticket: string }[];
        }
      ).measurements[0];
      assert.equal(final.passed, true);
      assert.equal(
        final.ticket !== failure.ticket,
        defect === "implementation",
      );
      assert.deepEqual(roles().sort(), [
        "compare",
        ...(defect === "implementation" ? ["continue"] : []),
        "implement",
        "independent",
        "self",
        "verify",
      ]);
    },
  );
}

const technical = { ...concern, kind: "technical" };
const { checks: _, ...resolved } = disposition;

function checkReconsideration(
  mode: string,
  original: object[],
  initial: object,
  revision: object,
  expected: object[],
) {
  const { start, f, root, roles } = launch({
    verify: [retentionDraft(original), { reply: accepted("v2") }],
    compare: [
      { reply: response("c", initial) },
      { reply: response("c2", { reason: "ok", ...revision }) },
    ],
  });
  const result = start();
  if (mode === "resolved") assertSucceeded(result);
  else {
    assertStopped(
      result,
      mode === "unmapped" || mode === "remaining"
        ? "verification-technical"
        : "verification-failed",
    );
    assertNoReview(roles());
    if (mode === "remaining")
      assert.partialDeepStrictEqual(launchRecord(root).verification, {
        history: { phase: "rechecked" },
      });
    else assert.match(result.stdout, /Account for every concern/);
  }
  const prompt = JSON.parse(
    readLog(f, "compare-1-stdin").trim().split("\n").at(-1)!,
  );
  assert.deepEqual(prompt.concerns, expected);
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
    () => {
      const findings =
        mode === "partial"
          ? [technical, { ...technical, remaining: "inspect the archive" }]
          : [technical];
      checkReconsideration(
        mode,
        [concern, technical],
        {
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
        },
        {
          findings:
            mode === "remaining" || mode === "unmapped" ? [technical] : [],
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
        },
        findings,
      );
    },
  );
}

for (const mode of ["omitted", "explicit", "unmapped", "partial", "resolved"]) {
  test(
    "recheck retains findings added without draft assessments: " + mode,
    () => {
      const other = {
        ...technical,
        clause: "check deletion",
        remaining: "verify deletion",
      };
      const both = mode === "partial" || mode === "resolved";
      checkReconsideration(
        mode,
        both ? [technical] : [],
        {
          reason: "pending",
          assessments: mode === "explicit" ? [] : undefined,
          findings: mode === "partial" ? [technical, other] : [other],
        },
        {
          findings: mode === "unmapped" ? [technical] : [],
          assessments:
            mode === "resolved"
              ? [
                  resolved,
                  { ...resolved, id: 1, evidence: "deletion is asserted" },
                ]
              : both
                ? [resolved]
                : undefined,
        },
        both ? [technical, other] : [other],
      );
    },
  );
}
