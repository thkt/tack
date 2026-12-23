/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { checkMapping } from "../scripts/integration.ts";
import {
  incompleteRun,
  outsideProblem,
  deferredInventory,
  verificationDecision,
} from "../scripts/verification.ts";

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
  assert.equal(inventory().issue, undefined);
  findings[1].paths.push(path);
  assert.match(String(inventory().issue), /conflicting destinations/);
});

test("joined mapping requires one executed match per target and resolves suites within each file", () => {
  const path = "one.test.ts";
  const target = {
    path,
    name: "same",
    clause: "rule",
    input: "in",
    expected: "out",
  };
  const a = { name: target.name, suite: "a", skipped: false, failed: false };
  const b = { ...a, suite: "b" };
  const first = { ...target, suite: a.suite };
  const second = { ...target, suite: b.suite };
  const both = [{ path, cases: [a, b] }];
  assert.equal(
    checkMapping([first, second], [path], { [path]: ["same"] }, both, both),
    "executed",
  );
  assert.equal(checkMapping([target], [path], {}, both, both), "unexecuted");
  assert.equal(checkMapping([first], [], {}, both, both), "incomplete");
  assert.equal(
    checkMapping([first, target], [path], {}, [], [{ path, cases: [a] }]),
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
  assert.equal(
    checkMapping([first], [], {}, [], [{ path: "other.test.ts", cases: [a] }]),
    "unexecuted",
  );
  assert.equal(
    checkMapping([first], [], {}, [], [{ path, cases: [a, a] }]),
    "unexecuted",
  );
  for (const item of [
    { ...a, skipped: true },
    { ...a, error: true },
  ]) {
    assert.equal(
      checkMapping([first], [], {}, [], [{ path, cases: [item] }]),
      "unexecuted",
    );
  }
  const unnamed = [
    { path, cases: [{ name: "same", skipped: false, failed: true }] },
  ];
  assert.equal(checkMapping([target], [], {}, unnamed, unnamed), "executed");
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
