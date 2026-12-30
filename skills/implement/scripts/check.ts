import { spawnSync } from "node:child_process";
import { fullCheckEnv } from "./rein.ts";
import { mkdtempDisposableSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { StageTiming } from "./timing.ts";
import {
  checkDetailsOf,
  CHECK_SCRIPT,
  developmentScript,
  objectOf,
  nonEmpty,
} from "../../_lib/repository.ts";
import { git, readJson, treeMatches } from "../../_lib/gate.ts";
import { type DevelopmentGate, logTailOf, runInGroup } from "./processes.ts";
import {
  integrationOutcome,
  lastOf,
  listOf,
  type Prepared,
} from "./launch/state.ts";
import {
  type Problem,
  failedCheckStep,
  unverifiedCheck,
} from "./launch/recovery.ts";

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
  scripts?: string[];
  results?: Record<string, number | null>;
  n: number;
  outcome: "passed" | "failed";
  exit_code: number | null;
  log_tail: string;
};

export const passedCheckText = (names = [CHECK_SCRIPT]) =>
  "launch.ts: " +
  names.map((name) => "`" + name + "`").join(", ") +
  " passed for the reviewed tree (exit code 0).";

export const checkCommandOf = (worktree: string, scripts?: string[]) =>
  checkDetailsOf(worktree, undefined, scripts).command;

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
  scripts?: string[],
): boolean =>
  check !== null &&
  check.tree === tree &&
  hasIsolation(check) &&
  passed(check) &&
  isDeepStrictEqual(check.scripts, scripts) &&
  (!scripts || scripts.every((name) => objectOf(check.results)?.[name] === 0));

export function checkForTree(
  { gate, stored, launch }: Prepared,
  tree: string,
  stage: "review" | "final",
  committed: boolean,
): string[] | Problem | null {
  const last = lastOf(stored, "checks");
  const verified = passedCheckFor(last, tree, launch.required_scripts);
  if (committed && verified) return null;
  const command = checkCommandOf(gate.root, launch.required_scripts);
  if (command) return command;
  if (
    verified ||
    launch.required_scripts ||
    launch.check_required ||
    (stage === "final" &&
      (last?.outcome === "failed" ||
        (last && passed(last) && !hasIsolation(last)))) ||
    checkDetailsOf(gate.root, launch.base).command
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

export function checkRecoveryOf(stored: Record<string, unknown>) {
  const failed = failedCheckOf(stored);
  const recheck =
    failed &&
    !failed.joined &&
    (failed.timed_out ||
      listOf(stored, "checks").some((entry) =>
        passedCheckFor(objectOf(entry), failed.tree, failed.scripts),
      ));
  return { failed, recheck: recheck ? failed : null };
}

type CheckInput = {
  root: string;
  tree: string;
  n: number;
  command: string[];
  timing: StageTiming;
  scripts?: string[];
};

const checkIdentity = ({ n, tree }: CheckInput) => ({
  n,
  tree,
  at: new Date().toISOString(),
});

function runScripts([file, tree, runner, ...names]: string[]) {
  const results: Record<string, number> = {};
  for (const name of names) {
    const code =
      spawnSync(runner, ["run", name], {
        stdio: ["ignore", "inherit", "inherit"],
      }).status ?? 1;
    if (code === 0 && !treeMatches(process.cwd(), tree)) {
      console.error("The working tree changed during " + name);
      process.exit(1);
    }
    results[name] = code;
    writeFileSync(file, JSON.stringify(results));
    if (code !== 0) process.exit(code);
  }
}

if (import.meta.main) runScripts(process.argv.slice(2));

async function runCheck(
  input: CheckInput,
  development?: DevelopmentGate,
  prefix: string[] = [],
): Promise<CheckRecord> {
  const run = (args: string[]) =>
    execute(input, [...prefix, ...args], development);
  if (!input.scripts) return run(input.command);
  const names = input.scripts;
  using dir = mkdtempDisposableSync(join(tmpdir(), "tack-checks-"));
  const file = join(dir.path, "results.json");
  const record = await run([
    process.execPath,
    import.meta.filename,
    file,
    input.tree,
    input.command[0],
    ...names,
  ]);
  const report = objectOf(readJson(file));
  const results = Object.fromEntries(
    names.map((name) => [
      name,
      typeof report?.[name] === "number" ? report[name] : null,
    ]),
  );
  const failed = names.find((name) => results[name] !== 0);
  if (failed && passed(record))
    return {
      ...record,
      outcome: "failed",
      exit_code: null,
      log_tail: "Missing check result",
      results,
    };
  return { ...record, results, ...(failed && { script: failed }) };
}

async function execute(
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
  const { root, tree, timing } = input;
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
    {
      passed: allowed,
      signal,
      prepared,
      released: () => timing.start("isolated-check"),
    },
    [process.execPath, verify, snapshot, "--wait-for-development"],
  );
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
    scripts: stored.required_scripts ? command.slice(2) : undefined,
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
  return { ...input, result, controller };
}

export type Isolation = ReturnType<typeof startIsolation>;

async function finalCheck(
  input: CheckInput,
  isolation?: Isolation,
): Promise<CheckRecord> {
  const { root, tree, timing, command } = input;
  const script = developmentScript(readJson(join(root, "package.json")));
  const checking = timing.run(
    "development-check",
    () =>
      script ? execute(input, [command[0], "run", script]) : runCheck(input),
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
  const checked: CheckRecord = passed(development)
    ? { ...isolated, isolated: passed(isolated), development }
    : { ...development, script: development.script ?? script ?? command[2] };
  if (input.scripts) checked.scripts = input.scripts;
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
  const input = isolation ?? checkInput(prepared, tree, command);
  return input.timing.run(
    "final-check",
    () => finalCheck(input, isolation),
    passed,
  );
}

export const checkFailure = (worktree: string, failure: Failure): Problem => {
  if (failure.joined)
    return failedCheckStep(
      worktree,
      `Integration failed in ${worktree} (integration.defects).`,
      false,
    );
  const { n, exit_code } = failure;
  const how =
    exit_code === null
      ? "did not end with an exit code"
      : `exited ${exit_code}`;
  return failedCheckStep(
    worktree,
    `${failure.script ?? CHECK_SCRIPT} ${how} in ${worktree}, so launch.ts did not commit (check ${n}, last_check.log_tail).`,
    false,
  );
};
