import { exactRoot, workspaceOf, sourceOf } from "./launch/workspace.ts";
import { timeWorkflow } from "./timing.ts";
import { warningOf } from "./usage.ts";
import {
  existsSync,
  readFileSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import {
  type GateLocation,
  gateLocation,
  treeMatches,
  git,
  LAUNCH_FILE,
} from "../../_lib/gate.ts";
import { endAll } from "./child/session.ts";
import { type HolderStop, hold, setHolding } from "./launch/lock.ts";
import {
  runShown,
  exitOf,
  fetchSubmodules,
  installDependencies,
} from "./launch/setup.ts";
import {
  objectOf,
  parseObject,
  nonEmpty,
  fetchBase,
  checkDetailsOf,
  remoteRepository,
  runnerOf,
} from "../../_lib/repository.ts";
import { digestOf, repositoryTargetOf, openIssueOf } from "./launch/issue.ts";
import {
  gateAt,
  isDigest,
  type Launch,
  type Restrictions,
  validScripts,
  msFromEnv,
  preparedAt,
  type WorktreeCall,
  confirmation,
  writeLaunch,
} from "./launch/state.ts";
import { isProvider } from "./child/provider.ts";
import {
  unverifiedCheck,
  type Result,
  guide,
  resumeWith,
  type Recovery,
  retryRead,
  type Problem,
  stopped,
  mismatch,
} from "./launch/recovery.ts";
import { endCommands } from "./processes.ts";
import { requirementsOf } from "../../_lib/issue.ts";
import { decide, restoreReviews } from "./review/decisions.ts";
import { recordProblem } from "./review/history.ts";
import { implement } from "./implement.ts";
import { inspect, runFields } from "./inspect.ts";
import { repair } from "./rounds.ts";
import { agree, type AgreementInput } from "./agreement.ts";
import {
  publicationTarget,
  publishable,
  publishFactsOf,
  recordedProblem,
  selectedPullOf,
} from "./publish/pulls.ts";
import { body } from "./publish/body.ts";
import { publish, published } from "./publish/publish.ts";
import { verifyPublication } from "./publish/checks.ts";
import { cleanupOnExit, sweepTempDirs } from "../../_lib/sweep-temp-dirs.ts";

type Flags = Record<string, string>;

const readFlags = (
  argv: string[],
  allowed: readonly string[],
  switches: readonly string[],
): Flags | null => {
  const flags: Flags = {};
  const args = argv.values();
  for (const name of args) {
    if (Object.hasOwn(flags, name)) return null;
    if (switches.includes(name)) {
      flags[name] = "";
      continue;
    }
    const { value } = args.next();
    if (!allowed.includes(name) || !value || value.startsWith("--"))
      return null;
    flags[name] = value;
  }
  return flags;
};

const LIMITS = ["--no-publish", "--require-check"];
const verificationOptions = [
  ["check_required", "--require-check"],
  ["capture_required", "--capture"],
] as const;
function restrictionsOf(
  flags: Record<string, string>,
  requirements?: Result,
): Restrictions {
  const limits: Restrictions = {};
  if (validScripts(requirements?.required_scripts))
    limits.required_scripts = requirements.required_scripts;
  if ("--no-publish" in flags) limits.no_publish = true;
  if ("--allow-publish" in flags) limits.no_publish = false;
  for (const [key, flag] of verificationOptions)
    if (flag in flags || requirements?.[key]) limits[key] = true;
  return limits;
}

interface Plan {
  repo: string;
  issue: number;
  base: string;
  body: string;
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareStop = (issue: number, problem: Problem): Result =>
  stopped("prepare", problem, { issue });

type Agreement = {
  plan: Result & AgreementInput;
  ready: Plan;
};

const keepWorktree = guide("ask", "preserve-worktree");

const createWorktree = (
  { repo, issue, repository, branch, worktree, base }: Plan,
  restrictions: Restrictions,
): Result | null => {
  const inspectExisting = guide("start", "existing-worktree", [
    "start",
    `https://github.com/${repository}/issues/${issue}`,
    "--repo",
    repo,
    ...(restrictions.no_publish ? ["--no-publish"] : []),
  ]);
  if (
    git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo) !==
    null
  ) {
    return prepareStop(issue, {
      reason: "branch-exists",
      next: inspectExisting,
      detail: `The branch ${branch} already exists in ${repo}.`,
    });
  }
  if (existsSync(worktree))
    return prepareStop(issue, {
      reason: "worktree-exists",
      next: inspectExisting,
      detail: `${worktree} already exists.`,
    });
  const added = runShown(
    "git",
    ["-C", repo, "worktree", "add", "-b", branch, worktree, base],
    repo,
  );
  if (added.status === 0 && git(["rev-parse", "HEAD"], worktree) === base)
    return null;
  return prepareStop(issue, {
    reason: "worktree-failed",
    next: keepWorktree,
    detail: `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.`,
  });
};

export const prepareWorktree = (
  plan: Plan,
  restrictions: Restrictions = {},
): Result => {
  sweepTempDirs();
  const failure = createWorktree(plan, restrictions);
  if (failure) return failure;
  const { issue, repository, baseBranch, base, branch, worktree, issueDigest } =
    plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null)
    return prepareStop(issue, {
      reason: "submodule-failed",
      next: keepWorktree,
      detail: `${submoduleFailure}. ${kept}`,
    });
  const runner = runnerOf(worktree);
  const installFailure = installDependencies(worktree, runner);
  if (installFailure !== null || (runner && !treeMatches(worktree, base)))
    return prepareStop(issue, {
      reason: "install-failed",
      next: keepWorktree,
      detail: `${installFailure ?? "Cannot confirm a clean worktree after installation. Check git status and fix generated-file exclusions on the default branch if needed"}. ${kept} Confirm cleanup before removing either and restarting with start.`,
    });
  const gate = gateLocation(worktree);
  if (gate === null)
    return prepareStop(issue, {
      reason: "worktree-failed",
      next: keepWorktree,
      detail: `git could not locate the record directory of ${worktree}. ${kept}`,
    });
  mkdirSync(gate.dir, { recursive: true });
  const launch: Launch = {
    ...restrictions,
    issue,
    repository,
    branch,
    base,
    base_branch: baseBranch,
    issue_digest: issueDigest,
  };
  writeLaunch(join(gate.dir, LAUNCH_FILE), {
    ...launch,
    verification: { body: plan.body, base },
  });
  return {
    action: "prepare",
    ok: true,
    issue,
    branch,
    worktree,
    base,
    ...(restrictions.capture_required
      ? { capture_script: join(gate.dir, "capture.ts") }
      : {}),
  };
};

