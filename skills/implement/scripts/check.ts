import { fullCheckEnv } from "./rein.ts";
import { join } from "node:path";
import { StageTiming } from "./stage-timing.ts";
import { checkDetailsOf, CHECK_SCRIPT } from "../../_lib/repository.ts";
import { git, readJson, treeMatches } from "../../_lib/gate_record.ts";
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
  script?: string;
  n: number;
  outcome: "passed" | "failed";
  exit_code: number | null;
  log_tail: string;
};

export const PASSED_CHECK = `launch.ts: \`${CHECK_SCRIPT}\` passed for the reviewed tree (exit code 0).`;

export const checkCommandOf = (
  worktree: string,
  base?: string,
): string[] | null => checkDetailsOf(worktree, base).command;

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

export function checkForTree(
  { gate, stored, launch }: Prepared,
  tree: string,
  stage: "review" | "final",
): string[] | Problem | null {
  const last = lastOf(stored, "checks");
  if (passedCheckFor(last, tree)) return null;
  const command = checkCommandOf(gate.root);
  if (command) return command;
  if (
    launch.check_required ||
    (stage === "final" &&
      (last?.outcome === "failed" ||
        (last && passed(last) && !hasIsolation(last)))) ||
    checkCommandOf(gate.root, launch.base)
  )
    return unverifiedCheck("No passing local check for the reviewed tree.");
  return null;
}

type Failure =
  CheckRecord | { joined: true; action: unknown; evidence: () => string };

function repairEvidence(integration: Record<string, unknown>) {
  if (nonEmpty(integration.staticFailure)) return integration.staticFailure;
  return JSON.stringify({ confirmedDefects: integration.defects });
}

export const failedCheckOf = (
  stored: Record<string, unknown>,
): Failure | null => {
  const integration = objectOf(stored.integration);
  if (
    stored.verification &&
    integration &&
    integrationOutcome(integration) === "repair" &&
    (nonEmpty(integration.staticFailure) ||
      (integration.auditComplete === true &&
        Array.isArray(integration.defects) &&
        integration.defects.length > 0 &&
        integration.defects.every(nonEmpty))) &&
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
  if (
    last?.n &&
    [lastOf(stored, "continues"), lastOf(stored, "rereads")].some(
      (turn) => turn?.retry_check === last.n,
    )
  )
    return null;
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
          env: fullCheckEnv(),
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
  allowed: Promise<boolean>,
  signal?: AbortSignal,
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
      passed: allowed,
      signal,
      prepared,
      released: () => timing.start("isolated-check"),
    },
  );
}

function finalResult(
  development: CheckRecord,
  isolated: CheckRecord,
  script: string,
): CheckRecord {
  if (!passed(development)) return { ...development, script };
  return {
    ...isolated,
    isolated: passed(isolated),
    development,
  };
}

function checkInput(
  { gate, stored }: Pick<Prepared, "gate" | "stored">,
  tree: string,
  command: string[],
): CheckInput {
  return {
    root: gate.root,
    tree,
    command,
    n: listOf(stored, "checks").length + 1,
    timing: new StageTiming(gate.dir),
  };
}

export function startIsolation(
  prepared: Prepared,
  tree: string,
  command: string[],
) {
  const input = checkInput(prepared, tree, command);
  const controller = new AbortController();
  const result = isolatedCheck(
    input,
    Promise.resolve(true),
    controller.signal,
  ).catch((error): CheckRecord => ({
    ...checkIdentity(input),
    outcome: "failed",
    exit_code: null,
    log_tail: String(error),
  }));
  return { tree, command, n: input.n, result, controller };
}

export type Isolation = ReturnType<typeof startIsolation>;

async function finalCheck(
  input: CheckInput,
  isolation?: Isolation,
): Promise<CheckRecord> {
  const { root, tree, timing, command } = input;
  const manifest = objectOf(readJson(join(root, "package.json")));
  const script = nonEmpty(objectOf(manifest?.scripts)?.["check:development"])
    ? "check:development"
    : CHECK_SCRIPT;
  const checking = timing.run(
    "development-check",
    () => runCheck(input, [command[0], "run", script]),
    passed,
  );
  const isolatedResult =
    isolation?.result ??
    isolatedCheck(
      input,
      checking.then(passed, () => false),
    );
  const development = await checking;
  if (!passed(development)) isolation?.controller.abort();
  const isolated = await isolatedResult;
  const checked = finalResult(development, isolated, script);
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
  prepared: Pick<Prepared, "gate" | "stored">,
  tree: string,
  command: string[],
  isolation?: Isolation,
): Promise<CheckRecord> {
  const input = checkInput(prepared, tree, command);
  return input.timing.run(
    "final-check",
    () => finalCheck(input, isolation),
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
      `Integration failed in ${worktree} (integration.defects).`,
      canResume,
    );
  const { n, exit_code } = failure;
  const how =
    exit_code === null
      ? "did not end with an exit code"
      : `exited ${exit_code}`;
  return failedCheckStep(
    worktree,
    `${failure.script ?? CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit (check ${n}, last_check.log_tail).`,
    canResume,
  );
};
