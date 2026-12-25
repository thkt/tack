import assert from "node:assert/strict";
import test from "node:test";
import { report } from "../../../bin/ci-performance.ts";

const at = (s: number) => new Date(s * 1000).toISOString();
const run = { id: 1, event: "pull_request", created_at: at(0) };
const step = (name: string, start: number, end: number) => ({
  name,
  started_at: at(start),
  completed_at: at(end),
  conclusion: "success",
});
const job = (
  name: string,
  end: number,
  ...steps: ReturnType<typeof step>[]
) => ({
  ...step(name, 9, end),
  created_at: at(4),
  steps,
});

test("PR latency ends at the later gate and shard budgets separate queue, setup and test", () => {
  const { markdown, warnings } = report(
    Array.from({ length: 20 }, (_, i) => [
      run,
      [
        { ...job("plan", 4), created_at: at(0), started_at: at(1) },
        job("check", 60),
        job("proofs", i < 18 ? 59 : 103 + i),
        job("tests (1)", 55, step("Test", 24, 54)),
      ],
    ]),
  );
  assert.ok(markdown.includes("| PR through both gates | 20 | 60 | 121 |"));
  assert.ok(markdown.includes("| Through timing plan | 20 | 4 | 4 |"));
  assert.ok(markdown.includes("| Shard queue | 20 | 5 | 5 |"));
  assert.ok(markdown.includes("| Shard setup | 20 | 15 | 15 |"));
  assert.ok(markdown.includes("| Shard tests | 20 | 30 | 30 |"));
  assert.deepEqual(warnings, [
    "PR through both gates exceeded budget (p50 60s, p95 121s)",
  ]);
});

test("Lean misses contribute only fresh install time and a missing baseline gives no verdict", () => {
  const install = step("Install Lean toolchain", 15, 19);
  const hit = job("models (lean)", 30, step("Restore Lean toolchain", 9, 14), {
    ...install,
    conclusion: "skipped",
  });
  const miss = job(
    "models (lean)",
    30,
    step("Restore Lean toolchain", 9, 10),
    install,
  );
  assert.deepEqual(report([[run, [hit]]]).warnings, []);
  const { markdown, warnings } = report([
    [run, [hit]],
    [{ ...run, event: "push" }, [miss]],
  ]);
  assert.ok(markdown.includes("| Lean restore on hit | 1 | 5 | 5 |"));
  assert.ok(markdown.includes("| Lean fresh install | 1 | 4 | 4 |"));
  assert.deepEqual(warnings, [
    "Lean cache restore is no faster than installation at p50",
  ]);
});