const recovery: Record<
  Recovery,
  (call: WorktreeCall) => Result | Promise<Result>
> = {
  fresh: (call) => implement({ ...call, fresh: true }),
  repair,
  async continue(call) {
    const { continueWork } = await import("./workflow.ts");
    const input = process.stdin.isTTY ? "" : readFileSync(0, "utf8").trim();
    if (!input) return continueWork(call);
    const { commit, tree, reason } = parseObject(input) ?? {};
    if (tree !== undefined)
      return commit === undefined && nonEmpty(tree) && nonEmpty(reason)
        ? continueWork(call, { tree, reason })
        : mismatch();
    if (!nonEmpty(reason) || !nonEmpty(commit)) return mismatch();
    const facts = publishFactsOf(call.worktree, "repair");
    if ("reason" in facts) return stopped("continue", facts);
    const { last, head } = facts;
    if (!last || last.commit !== head || head !== commit) return mismatch();
    const live = selectedPullOf(facts.prepared, last.number);
    const problem = recordedProblem(facts, last, live);
    if (problem) return stopped("continue", problem);
    return continueWork(call, { reason });
  },
  published,
};

const USAGE =
  "usage: launch.ts start <issue> [--repo <path>] [--checks <script,...>] [--no-publish]\n" +
  "       launch.ts resume <worktree> [--decide <id> <key> require|waive <reason> | --agree <id> [--checks <script,...>] | --publish <id> | --verify <number>@<commit> | --resume-partial <id> | --run-id <id> | --inspect local|publication | --recover " +
  Object.keys(recovery).join("|") +
  "] [--capture] [--require-check] [--no-publish] [--allow-publish] [--model <name>] [--effort <level>] [--provider claude|codex|agy]\n";

