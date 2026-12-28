import { availableParallelism } from "node:os";
import type { Variant } from "./stage-timing.ts";

export const testJobs = (stage?: Variant | "baselines") => {
  const requested = Number(process.env.LAUNCH_TEST_JOBS);
  const explicit = Number.isSafeInteger(requested) && requested > 0;
  const jobs = explicit ? requested : availableParallelism();
  if (stage === "joined") return Math.min(explicit ? 7 : 5, jobs);
  return Math.min(stage === "baselines" ? 6 : 4, jobs);
};

export async function together<T>(tasks: Promise<T>[]) {
  const settled = await Promise.allSettled(tasks);
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

export type Slots = { initial: number; spare: Promise<number> };

export async function runBaselines<T>(
  jobs: number,
  left: (slots: number | Slots) => Promise<T | string>,
  right: (slots: number | Slots) => Promise<T | string>,
): Promise<T[] | string> {
  if (jobs === 1) {
    const first = await left(1);
    if (typeof first === "string") return first;
    const second = await right(1);
    return typeof second === "string" ? second : [first, second];
  }
  const { promise: spare, resolve } = Promise.withResolvers<number>();
  const first = Math.ceil(jobs / 2),
    second = jobs - first;
  const [a, b] = await together([
    left({ initial: first, spare }).finally(() => resolve(first)),
    right({ initial: second, spare }).finally(() => resolve(second)),
  ]);
  if (typeof a === "string") return a;
  return typeof b === "string" ? b : [a, b];
}

export async function runFiles<T extends object>(
  paths: string[],
  slots: number | Slots,
  run: (path: string, index: number) => Promise<T | string>,
  results: T[] = [],
  timings?: Record<string, unknown> | null,
): Promise<T[] | string> {
  const limit = typeof slots === "number" ? slots : slots.initial;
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
  const initial = start(limit);
  const extra =
    typeof slots !== "number" && queue.length
      ? await Promise.race([slots.spare, initial.then(() => 0)])
      : 0;
  const errors =
    extra && queue.length
      ? (await together([initial, start(extra)])).flat()
      : await initial;
  return errors.find((error) => typeof error === "string") ?? results;
}
