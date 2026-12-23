/// <reference types="node" />
import { join } from "node:path";
import { countReuse, StageTiming } from "./stage-timing.ts";
import { checkDetailsOf, CHECK_SCRIPT } from "../../_lib/repository.ts";
import { fileURLToPath } from "node:url";
import { git, treeHash } from "../../_lib/gate_record.ts";
import {
  type DevelopmentGate,
  logTailOf,
  runInGroup,
} from "./command-group.ts";
import {
  recoverWith,
  resumeWith,
  objectOf,
  lastOf,
  listOf,
  nonEmpty,
  type Problem,
} from "./launch-state.ts";

const CHECK_TIMEOUT_MS = 600_000;

interface CheckRecord extends Record<string, unknown> {
  n: number;
  outcome: string;
  exit_code: number | null;
  log_tail: string;
}

export const PASSED_CHECK = `launch.ts: \`${CHECK_SCRIPT}\` passed for the reviewed tree (exit code 0).`;

export const checkCommandOf = (worktree: string): string[] | null =>
  checkDetailsOf(worktree).command;

const passed = (check: Record<string, unknown> | null): boolean =>
  check?.outcome === "passed" && check.exit_code === 0;

export const checkRecordProblem = (
  stored: Record<string, unknown>,
): Problem | null => {
  const { checks } = stored;
  if (checks === undefined || (Array.isArray(checks) && checks.length === 0))
    return null;
  const last = lastOf(stored, "checks");
  if (last?.outcome === "failed" || passed(last)) return null;
  const detail =
    last?.outcome === "passed"
      ? "The last check says passed without a numeric exit code of 0. Inspect launch.json before resuming."
      : "Cannot determine the last check outcome. Inspect launch.json before resuming.";
  return { reason: "check-unverified", detail };
};

export const passedCheckFor = (
  check: Record<string, unknown> | null,
  tree: unknown,
): boolean =>
  nonEmpty(tree) &&
  check?.tree === tree &&
  !check.joined &&
  check.isolated === true &&
  passed(check);

export const legacyPass = (stored: Record<string, unknown>) => {
  const check = lastOf(stored, "checks");
  return check &&
    passed(check) &&
    !check.joined &&
    nonEmpty(check.tree) &&
    !("isolated" in check || "development" in check || "stage" in check)
    ? check.tree
    : null;
};

function repairEvidence(integration: Record<string, unknown>) {
  const { measurements, dir } = integration;
  const archive = join(String(dir), ".git");
  const failed = listOf(integration, "files").filter(
    (file) => objectOf(file)?.code !== 0,
  );
  const text = JSON.stringify({
    files: failed,
    measurements,
    originals: join(archive, "runs.json"),
  });
  if (text.length <= 8000) return text;
  return JSON.stringify({
    omitted:
      "Read files and measurements in integration.json and full output by path in runs.json",
    archive,
    failedFiles: failed.length,
    firstFailures: failed
      .slice(0, 5)
      .map((file) => String(objectOf(file)?.path).slice(0, 200)),
    measurements: JSON.stringify(measurements ?? []).slice(0, 800),
  });
}

export const failedCheckOf = (
  stored: Record<string, unknown>,
): CheckRecord | null => {
  const last = lastOf(stored, "checks");
  const integration = objectOf(stored.integration);
  if (
    stored.verification &&
    integration?.outcome === "repair" &&
    integration.generation === stored.agreement_generation &&
    integration.seal === objectOf(stored.verification)?.seal
  )
    return {
      joined: true,
      tree: integration.tree,
      action: integration.action,
      n: 0,
      outcome: "failed",
      exit_code: 1,
      log_tail:
        "Fix the implementation. Preserve verified expectations. " +
        repairEvidence(integration),
    };
  return last?.outcome === "failed" && !last.joined
    ? (last as CheckRecord)
    : null;
};