export function existingGate(worktree: string) {
  const gate = gateAt(worktree);
  return gate !== null &&
    statSync(gate.dir, { throwIfNoEntry: false })?.isDirectory()
    ? gate
    : null;
}

const holderStopped = (
  action: string,
  call: WorktreeCall,
  { reason, detail, holder }: HolderStop,
): Result => {
  const extra = action === "run" ? runFields(call) : {};
  let next;
  if (reason === "busy") next = guide("retry", "holder-exit");
  else if (reason === "holder-write-failed")
    next = guide("retry", "record-permissions");
  else next = guide("ask", "holder-cleanup");
  return stopped(
    action,
    { reason, detail, next },
    holder === undefined ? extra : { ...extra, holder },
  );
};

export const runLogged = async (
  call: WorktreeCall,
  gateDir: string,
): Promise<import("./workflow.ts").RoundResult> => {
  const failed = (error: unknown) =>
    stopped("run", { reason: "log-failed", detail: String(error) });
  let dir: string;
  try {
    dir = mkdtempSync(join(gateDir, `run-${Date.now()}-${process.pid}-`));
    writeFileSync(join(dir, "progress.jsonl"), "", { flag: "wx" });
  } catch (error) {
    return failed(error);
  }
  const onExit = (code: number) => {
    if (code !== 143) return;
    const run_id = basename(dir);
    const next = resumeWith(
      call.worktree,
      "interrupted-run",
      "--run-id",
      run_id,
    );
    writeSync(2, `${JSON.stringify({ run_id, next })}\n`);
  };
  process.once("exit", onExit);
  const { runRounds } = await import("./workflow.ts");
  const { target, summarize, ...result } = await runRounds(call, dir).finally(
    () => process.off("exit", onExit),
  );
  try {
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(result)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    return { ...result, ...failed(error) };
  }
  return { ...result, target, summarize };
};

const currentWorktree = (worktree: string, gate?: GateLocation) => {
  const prepared = preparedAt(worktree, gate);
  if (
    !prepared ||
    prepared.gate.root !== worktree ||
    git(["branch", "--show-current"], worktree) !== prepared.launch.branch
  )
    return null;
  return prepared;
};

function submissionChecks(repo: string, selected: string, scripts?: string[]) {
  if (scripts && !validScripts(scripts)) return null;
  const { command, development } = checkDetailsOf(repo, selected, scripts);
  if (!scripts || !command) return command;
  return {
    runner: command[0],
    development: development ? [development] : scripts,
    isolated: scripts,
  };
}

