import { nonEmpty } from "../../../_lib/repository.ts";
import type { TestResult } from "./measurement.ts";

type Condition = { clause: string; method: "test" | "code" };
export function conditionsOf(value: unknown): value is Condition[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every(
      (item) =>
        nonEmpty(item?.clause) && ["test", "code"].includes(item.method),
    )
  );
}

export const passedRun = (file: TestResult) =>
  nonEmpty(file?.path) &&
  file.code === 0 &&
  !file.incomplete &&
  Array.isArray(file.cases) &&
  file.cases.length > 0 &&
  file.cases.every(
    (c) => nonEmpty(c?.name) && !c.failed && !c.error && !c.skipped,
  );

function* caseKeys(runs: TestResult[]) {
  for (const { path, cases } of runs)
    for (const item of cases.filter((c) => !c.skipped && !c.error))
      yield JSON.stringify([path, item.suite ?? "", item.name]);
}

export function compareCases(files: TestResult[], baseline: TestResult[]) {
  const joined = new Set<string>();
  for (const key of caseKeys(files)) {
    if (joined.has(key)) return "Duplicate joined case: " + key;
    joined.add(key);
  }
  for (const key of caseKeys(baseline))
    if (!joined.delete(key)) return "Missing or duplicate case: " + key;
}
