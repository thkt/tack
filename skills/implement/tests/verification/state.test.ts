import assert from "node:assert/strict";
import test from "node:test";
import * as fc from "fast-check";
import {
  approvedReductions,
  checkMapping,
} from "../../scripts/verification/integration.ts";
import {
  incompleteRun,
  rerunDecision,
  outsideProblem,
  deferredInventory,
  verificationDecision,
} from "../../scripts/verification/verify.ts";

test("either side can prevent acceptance even with a test patch", () => {
  for (const tests of [false, true]) {
    for (const [doubt, objection] of [
      [true, false],
      [false, true],
      [true, true],
    ]) {
      assert.equal(
        verificationDecision(doubt, objection, false, tests),
        "reconsider",
      );
      assert.equal(verificationDecision(doubt, objection, true, tests), "stop");
    }
  }
});

test("agreement requires tests, including after pre-test clarification", () => {
  for (const reconsidered of [true, false]) {
    assert.equal(
      verificationDecision(false, false, reconsidered, false),
      reconsidered ? "missing" : "reconsider",
    );
    assert.equal(
      verificationDecision(false, false, reconsidered, true),
      "accept",
    );
  }
});

test("case inventory distinguishes suites, rejects duplicates and preserves addition order", () => {
  const path = "same.test.ts";
  const a = { suite: "a", name: "same", failed: false, skipped: false };
  const b = { ...a, suite: "b" };
  const history = {
    phase: "rechecked",
    original: { findings: [] },
    comparison: { findings: [] },
    baseline: [{ path, cases: [a, b] }],
  };
  const inventory = (...cases: (typeof a)[]) =>
    deferredInventory(history, [{ path, cases }]);
  assert.match(String(inventory(a, b, a).issue), /Changed unrelated case/);
  const result = inventory(b, { ...a, suite: "z" }, a, { ...a, suite: "c" });
  assert.equal(result.issue, undefined);
  assert.deepEqual(
    result.changes.map((change) => [change.action, change.destination?.suite]),
    [
      ["keep", "a"],
      ["keep", "b"],
      ["add", "z"],
      ["add", "c"],
    ],
  );
});

test("case inventory keeps targets scoped to each finding and preserves conflicting declarations", () => {
  const path = "a.test.ts";
  const other = "b.test.ts";
  const original = { name: "before", failed: false, skipped: false };
  const renamed = { ...original, name: "after" };
  const target = {
    path,
    name: original.name,
    replacement: { name: renamed.name },
  };
  const findings = [
    { kind: "test", paths: [path, path], targets: [target] },
    {
      kind: "test",
      paths: [other],
      targets: [{ ...target, replacement: { name: "wrong" } }],
    },
  ];
  const history = {
    phase: "rechecked",
    original: { findings: [] },
    comparison: { findings },
    baseline: [{ path, cases: [original] }],
  };
  const inventory = () =>
    deferredInventory(history, [{ path, cases: [renamed] }]);
  const result = inventory();
  assert.equal(result.issue, undefined);
  assert.deepEqual(
    result.changes.map((c) => [c.action, c.destination?.name]),
    [["replace", "after"]],
  );
  findings[1].paths.push(path);
  assert.match(String(inventory().issue), /conflicting destinations/);
});

test("every reduction needs a preserved verdict with nonempty inputs, evidence and ordered IDs", () => {
  const first = {
    id: 0,
    verdict: "preserved",
    beforeInput: "[1,2,2]",
    afterInput: "[1,2]",
    evidence: "Both distinct values remain checked",
  };
  const second = { ...first, id: 1 };
  assert.ok(approvedReductions([first, second], 2));
  assert.ok(!approvedReductions([first], 2));
  assert.ok(!approvedReductions([second, first], 2));
  for (const change of [
    { verdict: "uncertain" },
    { verdict: "weakened" },
    { beforeInput: "" },
    { afterInput: "" },
    { evidence: "" },
  ]) {
    assert.equal(
      approvedReductions([{ ...first, ...change }], 1),
      false,
      JSON.stringify(change),
    );
    assert.ok(
      !approvedReductions([first, { ...second, ...change }], 2),
      JSON.stringify(change),
    );
  }
});

const target = {
  path: "one.test.ts",
  name: "same",
  clause: "rule",
  input: "in",
  expected: "out",
} as const;
const mappedCase = {
  name: target.name,
  suite: "a",
  skipped: false,
  error: false,
  failed: false,
} as const;
const first = { ...target, suite: mappedCase.suite };
const { path } = target;

