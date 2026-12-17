import { git, treeHash } from "../../_lib/gate_record.ts";
import type { Panel } from "./decisions.ts";
import { listOf, nonEmpty, objectOf, sha256 } from "./launch-state.ts";
import { changedIn, diffOf } from "./scope.ts";

type Item = Record<string, unknown>;
type Range = { line: number; end_line: number };
type Candidate = {
  key: string;
  file: string;
  range: Range;
  finding: Item;
  reasons: unknown[];
  performance: boolean;
};

export const attempted = (stored: Item) => listOf(stored, "repairs").flatMap(item => {
  const trial = objectOf(objectOf(item)?.trial);
  return trial && trial.issue_digest === stored.issue_digest && trial.generation === stored.agreement_generation
    ? listOf(trial, "targets") as Candidate[] : [];
});

export function candidates(stored: Item, current: Item | null, reconsider = false): Candidate[] {
  if (!current?.panel || (!reconsider && (current.verdict !== "accepted" || listOf(current, "decisions").length)) || current.issue_digest !== stored.issue_digest) return [];
  const panel = current.panel as Panel;
  const stage = panel.stages.at(-1);
  if (!stage) return [];
  const prior = attempted(stored);
  const selected = new Map<unknown, Candidate>();
  for (const [i, { key, finding }] of stage.cases.entries()) {
    const evidence = objectOf(listOf(current, "evidence")[i]);
    if (evidence?.priority !== "optional" || evidence.inherited || evidence.unverified || selected.has(evidence.identity)) continue;
    const pair = [stage.votes.self[i], stage.votes.independent[i]];
    if (!pair.every(v => v.valid && v.priority === "optional" && !v.missing.length &&
      (v.improvement?.kind === "design" || v.improvement?.kind === "performance") &&
      nonEmpty(v.improvement.basis) && nonEmpty(v.improvement.preserve))) continue;
    const match = /^(.+):(\d+)$/.exec(finding.location);
    if (!match || ![finding.condition, finding.problem, finding.action].every(nonEmpty)) continue;
    const [, file, line] = match;
    const ranges = listOf(objectOf(panel.scope) ?? {}, file) as Range[];
    const range = ranges.find(r => r.line <= Number(line) && r.end_line >= Number(line));
    if (!range || prior.some(t => t.file === file && t.finding.problem === finding.problem && t.finding.condition === finding.condition)) continue;
    selected.set(evidence.identity, { key, file, range, finding: { ...finding }, reasons: pair.map(v => v.improvement),
      performance: pair.some(v => v.improvement?.kind === "performance") });
  }
  return [...selected.values()];
}

export function touchesTargets(dir: string, before: string, after: string, targets: Candidate[]) {
  const diff = diffOf(dir, after, before);
  if (typeof diff !== "string") return false;
  if (/^deleted file mode /m.test(diff)) return false;
  const changes = changedIn(diff);
  const touched = new Set<Candidate>();
  for (const [path, { lines, gaps }] of changes) {
    if (!lines.length && !gaps.length) return false;
    for (const line of [...lines, ...gaps]) {
      const matches = targets.filter(t => t.file === path && t.range.line <= line && line <= t.range.end_line);
      if (!matches.length) return false;
      for (const t of matches) touched.add(t);
    }
  }
  return touched.size === targets.length;
}

export function approved(output: unknown, performance: boolean) {
  const result = objectOf(output);
  const vote = objectOf(result?.assessment);
  return !!result && Array.isArray(result.findings) && !result.findings.length && nonEmpty(result.verified) &&
    vote?.keep === true && nonEmpty(vote.behavior) && nonEmpty(vote.reduction) &&
    Array.isArray(vote.gaps) && !vote.gaps.length && typeof vote.performance === "boolean" &&
    (!(performance || vote.performance) || (nonEmpty(vote.conditions) && nonEmpty(vote.before) &&
      nonEmpty(vote.after) && vote.before.trim() !== vote.after.trim()));
}

export interface Trial {
  issue_digest: unknown;
  generation: unknown;
  review_round: unknown;
  before: string;
  dir: string;
  targets: Candidate[];
  reply?: Item;
  after?: string;
  patch?: string;
  check?: unknown;
  reviews?: unknown[];
  decision?: "keep" | "skip";
  reason?: string;
}

export const sealedTrial = (trial: Trial) => ({ trial, trial_seal: sha256(JSON.stringify(trial)) });

export function trialProblem(stored: Item) {
  for (const entry of [...listOf(stored, "repairs").map(objectOf), stored]) {
    if (entry?.trial === undefined && entry?.trial_seal === undefined) continue;
    if (!objectOf(entry?.trial)) return { reason: "review-inconsistent", detail: "Missing improvement record." };
    if (entry?.trial_seal !== sha256(JSON.stringify(entry?.trial))) return { reason: "review-inconsistent", detail: "Improvement record changed." };
  }
  return null;
}

export function applyTrial(root: string, trial: Trial) {
  const current = treeHash(root);
  if (trial.decision === "skip") return current === trial.before;
  if (!trial.after || !trial.patch || trial.decision !== "keep") return false;
  if (current === trial.after) return true;
  return current === trial.before && git(["apply", "--whitespace=nowarn", "-"], root, process.env, trial.patch) !== null &&
    treeHash(root) === trial.after;
}
