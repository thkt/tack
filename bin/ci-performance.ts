import { execFileSync } from "node:child_process";

type Step = {
  name: string;
  started_at: string;
  completed_at: string;
  conclusion: string;
};
type Job = Step & { created_at: string; steps: Step[] };
type Run = { id: number; event: string; created_at: string };
const seconds = (start: string, end: string) =>
  (Date.parse(end) - Date.parse(start)) / 1000;
const duration = (step: Step) => seconds(step.started_at, step.completed_at);

export function report(history: [Run, Job[]][]) {
  const lines = [
    "| Seconds | n | p50 | p95 | Budget p50 / p95 |",
    "|---|---:|---:|---:|---:|",
  ];
  const warnings: string[] = [];
  function row(name: string, samples: number[], budget?: [number, number]) {
    const sorted = samples.toSorted((a, b) => a - b);
    const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1];
    const median = percentile(0.5);
    const tail = percentile(0.95);
    lines.push(
      `| ${name} | ${sorted.length} | ${median ?? "-"} | ${tail ?? "-"} | ${budget?.join(" / ") ?? "-"} |`,
    );
    if (budget && (median > budget[0] || tail > budget[1]))
      warnings.push(`${name} exceeded budget (p50 ${median}s, p95 ${tail}s)`);
    return median;
  }
  const wall: number[] = [],
    planning: number[] = [],
    queue: number[] = [],
    setup: number[] = [],
    tests: number[] = [],
    hits: number[] = [],
    installs: number[] = [];
  for (const [run, jobs] of history) {
    const lean = jobs.find((j) => j.name === "models (lean)");
    const restore = lean?.steps.find(
      (s) => s.name === "Restore Lean toolchain",
    );
    const install = lean?.steps.find(
      (s) => s.name === "Install Lean toolchain",
    );
    if (install?.conclusion === "success") installs.push(duration(install));
    if (restore?.conclusion === "success" && install?.conclusion === "skipped")
      hits.push(duration(restore));
    if (run.event !== "pull_request") continue;
    const plan = jobs.find((j) => j.name === "plan");
    if (plan) planning.push(seconds(run.created_at, plan.completed_at));
    const gates = jobs.filter((j) => j.name === "check" || j.name === "proofs");
    if (gates.length === 2)
      wall.push(
        Math.max(...gates.map((j) => seconds(run.created_at, j.completed_at))),
      );
    for (const job of jobs) {
      const test = job.steps.find(
        (s) => s.name === "Test" && s.conclusion === "success",
      );
      if (!test) continue;
      queue.push(seconds(job.created_at, job.started_at));
      setup.push(seconds(job.started_at, test.started_at));
      tests.push(duration(test));
    }
  }
  row("PR through both gates", wall, [60, 120]);
  row("Through timing plan", planning);
  row("Shard queue", queue, [5, 15]);
  row("Shard setup", setup, [15, 30]);
  row("Shard tests", tests, [30, 60]);
  const hit = row("Lean restore on hit", hits);
  const fresh = row("Lean fresh install", installs);
  if (hit >= fresh)
    warnings.push("Lean cache restore is no faster than installation at p50");
  return { markdown: lines.join("\n"), warnings };
}

if (import.meta.main) {
  const api = (path: string) =>
    JSON.parse(
      execFileSync(
        "gh",
        ["api", `repos/${process.env.GITHUB_REPOSITORY}/actions/${path}`],
        { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
      ),
    );
  const runs: Run[] = api(
    "workflows/check.yml/runs?status=success&per_page=40",
  ).workflow_runs;
  const result = report(
    runs.map((run) => [run, api(`runs/${run.id}/jobs?per_page=100`).jobs]),
  );
  console.log(result.markdown);
  for (const message of result.warnings) console.error(`::warning::${message}`);
}