export const start = (
  [input, ...options]: string[],
  agreement?: string,
): Agreement | Result | null => {
  const flags = readFlags(options, ["--repo", "--checks"], ["--no-publish"]);
  const match =
    /^(?:https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/|#)?([1-9]\d*)\/?$/.exec(
      input,
    );
  if (!flags || !match || !Number.isSafeInteger(Number(match[2]))) return null;
  const issue = Number(match[2]);
  const directory = flags["--repo"] ?? ".";
  const repo = exactRoot(directory);
  if (!repo)
    return stopped("preflight", {
      reason: "repo-unreadable",
      detail: `No worktree at ${directory}.`,
    });
  const source = remoteRepository(repo);
  if ("reason" in source) return stopped("preflight", source);
  const target = repositoryTargetOf(source.repository, repo);
  if ("reason" in target) return stopped("preflight", target);
  const latest = fetchBase(repo, target.defaultBranch);
  if (typeof latest !== "string")
    return stopped("preflight", { ...latest, next: retryRead });
  const { repository } = source;
  const base: Result = {
    action: "start",
    ok: true,
    repo,
    repository,
    base_branch: target.defaultBranch,
    base: latest,
  };
  if (match[1] && match[1].toLowerCase() !== repository.toLowerCase()) {
    return stopped("start", {
      reason: "repository-mismatch",
      detail: `${input} does not belong to ${repository}.`,
    });
  }
  const opened = openIssueOf(issue, repository, repo);
  if ("reason" in opened) return stopped("start", opened);
  const { title, body, comments, url } = opened.found;
  if (!Array.isArray(comments))
    return stopped("start", {
      reason: "issue-unreadable",
      detail: "Missing Issue comments.",
    });
  const worktree = workspaceOf(repo, issue);
  if (!worktree) return mismatch();
  const existing = existsSync(worktree) ? currentWorktree(worktree) : undefined;
  if (
    existing === null ||
    (existing &&
      (existing.launch.repository !== repository ||
        existing.launch.issue !== issue))
  )
    return mismatch();
  if (existing && existing.launch.base !== latest)
    return stopped(
      "start",
      {
        reason: "base-changed",
        detail: `Existing work uses ${existing.launch.base}. The default branch is now at ${latest}. Resume the saved work or start in a separate checkout.`,
        next: guide("ask", "base-changed"),
      },
      {
        worktree,
        base: latest,
        existing_base: existing.launch.base,
        no_publish: !!existing.launch.no_publish || "--no-publish" in flags,
      },
    );
  const limits = "--no-publish" in flags ? ["--no-publish"] : [];
  const issueDigest = digestOf(opened.found);
  const state = confirmation(existing?.stored);
  const key = confirmation(base, issue, issueDigest, comments, state, limits);
  const saved = existing?.launch.required_scripts;
  const scripts = flags["--checks"]?.split(",") ?? saved;
  const id = scripts ? confirmation(key, scripts) : key;
  if (agreement && agreement !== id && (saved || agreement !== key))
    return mismatch();
  const requirements = requirementsOf(String(body));
  try {
    base.check = submissionChecks(repo, latest, scripts);
  } catch (error) {
    return stopped("preflight", {
      reason: "fetch-failed",
      next: retryRead,
      detail: String(error),
    });
  }
  if (scripts) {
    if (!base.check)
      return stopped(
        "start",
        unverifiedCheck(
          "Select declared, non-interactive package scripts from the chosen base.",
        ),
      );
    base.required_scripts = scripts;
    requirements.check_required = true;
  }
  const optional_flags: string[] = [];
  for (const [field, flag] of verificationOptions) {
    if (existing?.launch[field]) requirements[field] = true;
    if (!requirements[field]) optional_flags.push(flag);
  }
  if (existing?.launch.no_publish && !limits.length)
    optional_flags.push("--allow-publish");
  const plan = {
    ...base,
    ...requirements,
    optional_flags,
    verification: { body: String(body), base: latest },
    confirmation: id,
    state_digest: state,
    worktree,
    issue,
    title,
    body,
    comments,
    url,
    issue_digest: issueDigest,
    existing: !!existing,
    no_publish: !!limits.length || !!existing?.launch.no_publish,
    ...(existing && {
      inspect: {
        local: ["resume", worktree, "--inspect", "local"],
        publication: ["resume", worktree, "--inspect", "publication"],
      },
    }),
    next: resumeWith(
      worktree,
      "agreement",
      "--agree",
      id,
      ...limits,
      ...(scripts ? ["--checks", scripts.join(",")] : []),
    ),
  };
  return {
    plan,
    ready: {
      issue,
      repo,
      base: latest,
      repository,
      baseBranch: target.defaultBranch,
      branch: `${opened.type}/${issue}`,
      worktree,
      body: String(body),
      issueDigest,
    },
  };
};

