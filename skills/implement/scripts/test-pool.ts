import { availableParallelism } from "node:os";
export const testJobs = () => {
  const requested = Number(process.env.LAUNCH_TEST_JOBS);
  return Number.isSafeInteger(requested) && requested > 0
    ? Math.min(4, requested)
    : Math.min(4, availableParallelism());
};

export async function together<T>(tasks: (() => Promise<T>)[]) {
  const settled = await Promise.allSettled(tasks.map((task) => task()));
  return settled.map((result) => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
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
  limit: number,
  run: (path: string, index: number) => Promise<T | string>,
): Promise<T[] | string> {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new RangeError("Invalid test job limit");
  const results: T[] = [];
  let next = 0,
    active = 0,
    stopped = false;
  const worker = async () => {
    while (canStart(stopped, next, paths.length, active, limit)) {
      const index = next++;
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
  const workers = Array.from(
    { length: Math.min(limit, paths.length) },
    () => worker,
  );
  const errors = await together(workers);
  return errors.find((error) => typeof error === "string") ?? results;
}
