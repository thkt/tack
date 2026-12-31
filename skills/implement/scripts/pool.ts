import { availableParallelism } from "node:os";
import type { Variant } from "./timing.ts";

export const testJobs = (stage?: Variant) => {
  const requested = Number(process.env.LAUNCH_TEST_JOBS);
  const explicit = Number.isSafeInteger(requested) && requested > 0;
  const jobs = explicit ? requested : availableParallelism();
  if (stage === "acceptance") return Math.min(explicit ? 7 : 5, jobs);
  return Math.min(4, jobs);
};

export async function together<T>(tasks: Promise<T>[]) {
  const settled = await Promise.allSettled(tasks);
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

export async function runFiles<T extends object>(
  paths: string[],
  limit: number,
  run: (path: string, index: number) => Promise<T | string>,
  results: T[] = [],
  timings?: Record<string, unknown> | null,
): Promise<T[] | string> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid test job limit");
  const queue = [...paths.keys()];
  if (timings) {
    const duration = (i: number) => {
      const ms = timings[paths[i]];
      return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms : 0;
    };
    queue.sort((a, b) => duration(b) - duration(a));
  }
  queue.reverse();
  const worker = async () => {
    while (queue.length) {
      const index = queue.pop()!;
      try {
        const result = await run(paths[index], index);
        if (typeof result === "string") {
          queue.length = 0;
          return result;
        }
        results[index] = result;
      } catch (error) {
        queue.length = 0;
        throw error;
      }
    }
  };
  const start = (n: number) =>
    together(Array.from({ length: Math.min(n, queue.length) }, worker));
  const errors = await start(limit);
  return errors.find((error) => typeof error === "string") ?? results;
}
