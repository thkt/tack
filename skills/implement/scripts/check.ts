import { join } from "node:path";
import { StageTiming } from "./stage-timing.ts";
import { checkDetailsOf, CHECK_SCRIPT } from "../../_lib/repository.ts";
import { git, treeMatches } from "../../_lib/gate_record.ts";
import {
  type DevelopmentGate,
  logTailOf,
  runInGroup,
} from "./command-group.ts";
import {
  integrationOutcome,
  objectOf,
  lastOf,
  listOf,
  nonEmpty,
  type Prepared,
  type Problem,
  failedCheckStep,
  unverifiedCheck,
} from "./launch-state.ts";

const CHECK_TIMEOUT_MS = 600_000;

type CheckRecord = {
  tree: string;
  at: string;
  action?: string;
  timed_out?: true;
  changed?: true;
  isolated?: boolean;
  development?: CheckRecord;
  joined?: false;
  n: number;
  outcome: "passed" | "failed";
  exit_code: number | null;
  log_tail: string;
};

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
      ? "The last check says passed without a numeric exit code of 0."
      : "Cannot determine the last check outcome.";
  return unverifiedCheck(detail);
};

const hasIsolation = (check: Record<string, unknown>) =>
  nonEmpty(check.tree) && !check.joined && check.isolated === true;

export const passedCheckFor = (
  check: Record<string, unknown> | null,
  tree: unknown,
): boolean =>
  check !== null && check.tree === tree && hasIsolation(check) && passed(check);

export const needsIsolation = (check: Record<string, unknown> | null) =>
  check !== null && passed(check) && !hasIsolation(check);

type Failure =
  CheckRecord | { joined: true; action: unknown; evidence: () => string };

function repairEvidence(integration: Record<string, unknown>) {
  if (nonEmpty(integration.staticFailure)) return integration.staticFailure;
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
): Failure | null => {
  const integration = objectOf(stored.integration);
  if (
    stored.verification &&
    integration &&
    integrationOutcome(integration) === "repair" &&
    integration.generation === stored.agreement_generation &&
    integration.seal === objectOf(stored.verification)?.seal
  )
    return {
      joined: true,
      action: integration.action,
      evidence() {
        return (
          "Fix the implementation. Preserve verified expectations. " +
          repairEvidence(integration)
        );
      },
    };
  const last = lastOf(stored, "checks");
  return last?.outcome === "failed" && !last.joined
    ? (last as CheckRecord)
    : null;
};

type CheckInput = {
  root: string;
  tree: string;
  n: number;
  command: string[];
  timing: StageTiming;
};

const checkIdentity = ({ n, tree }: CheckInput) => ({
  n,
  tree,
  at: new Date().toISOString(),
});

async function runCheck(
  input: CheckInput,
  command: string[],
  development?: DevelopmentGate,
): Promise<CheckRecord> {
  const ran = await runInGroup(
    command,
    input.root,
    CHECK_TIMEOUT_MS,
    development
      ? {
          development,
          supervisor: true,
          env: { ...process.env, REIN_FULL: "1", REIN_BASE: "HEAD" },
        }
      : {},
  );
  const record = checkIdentity(input);
  if ("error" in ran)
    return {
      ...record,
      outcome: "failed",
      exit_code: null,
      log_tail: `${command.join(" ")} could not start: ${ran.error}`,
    };
  const exit_code = ran.timedOut ? null : ran.code;
  const ended = ran.timedOut
    ? `\nlaunch.ts ended ${command.join(" ")} at its ${CHECK_TIMEOUT_MS} ms limit.`
    : "";
  return {
    ...record,
    outcome: exit_code === 0 ? "passed" : "failed",
    exit_code,
    ...(ran.timedOut && { timed_out: true }),
    log_tail: logTailOf(ran.output + ended),
  };
}

const verify = join(import.meta.dirname, "../../../bin/tack-verify.ts");

async function isolatedCheck(
  input: CheckInput,
  checking: Promise<CheckRecord>,
): Promise<CheckRecord> {
  const { root, tree, command, timing } = input;
  const prepared = timing.start("isolated-prepare");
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
    root,
    undefined,
    "Isolated verification\n",
  );
  if (!snapshot) {
    prepared("failed");
    return {
      ...checkIdentity(input),
      outcome: "failed",
      exit_code: null,
      log_tail: "Cannot create verification snapshot.",
    };
  }
  return runCheck(
    input,
    [process.execPath, verify, snapshot, "--wait-for-development", ...command],
    {
      passed: checking.then(passed, () => false),
      prepared,
      released: () => timing.start("isolated-check"),
    },
  );
}

function finalResult(
  development: CheckRecord,
  isolated: CheckRecord,
): CheckRecord {
  if (!passed(development)) return development;
  return {
    ...isolated,
    isolated: passed(isolated),
    development,
  };
}

async function finalCheck(input: CheckInput): Promise<CheckRecord> {
  const { root, tree, timing, command } = input;
  const checking = timing.run(
    "development-check",
    () => runCheck(input, command),
    passed,
  );
  const [development, isolated] = await Promise.all([
    checking,
    isolatedCheck(input, checking),
  ]);
  const checked = finalResult(development, isolated);
  if (treeMatches(root, tree)) return checked;
  return {
    ...checked,
    outcome: "failed",
    changed: true,
    log_tail: logTailOf(
      checked.log_tail +
        "\nThe working tree changed during the check; its result cannot authorize a commit or review.",
    ),
  };
}

export async function checkTurn(
  { gate, stored }: Pick<Prepared, "gate" | "stored">,
  tree: string,
): Promise<CheckRecord | null> {
  if (passedCheckFor(lastOf(stored, "checks"), tree)) return null;
  const command = checkCommandOf(gate.root);
  if (!command) return null;
  const timing = new StageTiming(gate.dir);
  const n = listOf(stored, "checks").length + 1;
  return timing.run(
    "final-check",
    () => finalCheck({ root: gate.root, tree, command, n, timing }),
    passed,
  );
}

export const checkFailure = (
  worktree: string,
  failure: Failure,
  canResume = false,
): Problem => {
  if (failure.joined)
    return failedCheckStep(
      worktree,
      `Joined tests failed in ${worktree} (integration.files, integration.measurements).`,
      canResume,
    );
  const { n, exit_code } = failure;
  const how =
    exit_code === null
      ? "did not end with an exit code"
      : `exited ${exit_code}`;
  return failedCheckStep(
    worktree,
    `${CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit (check ${n}, last_check.log_tail).`,
    canResume,
  );
};