test("joined mapping requires one executed match per target and resolves suites within each file", () => {
  const b = { ...mappedCase, suite: "b" };
  const second = { ...target, suite: b.suite };
  const both = [{ path, cases: [mappedCase, b] }];
  assert.equal(
    checkMapping([first, second], [path], { [path]: ["same"] }, both, both),
    "executed",
  );
  assert.equal(checkMapping([target], [path], {}, both, both), "unexecuted");
  assert.equal(checkMapping([first], [], {}, both, both), "incomplete");
  assert.equal(
    checkMapping(
      [first, target],
      [path],
      {},
      [],
      [{ path, cases: [mappedCase] }],
    ),
    "incomplete",
  );
  assert.equal(checkMapping([first, first], [], {}, [], both), "incomplete");
  assert.equal(
    checkMapping([first], ["other.test.ts"], {}, [], both),
    "incomplete",
  );
  assert.equal(
    checkMapping([first], [], { [path]: ["other"] }, [], both),
    "incomplete",
  );
  const unnamed = [
    { path, cases: [{ name: "same", skipped: false, failed: true }] },
  ];
  assert.equal(checkMapping([target], [], {}, unnamed, unnamed), "executed");
});

test("mapping invariant: each target needs exactly one executed case in its own file and suite", async () => {
  const deep = process.env.TACK_DEEP === "1";
  const item = fc.record({
    name: fc.constantFrom(mappedCase.name, "other"),
    suite: fc.constantFrom(mappedCase.suite, "b", ""),
    skipped: fc.boolean(),
    error: fc.boolean(),
    failed: fc.boolean(),
  });
  await fc.assert(
    fc.property(
      fc.array(item, { maxLength: 12 }),
      fc.boolean(),
      (cases, wildcard) => {
        const wanted = wildcard ? target : first;
        const matches = cases.filter(
          (c) =>
            c.name === mappedCase.name &&
            (wildcard || c.suite === mappedCase.suite),
        );
        const executed =
          matches.length === 1 && !matches[0].skipped && !matches[0].error;
        const evaluate = (items: typeof cases) =>
          checkMapping(
            [wanted],
            [path],
            {},
            [],
            [
              { path: "b.test.ts", cases: [mappedCase] },
              { path, cases: items },
            ],
          );
        assert.equal(evaluate(cases), executed ? "executed" : "unexecuted");
        for (const failed of [false, true])
          assert.equal(
            evaluate([{ ...mappedCase, failed }, ...cases]),
            matches.length ? "unexecuted" : "executed",
          );
      },
    ),
    {
      examples: [
        [[], false],
        [[mappedCase, mappedCase], false],
        [[{ ...mappedCase, skipped: true }], false],
        [[{ ...mappedCase, error: true }], false],
      ],
      seed: deep ? Number(process.env.GITHUB_RUN_NUMBER ?? 731) : 731,
      numRuns: deep ? 20000 : 300,
    },
  );
});

test("partial runs with errors or skips cannot defer to joined execution", () => {
  const item = { name: "ordinary", skipped: false, failed: true };
  assert.equal(incompleteRun([item], true), true);
  assert.equal(incompleteRun([item], false), false);
  assert.equal(incompleteRun([item, { ...item, error: true }], true), false);
  assert.equal(incompleteRun([item, { ...item, skipped: true }], true), false);
});

test("every occurrence requires its own complete evidence across files and attempts", () => {
  const ids = ["a#1.1", "a#1.2", "a#2.1", "b#1.1"];
  const rows = ids.map((id) => ({
    id,
    clause: "add limit",
    baseApi: "absent",
    site: "value.limit()",
  }));
  assert.equal(outsideProblem(ids, rows.toReversed()), undefined);
  assert.match(
    String(outsideProblem(ids, rows.slice(1))),
    /Unexplained.*a#1.1/,
  );
  for (const id of [...ids.slice(1), "unknown"])
    assert.match(
      String(outsideProblem(ids, [{ ...rows[0], id }, ...rows.slice(1)])),
      /Unknown or duplicate/,
    );
  for (const field of ["clause", "baseApi", "site"])
    assert.match(
      String(
        outsideProblem(ids, [{ ...rows[0], [field]: " " }, ...rows.slice(1)]),
      ),
      /Incomplete.*a#1.1/,
    );
});

test("only fresh incomplete failures retry once before recheck", () => {
  const empty = { cases: [], unhandled: false };
  assert.equal(rerunDecision(empty, 1, false, false).unexecuted, "retry");
  assert.equal(rerunDecision(empty, 1, false, true).unexecuted, "recheck");
  assert.equal(rerunDecision(empty, 0, false, false).unexecuted, undefined);
  const stale = rerunDecision(empty, 1, true, true);
  assert.equal(stale.unexecuted, undefined);
  assert.match(String(stale.issue), /checkout changed/);
});

test("a corrected case must execute exactly once and agree with the runner", () => {
  const item = { name: "fixed", failed: false, skipped: false };
  const judge = (cases: (typeof item)[], code = 0) =>
    rerunDecision({ cases, unhandled: false }, code, false, false, ["fixed"]);
  const skipped = { ...item, skipped: true };
  assert.equal(judge([item, { ...skipped, name: "other" }]).verified, true);
  for (const cases of [[item, item], [skipped], [{ ...item, name: "other" }]])
    assert.equal(judge(cases).issue, "No confirmed testcase.");
  assert.match(String(judge([item], 1).issue), /disagrees with runner exit 1/);
  assert.equal(judge([{ ...item, failed: true }], 1).verified, true);
});