const runCheck = async (
  command: string[],
  worktree: string,
  tree: string | null,
  n: number,
  development?: DevelopmentGate,
): Promise<CheckRecord> => {
  const ran = await runInGroup(
    command,
    worktree,
    CHECK_TIMEOUT_MS,
    development
      ? {
          development,
          supervisor: true,
          env: { ...process.env, REIN_FULL: "1", REIN_BASE: "HEAD" },
        }
      : {},
  );
  const at = new Date().toISOString();
  if ("error" in ran)
    return {
      n,
      tree,
      outcome: "failed",
      exit_code: null,
      log_tail: `${command.join(" ")} could not start: ${ran.error}`,
      at,
    };
  const ended = ran.timedOut
    ? `\nlaunch.ts ended ${command.join(" ")} at its ${CHECK_TIMEOUT_MS} ms limit.`
    : "";
  const exitCode = ran.timedOut ? null : ran.code;
  const outcome = exitCode === 0 ? "passed" : "failed";
  return {
    n,
    tree,
    outcome,
    ...(ran.timedOut && { timed_out: true }),
    exit_code: exitCode,
    log_tail: logTailOf(`${ran.output}${ended}`),
    at,
  };
};

export const checkTurn = async (
  worktree: string,
  root: string,
  stored: Record<string, unknown>,
  force = false,
  timingDir?: string,
  startTree?: string,
): Promise<CheckRecord | null> => {
  const command = checkCommandOf(worktree);
  if (command === null) return null;
  const tree = startTree ?? treeHash(root);
  if (!force && passedCheckFor(lastOf(stored, "checks"), tree)) {
    countReuse("check_reused");
    return null;
  }
  const timing = timingDir ? new StageTiming(timingDir) : null;
  const n = listOf(stored, "checks").length + 1;
  const run = async (): Promise<CheckRecord> => {
    const execute = () => runCheck(command, worktree, tree, n);
    const checking = timing
      ? timing.run("development-check", execute, passed)
      : execute();
    const prepare = async (tree: string) => {
      const prepared = timing?.start("isolated-prepare");
      let finish: ReturnType<StageTiming["start"]> | undefined;
      const snapshot = git(
        [
          "-c",
          "user.name=Tack",
          "-c",
          "user.email=tack@localhost",
          "commit-tree",
          tree,
          "-p",
          "HEAD",
        ],
        worktree,
        undefined,
        "Isolated verification\n",
      );
      const verify = fileURLToPath(
        new URL("../../../bin/tack-verify.ts", import.meta.url),
      );
      if (!snapshot) {
        prepared?.("failed");
        return null;
      }
      let released = false;
      const result = await runCheck(
        [
          process.execPath,
          verify,
          snapshot,
          "--wait-for-development",
          ...command,
        ],
        worktree,
        tree,
        n,
        {
          passed: checking.then(passed, () => false),
          prepared: () => prepared?.("passed"),
          released: () => {
            released = true;
            finish = timing?.start("isolated-check");
          },
        },
      );
      if (!released) prepared?.("failed");
      finish?.(passed(result) ? "passed" : "failed");
      if (!released && passed(result))
        return {
          ...result,
          outcome: "failed",
          exit_code: null,
          log_tail: "Missing isolated verification.",
        };
      return result;
    };
    const [development, isolated] = await Promise.all([
      checking,
      tree ? prepare(tree) : null,
    ]);
    let checked = development;
    if (passed(development) && tree) {
      checked = {
        ...(isolated ?? {
          ...development,
          outcome: "failed",
          exit_code: null,
          log_tail: "Cannot create verification snapshot.",
        }),
        isolated: passed(isolated),
        development,
        stage: "isolated",
      };
    }
    return tree && treeHash(root) === tree
      ? checked
      : {
          ...checked,
          outcome: "failed",
          changed: true,
          log_tail: logTailOf(
            checked.log_tail +
              "\nThe working tree changed during the check; its result cannot authorize a commit or review.",
          ),
        };
  };
  return timing
    ? timing.run("final-check", run, (value) => value.outcome === "passed")
    : run();
};

export const checkFailure = (
  worktree: string,
  { n, exit_code, joined }: CheckRecord,
  canResume = false,
): Problem => {
  const how =
    exit_code === null
      ? "did not end with an exit code"
      : `exited ${exit_code}`;
  const detail = joined
    ? `Joined tests failed in ${worktree}. See integration.files and integration.measurements in launch.json.`
    : `${CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit. See last_check.log_tail in the summary for check ${n}.`;
  const next = canResume
    ? resumeWith(worktree)
    : recoverWith(
        worktree,
        "continue",
        "summary の last_check.log_tail を人に示す。検査可能になり再試行に合意した場合だけ続行する。",
      );
  return { reason: "check-failed", detail, next };
};