const resume = async ([
  worktree,
  ...options
]: string[]): Promise<Result | null> => {
  if (!worktree || !isAbsolute(worktree)) return null;
  const decision = options[0] === "--decide" ? options.splice(2) : [];
  if (decision.length > 3) return null;
  const modes = [
    "--resume-partial",
    "--decide",
    "--agree",
    "--publish",
    "--verify",
    "--run-id",
    "--inspect",
    "--recover",
  ];
  const childFlags = ["--provider", "--model", "--effort"];
  const flags = readFlags(
    options,
    [...modes, ...childFlags, "--checks"],
    [...LIMITS, "--allow-publish", "--capture"],
  );
  if (!flags) return null;
  const [mode, extra] = modes.filter((key) => key in flags);
  if (extra || ("--checks" in flags && mode !== "--agree")) return null;
  if (mode === "--inspect" && !["local", "publication"].includes(flags[mode]))
    return null;
  if (mode === "--verify" && !flags[mode].includes("@")) return null;
  if (mode === "--recover" && !Object.hasOwn(recovery, flags[mode]))
    return null;
  if (
    mode &&
    !["--inspect", "--recover", "--run-id", "--verify"].includes(mode) &&
    !isDigest(flags[mode])
  )
    return null;
  if (
    mode &&
    mode !== "--agree" &&
    mode !== "--recover" &&
    childFlags.some((key) => key in flags)
  )
    return null;
  const provider = flags["--provider"];
  if (provider !== undefined && !isProvider(provider)) return null;
  if (
    mode !== "--agree" &&
    ["--allow-publish", "--capture"].some((key) => key in flags)
  )
    return null;
  if ("--allow-publish" in flags && "--no-publish" in flags) return null;
  if (mode && mode !== "--agree" && LIMITS.some((key) => key in flags))
    return null;
  const restrictions: Restrictions =
    mode === "--agree" ? {} : restrictionsOf(flags);
  const call: WorktreeCall = {
    worktree,
    provider,
    model: flags["--model"],
    effort: flags["--effort"],
    restrictions,
  };
  const preparing = performance.now();
  const existingAgreement = mode === "--agree" && existsSync(worktree);
  let agreement: Agreement | undefined;
  const confirm = (): Result | null | undefined => {
    const issue = /^implement-([1-9]\d*)$/.exec(basename(worktree))?.[1];
    if (!issue) return null;
    const limits = "--no-publish" in flags ? ["--no-publish"] : [];
    const source = sourceOf(worktree);
    if (!source) return mismatch();
    const started = start(
      [
        issue,
        "--repo",
        source,
        ...limits,
        ...(flags["--checks"] ? ["--checks", flags["--checks"]] : []),
      ],
      flags[mode],
    );
    if (!started || "ok" in started) return started;
    const { plan } = started;
    if (plan.worktree !== worktree) return mismatch();
    if (Boolean(plan.existing) !== existingAgreement) return mismatch();
    Object.assign(restrictions, restrictionsOf(flags, plan));
    if (existingAgreement) {
      agreement = started;
    } else {
      if ("--allow-publish" in flags) return null;
      const made = prepareWorktree(started.ready, restrictions);
      if (!made.ok) return made;
    }
  };
  if (mode === "--agree" && !existingAgreement) {
    const problem = confirm();
    if (problem !== undefined) return problem;
  }
  const gate = existingGate(worktree);
  if (!gate || gate.root !== worktree) return mismatch();
  const { dir } = gate;
  const advance = async (): Promise<Result> => {
    const prepared =
      mode === "--verify"
        ? preparedAt(worktree, gate)
        : currentWorktree(worktree, existingAgreement ? undefined : gate);
    if (!prepared || prepared.gate.root !== worktree) return mismatch();
    const source = sourceOf(worktree);
    if (
      !source ||
      workspaceOf(source, prepared.launch.issue, "resume") !== worktree
    )
      return mismatch();
    const remote = remoteRepository(source);
    if ("reason" in remote || remote.repository !== prepared.launch.repository)
      return mismatch();
    if (mode === "--verify")
      return verifyPublication(call, flags[mode], prepared);
    if (
      agreement &&
      agreement.plan.state_digest !== confirmation(prepared.stored)
    )
      return mismatch();
    if (mode === "--decide" || agreement) {
      restoreReviews(prepared.stored);
      const problem = recordProblem(worktree, prepared.stored);
      if (problem) return stopped(agreement ? "agree" : "decide", problem);
    }
    if (mode === "--decide") {
      return decide(
        prepared,
        flags[mode],
        decision[0],
        decision[1],
        decision[2],
      );
    }
    if (!objectOf(prepared.stored.verification)) return mismatch();
    if (mode === "--inspect") return publishable(call);
    if (mode === "--publish")
      return publish(call, {
        id: flags[mode],
        input: process.stdin.isTTY ? "" : readFileSync(0, "utf8"),
      });
    if (mode === "--recover" || mode === "--resume-partial") {
      const result =
        mode === "--resume-partial"
          ? await implement({ ...call, resumePartial: flags[mode] })
          : await recovery[flags[mode] as Recovery](call);
      if (!result.ok || result.next) return result;
      return {
        ...result,
        next: resumeWith(worktree, "recovery-result"),
      };
    }
    if (agreement) {
      const agreed = agree(prepared, agreement.plan, restrictions);
      if (!agreed.ok) return agreed;
    }
    const {
      report: _,
      attempts: _runs,
      target,
      summarize,
      ...result
    } = await runLogged(call, dir);
    const summary = summarize?.() ?? inspect(call, false);
    if (!summary.ok) return summary;
    if (objectOf(result.next)?.condition === "capture-script")
      return {
        action: "resume",
        ok: true,
        worktree,
        capture_script: summary.capture_script,
        summary,
        next: resumeWith(
          worktree,
          "capture-script",
          ...childFlags.flatMap((key) =>
            key in flags ? [key, flags[key]] : [],
          ),
        ),
      };
    if (!result.ok || result.verdict !== "accepted")
      return { ...result, summary };
    if (summary.no_publish)
      return {
        ...result,
        summary,
        next: guide("report", "local-only"),
      };
    if (
      summary.head &&
      objectOf(summary.last_publication)?.commit === summary.head
    )
      return { ...verifyPublication(call), summary };
    return {
      ...(target ? body(publicationTarget(target)) : mismatch()),
      summary,
    };
  };
  const local = mode === "--run-id" || flags["--inspect"] === "local";
  const report = async () => {
    if (existingAgreement) {
      const problem = confirm();
      if (problem !== undefined) return problem ?? mismatch();
    }
    const preparation =
      mode === "--agree"
        ? { preparation_ms: performance.now() - preparing }
        : {};
    let result: Result;
    if (local) result = { action: "inspect", ok: true };
    else if (mode === "--inspect") result = await advance();
    else result = await timeWorkflow(dir, mode, advance);
    if (mode === "--verify") return result;
    const detailed = local || mode === "--inspect";
    const summary =
      objectOf(result.summary) ??
      inspect({ ...call, runId: flags["--run-id"] }, detailed);
    if (mode === "--inspect") result.next = guide("report", "inspection");
    if (!summary.ok) return local ? (summary as Result) : result;
    if (mode === "--run-id") {
      result.next = resumeWith(worktree, "interruption-resolved");
    }
    const warning = warningOf(summary.review_output_tokens);
    return { ...result, ...preparation, summary, ...(warning && { warning }) };
  };
  return local ? report() : withLock("resume", call, dir, report);
};

