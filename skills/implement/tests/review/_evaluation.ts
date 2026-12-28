import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { prepareEvaluation } from "../../scripts/review/evaluation.ts";

export function readEvaluation({
  dir,
  phase,
  common,
  index,
}: ReturnType<typeof prepareEvaluation>["reference"]) {
  const read = (name: string) =>
    JSON.parse(readFileSync(join(dir, name), "utf8").replaceAll("\n", ""));
  const rows = readFileSync(join(dir, index), "utf8")
    .split("\n")
    .map((line) => JSON.parse(line));
  return {
    phase,
    ...Object.fromEntries(
      Object.entries(common).map(([key, name]) => [key, read(name)]),
    ),
    ...(rows[0]?.before
      ? { original: rows.map((row) => read(row.before)) }
      : {}),
    cases: rows.map((row) => ({
      ...read(row.evidence),
      measurement: read(row.notes),
      token: row.token,
    })),
  };
}
