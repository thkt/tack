/// <reference types="node" />
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson, treeHash } from "../../../hooks/_lib/gate_record.ts";
import { logTailOf, runInGroup } from "./capture.ts";
import { listOf, objectOf, type Problem } from "./launch-state.ts";

const CHECK_SCRIPT = "check:feedback";
const CHECK_TIMEOUT_MS = 600_000;

const RUNNER_BY_LOCKFILE: [string, string][] = [
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];

export type CheckRecord = Record<string, unknown> & { n: number; outcome: string; exit_code: number | null; log_tail: string };

export const checkCommandOf = (worktree: string): string[] | null => {
  const scripts = objectOf(objectOf(readJson(join(worktree, "package.json")))?.scripts);
  if (typeof scripts?.[CHECK_SCRIPT] !== "string") return null;
  const found = RUNNER_BY_LOCKFILE.find(([lockfile]) => existsSync(join(worktree, lockfile)));
  return found === undefined ? null : [found[1], "run", CHECK_SCRIPT];
};

const lastCheckOf = (stored: Record<string, unknown>): Record<string, unknown> | null => {
  const checks = listOf(stored, "checks");
  return objectOf(checks[checks.length - 1]);
};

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
  const last = lastCheckOf(stored);
  if (tree !== null && last?.outcome === "passed" && last.tree === tree) return null;
  return runCheck(command, worktree, tree, listOf(stored, "checks").length + 1);
};

export const checkFailure = (worktree: string, { n, exit_code }: CheckRecord): Problem => {
  const how = exit_code === null ? "did not end with an exit code" : `exited ${exit_code}`;
  const detail = `${CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit. The end of its output is the log_tail of check ${n} in launch.json.`;
  return { reason: "check-failed", detail };
};