export const withLock = async (
  action: string,
  call: WorktreeCall,
  gateDir: string,
  execute: () => Result | Promise<Result>,
) => {
  const held = hold(gateDir, action, call.worktree);
  if ("reason" in held) return holderStopped(action, call, held);
  setHolding(held);
  try {
    return await execute();
  } finally {
    setHolding(null);
    held.release();
  }
};

export async function execute(
  task: () => Promise<Result | null>,
  timed: boolean,
): Promise<number> {
  let stopping = false;
  const handler = () => {
    if (stopping) return;
    stopping = true;
    const commands = endCommands();
    endAll();
    void commands.then(() => {
      cleanupOnExit();
      process.exit(143);
    });
  };
  for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const)
    process.on(name, handler);
  const limit = 2 * 60 * 60 * 1000;
  const timer = timed
    ? setTimeout(
        handler,
        Math.min(limit, msFromEnv("LAUNCH_RUN_TIMEOUT_MS", limit)),
      )
    : undefined;
  const result = await task().finally(() => clearTimeout(timer));
  if (result === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

if (import.meta.main) {
  const [action, ...args] = process.argv.slice(2);
  process.exitCode = await execute(async () => {
    if (action === "start") {
      const before = performance.now();
      const started = start(args);
      if (!started) return null;
      return {
        ...("ok" in started ? started : started.plan),
        start_ms: performance.now() - before,
      };
    }
    if (action === "resume") return resume(args);
    return null;
  }, action === "resume");
}
