import { compareCases, passedRun } from "./audit.ts";
import { join } from "node:path";
import { git, treeHash, treeMatches } from "../../../_lib/gate.ts";
import { objectOf } from "../../../_lib/repository.ts";
import { type Problem, guide } from "../launch/recovery.ts";
import { type Prepared, writeLaunch } from "../launch/state.ts";
import { StageTiming } from "../timing.ts";
import { isProofPath } from "../proof.ts";
import { apply, patchBetween } from "./changes.ts";
import { measure, type TestResult } from "./measurement.ts";
import {
  acceptanceCopy,
  currentHandoff,
  frozenTests,
  passedIntegration,
  runnableTests,
} from "./independent.ts";

export async function checkAcceptance(
  prepared: Prepared,
  session: unknown,
  drift: () => Problem | null,
  action: string,
  corrections: ReadonlySet<string>,
): Promise<Problem | null> {
  const {
    gate,
    launch: { base },
    stored,
  } = prepared;
  const draft = drift() ?? frozenTests(prepared, session);
  if ("reason" in draft) return draft;
  const stop = (detail: string): Problem => ({
    reason: "verification-failed",
    detail,
    next: guide("report", "verification-incomplete"),
  });
  const head = git(["rev-parse", "HEAD"], gate.root);
  const tree = treeHash(gate.root);
  if (
    !head ||
    !tree ||
    (action === "implement" && stored.delivered_implementation !== tree)
  )
    return stop("Submitted tree changed.");
  const diff = patchBetween(gate.root, base, tree);
  if (!diff) return stop("Cannot reproduce submitted changes.");
  const { tree: previousTree, files } = objectOf(stored.integration) ?? {};
  const integrated =
    action !== "implement" &&
    typeof previousTree === "string" &&
    passedIntegration(stored, session, previousTree);
  const reference = integrated ? previousTree : draft.tree;
  const baseline = integrated ? (files as TestResult[]) : draft.baseline;
  const required = new Set(runnableTests(draft));
  const measured = new Set(integrated ? baseline.map((file) => file.path) : []);
  const editable = measured.intersection(corrections);
  for (const change of diff.changes) {
    if (!isProofPath(change.path)) continue;
    if (!change.regular) return stop("Invalid test file: " + change.path);
    if (change.after) required.add(change.path);
    if (
      !change.before &&
      !draft.paths.includes(change.path) &&
      !measured.has(change.path)
    )
      editable.add(change.path);
  }
  const edits = git(
    ["diff", "--name-only", "-z", "--no-renames", reference, tree, "--"],
    gate.root,
  );
  if (edits === null) return stop("Cannot compare test edits.");
  const blocked = edits.split("\0").find((path) => {
    if (!isProofPath(path)) return draft.paths.includes(path);
    return action === "reread" || !editable.has(path);
  });
  if (blocked)
    return stop("Independent tests changed after submission: " + blocked);
  if (!required.size) return stop("Missing required tests.");
  const copy = acceptanceCopy(gate, base);
  if ("reason" in copy) return copy;
  const { dir } = copy;
  if (!apply(dir, diff.patch) || treeHash(dir) !== tree)
    return stop("Cannot reproduce submitted tree.");
  using dependencies = new DisposableStack();
  const result = await measure(
    dir,
    tree,
    new StageTiming(gate.dir),
    "acceptance",
    {
      checks: prepared.launch.required_scripts,
      install: dependencies,
      paths: [...required],
    },
  );
  if (typeof result === "string") return stop(result);
  const failed = result.find((file) => !passedRun(file));
  if (failed)
    return stop(
      "Acceptance failed: " + failed.path + "\n" + failed.output.slice(-3000),
    );
  const mismatch = compareCases(result, baseline);
  if (mismatch) return stop(mismatch);
  const problem = drift();
  if (problem) return problem;
  const current = currentHandoff(prepared, "integration", "checks");
  if (
    !current ||
    !treeMatches(gate.root, tree) ||
    git(["rev-parse", "HEAD"], gate.root) !== head ||
    !treeMatches(dir, tree)
  )
    return stop("Acceptance inputs changed.");
  const integration = {
    dir,
    tree,
    source: tree,
    base,
    head,
    generation: stored.agreement_generation,
    session,
    seal: objectOf(stored.verification)?.seal,
    action,
    required: [...required],
    files: result.map(({ output: _, ...run }) => run),
    outcome: "review",
    passed: true,
    evidence: "measured",
  };
  writeLaunch(join(dir, ".git", "integration.json"), integration);
  writeLaunch(prepared.launchPath, { ...current, integration });
  stored.integration = integration;
  return null;
}
