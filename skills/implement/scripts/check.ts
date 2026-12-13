/// <reference types="node" />
import { join } from "node:path";
import { git, readJson, treeHash } from "../../_lib/gate_record.ts";
import { logTailOf, runInGroup } from "./capture.ts";
import { recoverWith, resumeWith, listOf, nonEmpty, objectOf, parseObject, type Problem, runnerOf } from "./launch-state.ts";

const CHECK_SCRIPT = "check:feedback";
const CHECK_TIMEOUT_MS = 600_000;

export type CheckRecord = Record<string, unknown> & { n: number; outcome: string; exit_code: number | null; log_tail: string };

export const checkCommandOf = (worktree: string, base?: { sha: string; files: string[] }): string[] | null => {
  const runner = runnerOf(worktree, base?.files);
  if (!runner) return null;
  const manifest = base
    ? parseObject(git(["show", `${base.sha}:package.json`], worktree) ?? "")
    : objectOf(readJson(join(worktree, "package.json")));
  return typeof objectOf(manifest?.scripts)?.[CHECK_SCRIPT] === "string" ? [runner.file, "run", CHECK_SCRIPT] : null;
};

export const lastCheckOf = (stored: Record<string, unknown>): Record<string, unknown> | null => {
  const checks = listOf(stored, "checks");
  return objectOf(checks[checks.length - 1]);
};

export const passedCheckFor = (check: Record<string, unknown> | null, tree: unknown): boolean =>
  nonEmpty(tree) && check?.tree === tree && check.outcome === "passed" && check.exit_code === 0;

export const failedCheckOf = (stored: Record<string, unknown>): CheckRecord | null => {
  const last = lastCheckOf(stored);
  return last?.outcome === "failed" ? (last as CheckRecord) : null;
};

const runCheck = async (command: string[], worktree: string, tree: string | null, n: number): Promise<CheckRecord> => {
  const ran = await runInGroup(command, worktree, CHECK_TIMEOUT_MS);
  const at = new Date().toISOString();
  if ("error" in ran) return { n, tree, outcome: "failed", exit_code: null, log_tail: `${command.join(" ")} could not start: ${ran.error}`, at };
  const ended = ran.timedOut ? `\nlaunch.ts ended ${command.join(" ")} at its ${CHECK_TIMEOUT_MS} ms limit.` : "";
  const exitCode = ran.timedOut ? null : ran.code;
  const outcome = exitCode === 0 ? "passed" : "failed";
  return { n, tree, outcome, exit_code: exitCode, log_tail: logTailOf(`${ran.text}${ended}`), at };
};

export const checkTurn = async (worktree: string, root: string, stored: Record<string, unknown>): Promise<CheckRecord | null> => {
  const command = checkCommandOf(worktree);
  if (command === null) return null;
  const tree = treeHash(root);
  if (passedCheckFor(lastCheckOf(stored), tree)) return null;
  return runCheck(command, worktree, tree, listOf(stored, "checks").length + 1);
};

export const checkFailure = (worktree: string, { n, exit_code }: CheckRecord, canResume = false): Problem => {
  const how = exit_code === null ? "did not end with an exit code" : `exited ${exit_code}`;
  const detail = `${CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit. See last_check.log_tail in the summary for check ${n}.`;
  const next = canResume ? resumeWith(worktree) : recoverWith(worktree, "continue", "summary の last_check.log_tail を人に示す。検査可能になり再試行に合意した場合だけ続行する。");
  return { reason: "check-failed", detail, next };
};
