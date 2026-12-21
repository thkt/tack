import {
  mkdtempSync,
  writeFileSync,
  readFileSync,
  statSync,
  rmSync,
  truncateSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  StageTiming,
  type Stage,
  type Variant,
} from "../skills/implement/scripts/stage-timing.ts";
const dir = mkdtempSync(join(tmpdir(), "tack-stage-cost-"));
const median = (values: number[]) =>
  values.toSorted((a, b) => a - b)[Math.floor(values.length / 2)];
try {
  const results = [];
  for (const count of [2, 1000]) {
    const paths = Array.from({ length: count }, (_, i) =>
      join(dir, `file-${i}.test.ts`),
    );
    for (const path of paths)
      writeFileSync(path, 'test("same input", () => {});\n');
    const work = async (recorded: boolean) => {
      const timing = recorded ? new StageTiming(dir) : null;
      const run = async (
        name: Stage,
        fn: () => Promise<boolean>,
        variant?: Variant,
      ) => (timing ? timing.run(name, fn, Boolean, variant) : fn());
      await run("integration", async () => {
        for (const name of [
          "independent",
          "implementation",
          "joined",
        ] as const) {
          await run("copy", async () => true, name);
          await run("install", async () => true, name);
          await run(name, async () => {
            for (const path of paths) readFileSync(path);
            return true;
          });
        }
        await run("mapping", async () => true);
        return true;
      });
      await run("final-check", async () => true);
    };
    await work(false);
    await work(true);
    const raw = [],
      timed = [],
      differences = [];
    for (let i = 0; i < 31; i++) {
      const elapsed = async (recorded: boolean) => {
        const start = performance.now();
        for (let n = 0; n < 5; n++) await work(recorded);
        return (performance.now() - start) / 5;
      };
      let before, after;
      if (i % 2) {
        after = await elapsed(true);
        before = await elapsed(false);
      } else {
        before = await elapsed(false);
        after = await elapsed(true);
      }
      raw.push(before);
      timed.push(after);
      differences.push(after - before);
    }
    truncateSync(join(dir, "stage-timing.jsonl"));
    await work(true);
    results.push({
      file_count: count,
      baseline_median_ms: median(raw),
      timed_median_ms: median(timed),
      paired_difference_median_ms: median(differences),
      bytes: statSync(join(dir, "stage-timing.jsonl")).size,
      rows: readFileSync(join(dir, "stage-timing.jsonl"), "utf8")
        .trim()
        .split("\n").length,
    });
  }
  console.log(
    JSON.stringify(
      {
        runtime: process.versions.bun ?? process.version,
        samples: 31,
        attempts_per_sample: 5,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
