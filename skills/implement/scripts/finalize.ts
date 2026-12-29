import { readJson, treeHash } from "../../_lib/gate.ts";
import {
  commitAll,
  commitOntoOf,
  notDoneOf,
  worktreeStateOf,
  headOf,
} from "./launch/commit.ts";
import {
  launchStorage,
  listOf,
  type Prepared,
  writeLaunch,
} from "./launch/state.ts";
import { nonEmpty, objectOf } from "../../_lib/repository.ts";
import {
  type Result,
  verifyChange,
  resumeWith,
  stopped,
  unverifiedCheck,
} from "./launch/recovery.ts";
import { commitMessageOf } from "./prompts.ts";
import { checkFailure, type Isolation, checkTurn } from "./check.ts";
import { issueChange } from "./launch/context.ts";

export interface Finalization {
  prepared: Prepared;
  tree: string;
  title: string;
  command: string[] | null;
}

export async function finalize(
  { prepared, tree, title, command }: Finalization,
  isolation?: Isolation,
): Promise<Result> {
  const {
    gate: { root: worktree },
    launchPath,
    stored,
    launch,
  } = prepared;
  const stop = stopped.bind(null, "finalize");
  const changed = () =>
    stop({
      reason: "tree-changed",
      detail: "The reviewed tree changed during finalization.",
      next: resumeWith(worktree),
    });
  const head = headOf(worktree);
  const joined = objectOf(stored.integration);
  if (!head || treeHash(worktree) !== tree) return changed();
  const check = command
    ? await checkTurn(prepared, tree, command, isolation)
    : null;
  if (
    JSON.stringify(readJson(launchPath)) !==
    JSON.stringify(launchStorage(stored))
  )
    return stop(
      unverifiedCheck("Review or verification changed during the final check."),
    );
  const action = joined?.action;
  if (check) {
    if (check.outcome === "failed") check.action = String(action);
    writeLaunch(launchPath, {
      ...stored,
      checks: [...listOf(stored, "checks"), check],
    });
    if (check.changed) return changed();
    if (check.outcome === "failed")
      return stop(
        checkFailure(
          worktree,
          check,
          !check.timed_out && action !== "continue",
        ),
      );
  }
  const drift = issueChange(launch, worktree);
  if (drift) return stop(drift);
  const state = worktreeStateOf(worktree, stored, launch);
  if (headOf(worktree) !== head || treeHash(worktree) !== tree)
    return changed();
  if (state.done)
    return state.tree === tree
      ? { action: "finalize", ok: true, tree }
      : changed();
  if (state.unreadable) return stop(notDoneOf(worktree, state, false));
  if (nonEmpty(joined?.head) && !head.startsWith(joined.head + " on "))
    return stop({
      reason: "head-moved",
      detail: "HEAD changed after integration.",
      next: verifyChange(worktree),
    });
  const problem = commitAll(
    worktree,
    commitOntoOf(stored, launch),
    commitMessageOf(launch.issue, title),
    tree,
    head,
  );
  if (problem) return stop(problem);
  const committed = worktreeStateOf(worktree, stored, launch);
  if (!committed.done) return stop(notDoneOf(worktree, committed, false));
  if (committed.tree !== tree) return changed();
  return { action: "finalize", ok: true, tree };
}
