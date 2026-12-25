import { availableParallelism } from "node:os";
export const testJobs = () => {
  const requested = Number(process.env.LAUNCH_TEST_JOBS);
  return Number.isSafeInteger(requested) && requested > 0
    ? Math.min(4, requested)
    : Math.min(4, availableParallelism());
};

export async function together<T>(tasks: Promise<T>[]) {
  const settled = await Promise.allSettled(tasks);
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
}

export type Slots = { initial: number; spare: Promise<number> };

export function baselinePool(jobs: number) {
  if (jobs === 1) return null;
  const leftDone = Promise.withResolvers<number>();
  const rightDone = Promise.withResolvers<number>();
  const first = Math.ceil(jobs / 2),
    second = jobs - first;
  const independent = { initial: first, spare: rightDone.promise };
  return {
    independent,
    run<T>(
      left: (slots: Slots) => Promise<T>,
      right: (slots: Slots) => Promise<T>,
    ) {
      return together([
        left(independent).finally(() => leftDone.resolve(first)),
        right({ initial: second, spare: leftDone.promise }).finally(() =>
          rightDone.resolve(second),
        ),
      ]);
    },
  };
}

export function canStart(
  stopped: boolean,
  next: number,
  count: number,
  active: number,
  limit: number,
) {
  return !stopped && next < count && active < limit;
}

export async function runFiles<T extends object>(
  paths: string[],
  slots: number | Slots,
  run: (path: string, index: number) => Promise<T | string>,
  results: T[] = [],
): Promise<T[] | string> {
  let limit = typeof slots === "number" ? slots : slots.initial;
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid test job limit");
  let next = 0,
    active = 0,
    stopped = false;
  const worker = async () => {
    while (canStart(stopped, next, paths.length, active, limit)) {
      const index = next++;
      if (results[index] !== undefined) continue;
      active++;
      try {
        const result = await run(paths[index], index);
        if (typeof result === "string") {
          stopped = true;
          return result;
        }
        results[index] = result;
      } catch (error) {
        stopped = true;
        throw error;
      } finally {
        active--;
      }
    }
  };
  const start = (n: number) =>
    together(Array.from({ length: Math.min(n, paths.length - next) }, worker));
  const initial = start(limit);
  let errors = initial;
  if (typeof slots !== "number" && next < paths.length) {
    const extra = await Promise.race([slots.spare, initial.then(() => 0)]);
    if (extra && !stopped && next < paths.length) {
      limit += extra;
      errors = together([initial, start(extra)]).then((groups) =>
        groups.flat(),
      );
    }
  }
  return (await errors).find((error) => typeof error === "string") ?? results;
}
