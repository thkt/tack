/// <reference types="node" />
import { checkDetailsOf, CHECK_SCRIPT } from "../../_lib/repository.ts";
import { treeHash } from "../../_lib/gate_record.ts";
import { logTailOf, runInGroup } from "./capture.ts";
import { recoverWith, resumeWith, objectOf, lastOf, listOf, nonEmpty, type Problem } from "./launch-state.ts";

const CHECK_TIMEOUT_MS = 600_000;

type CheckRecord = Record<string, unknown> & { n: number; outcome: string; exit_code: number | null; log_tail: string };

export const PASSED_CHECK = `launch.ts: \`${CHECK_SCRIPT}\` passed for the reviewed tree (exit code 0).`;

export const checkCommandOf = (worktree: string): string[] | null => checkDetailsOf(worktree).command;

const passed = (check: Record<string, unknown> | null): boolean =>
  check?.outcome === "passed" && check.exit_code === 0;

export const checkRecordProblem = (stored: Record<string, unknown>): Problem | null => {
  const { checks } = stored;
  if (checks === undefined || (Array.isArray(checks) && checks.length === 0)) return null;
  const last = lastOf(stored, "checks");
  if (last?.outcome === "failed" || passed(last)) return null;
  const detail = last?.outcome === "passed"
    ? "The last check says passed without a numeric exit code of 0. Inspect launch.json before resuming."
    : "Cannot determine the last check outcome. Inspect launch.json before resuming.";
  return { reason: "check-unverified", detail };
};

export const passedCheckFor = (check: Record<string, unknown> | null, tree: unknown): boolean =>
  nonEmpty(tree) && check?.tree === tree && passed(check);

export const failedCheckOf = (stored: Record<string, unknown>): CheckRecord | null => {
  const last = lastOf(stored, "checks");
  return last?.outcome === "failed" ? (last as CheckRecord) : null;
};

const runCheck = async (command: string[], worktree: string, tree: string | null, n: number): Promise<CheckRecord> => {
  const ran = await runInGroup(command, worktree, CHECK_TIMEOUT_MS);
  const at = new Date().toISOString();
  if ("error" in ran) return { n, tree, outcome: "failed", exit_code: null, log_tail: `${command.join(" ")} could not start: ${ran.error}`, at };
  const ended = ran.timedOut ? `\nlaunch.ts ended ${command.join(" ")} at its ${CHECK_TIMEOUT_MS} ms limit.` : "";
  const exitCode = ran.timedOut ? null : ran.code;
  const outcome = exitCode === 0 ? "passed" : "failed";
  return { n, tree, outcome, exit_code: exitCode, log_tail: logTailOf(`${ran.output}${ended}`), at };
};

export const checkTurn = async (worktree: string, root: string, stored: Record<string, unknown>): Promise<CheckRecord | null> => {
  const integration = objectOf(stored.integration);
  if (stored.verification && integration?.outcome === "repair" && integration.tree === treeHash(root))
    return { joined: true, tree: integration.tree, n: listOf(stored, "checks").length + 1, outcome: "failed", exit_code: 1,
      log_tail: "Fix the implementation. Preserve verified expectations. " + JSON.stringify(integration.files) };
  const command = checkCommandOf(worktree);
  if (command === null) {
    if (stored.verification && failedCheckOf(stored)?.joined && integration?.passed && integration.tree === treeHash(root))
      return { joined: true, tree: integration.tree, n: listOf(stored, "checks").length + 1, outcome: "passed", exit_code: 0, log_tail: "" };
    return null;
  }
  const tree = treeHash(root);
  if (passedCheckFor(lastOf(stored, "checks"), tree)) return null;
  return runCheck(command, worktree, tree, listOf(stored, "checks").length + 1);
};

export const checkFailure = (worktree: string, { n, exit_code }: CheckRecord, canResume = false): Problem => {
  const how = exit_code === null ? "did not end with an exit code" : `exited ${exit_code}`;
  const detail = `${CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit. See last_check.log_tail in the summary for check ${n}.`;
  const next = canResume ? resumeWith(worktree) : recoverWith(worktree, "continue", "summary の last_check.log_tail を人に示す。検査可能になり再試行に合意した場合だけ続行する。");
  return { reason: "check-failed", detail, next };
};
