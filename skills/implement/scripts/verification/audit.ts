import { dirname } from "node:path";
import { nonEmpty, objectOf } from "../launch-state.ts";
import { isProofPath } from "../proof.ts";
import { treeChanges } from "./tree-changes.ts";
import type { MeasuredCase } from "./measurement.ts";

type Run = { path: string; cases: MeasuredCase[] };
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
export const caseKey = (path: string, item: { suite?: string; name: string }) =>
  JSON.stringify([path, item.suite ?? "", item.name]);

export function auditCases(
  files: Run[],
  independent: Run[],
  branch: Run[],
  required: string[],
) {
  const index = (runs: Run[]) =>
    new Map(
      runs.flatMap((f) => f.cases.map((c) => [caseKey(f.path, c), c] as const)),
    );
  const left = index(independent),
    right = index(branch);
  const state = (item?: MeasuredCase) => {
    if (!item) return "-";
    if (item.skipped || item.error) return "?";
    return item.failed ? "F" : "P";
  };
  const wanted = new Set(required);
  return files
    .flatMap(({ path, cases }) =>
      cases.map((item) => {
        const key = caseKey(path, item);
        return {
          path,
          name: item.name,
          suite: item.suite,
          assertions: item.assertions,
          nodeAssertions: item.nodeAssertions,
          diagnostic: item.diagnostic,
          required: wanted.has(path),
          status: state(left.get(key)) + state(right.get(key)) + state(item),
        };
      }),
    )
    .map((c, id) => ({ ...c, id }));
}

export function auditChanges(
  base: string,
  joined: string,
  dir: string,
  originals: Record<string, { file: string; tree: string }>,
) {
  const changes = treeChanges(dir, base, joined);
  const other = changes.filter((c) => !isProofPath(c.path)).map((c) => c.path);
  const final = new Map(changes.map((c) => [c.path, c.after]));
  const versions = changes.flatMap((c) =>
    c.before && isProofPath(c.path)
      ? [{ path: c.path, from: "base", blob: c.before }]
      : [],
  );
  for (const [from, ref] of Object.entries(originals)) {
    if (ref.tree === joined) continue;
    const side = treeChanges(dirname(dirname(ref.file)), base, ref.tree);
    versions.push(
      ...side.flatMap((c) =>
        isProofPath(c.path) && c.after && c.after !== final.get(c.path)
          ? [{ path: c.path, from, blob: c.after }]
          : [],
      ),
    );
  }
  const seen = new Set<string>();
  return {
    other,
    versions: versions.filter(({ path, blob }) => {
      const key = JSON.stringify([path, blob]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  };
}

type Cases = ReturnType<typeof auditCases>;
export type AuditInput = {
  cases: Cases;
  conditions: Condition[];
  changes: unknown[];
};
function answers(value: unknown, ids: number[], choices: string[]) {
  if (!Array.isArray(value) || value.length !== ids.length) return null;
  const remaining = new Set(ids);
  const rows = [];
  for (const entry of value) {
    const row = objectOf(entry);
    if (
      !row ||
      typeof row.id !== "number" ||
      !remaining.delete(row.id) ||
      !nonEmpty(row.evidence) ||
      !nonEmpty(row.verdict) ||
      !choices.includes(row.verdict)
    )
      return null;
    rows.push({
      id: row.id,
      evidence: row.evidence,
      verdict: row.verdict,
      caseIds: row.caseIds,
    });
  }
  return rows;
}
export function decideAudit(
  { cases, conditions, changes }: AuditInput,
  result: Record<string, unknown>,
) {
  const failures = cases.filter((c) => c.status.endsWith("F"));
  const failed = answers(
    result.failures,
    failures.map((c) => c.id),
    ["implementation", "verification", "shared", "unknown"],
  );
  const reviewed = answers(
    result.changes,
    changes.map((_, i) => i),
    ["preserved", "weakened", "unknown"],
  );
  const checks = answers(
    result.conditions,
    conditions.map((_, i) => i),
    ["test", "code", "implementation", "verification", "unknown"],
  );
  if (
    !conditions.length ||
    !checks ||
    !reviewed ||
    !failed ||
    !nonEmpty(result.evidence)
  )
    return null;
  const covered = new Set<number>();
  for (const check of checks) {
    const ids = check.caseIds;
    if (
      !Array.isArray(ids) ||
      new Set(ids).size !== ids.length ||
      ids.some(
        (id) =>
          !Number.isSafeInteger(id) ||
          !cases[id] ||
          cases[id].status.endsWith("?"),
      )
    )
      return null;
    if (
      check.verdict === "test" &&
      (!ids.length || ids.some((id) => !cases[id].status.endsWith("P")))
    )
      return null;
    if (check.verdict === "code" && conditions[check.id]?.method !== "code")
      return null;
    for (const id of ids) covered.add(id);
  }
  const shared = failed.filter((f) => f.verdict === "shared");
  if (shared.some((f) => cases[f.id]?.status !== "FFF" || covered.has(f.id)))
    return null;
  const required = cases.filter(
    (c) =>
      c.required &&
      !c.status.endsWith("?") &&
      !shared.some((f) => f.id === c.id),
  );
  if (!required.some((c) => covered.has(c.id))) return null;
  const findings = [...checks, ...failed];
  const defects = [
    ...checks
      .filter((r) => r.verdict === "implementation")
      .map((r) => "condition " + r.id + ": " + r.evidence),
    ...failed
      .filter((r) => r.verdict === "implementation")
      .map(
        (r) =>
          "case " +
          r.id +
          " " +
          caseKey(cases[r.id].path, cases[r.id]) +
          ": " +
          r.evidence,
      ),
  ];
  const verification =
    reviewed.some((r) => r.verdict === "weakened") ||
    findings.some((r) => r.verdict === "verification");
  const unknown = [...findings, ...reviewed].some(
    (r) => r.verdict === "unknown",
  );
  const outcome = auditOutcome(
    verification,
    defects.length > 0,
    unknown,
    shared.length > 0,
  );
  if (outcome === "repair") return { outcome, defects };
  if (outcome === "shared")
    return { outcome, shared: shared.map((r) => cases[r.id]) };
  return { outcome };
}

export function auditOutcome(
  verification: boolean,
  defect: boolean,
  unknown: boolean,
  shared: boolean,
) {
  if (verification) return "verification" as const;
  if (defect) return "repair" as const;
  if (unknown) return "unknown" as const;
  if (shared) return "shared" as const;
  return "review" as const;
}
