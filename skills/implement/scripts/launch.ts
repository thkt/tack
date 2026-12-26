#!/usr/bin/env bun
import { exactRoot, workspaceOf, sourceOf } from "./workspace.ts";
import { timeWorkflow } from "./stage-timing.ts";
import { warningOf } from "./usage.ts";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  statSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { checkTurn, legacyPass, checkFailure } from "./check.ts";
import {
  gateLocation,
  git,
  treeHash,
  LAUNCH_FILE,
} from "../../_lib/gate_record.ts";
import { endAll } from "./child.ts";
import { type HolderStop, hold } from "./holders.ts";
import {
  listOf,
  runShown,
  exitOf,
  fetchSubmodules,
  installDependencies,
  objectOf,
  preparedAt,
  digestOf,
  gateAt,
  isDigest,
  isProvider,
  type Launch,
  type Restrictions,
  msFromEnv,
  publishTargetOf,
  type Result,
  setHolding,
  guide,
  resumeWith,
  type Recovery,
  retryRead,
  type Problem,
  stopped,
  openIssueOf,
  type WorktreeCall,
  sha256,
  writeLaunch,
  unverifiedCheck,
} from "./launch-state.ts";
import { capture } from "./capture.ts";
import { endCommands } from "./command-group.ts";
import {
  fetchBase,
  checkDetailsOf,
  remoteRepository,
} from "../../_lib/repository.ts";
import { requirementsOf } from "../../_lib/issue.ts";
import { decide } from "./decisions.ts";
import { recordProblem, reviewOrderProblem } from "./review-history.ts";
import {
  continueWork,
  implement,
  inspect,
  repair,
  review,
  runFields,
} from "./turns.ts";
import {
  agree,
  body,
  publish,
  publishable,
  published,
  ready,
} from "./publish.ts";
import { cleanupOnExit, sweepTempDirs } from "../../_lib/sweep-temp-dirs.ts";

const DESCRIPTION = /^[a-z0-9]+(-[a-z0-9]+){1,3}$/;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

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
    if (!allowed.includes(name) || !value) return null;
    flags[name] = value;
  }
  return flags;
};

const descriptionOf = (title: string): string | null => {
  const words = (
    title
      .replace(/^\[\w+\]/, "")
      .toLowerCase()
      .match(/[a-z0-9]+/g) ?? []
  ).slice(0, 4);
  return words.length >= 2 ? words.join("-") : null;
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
  if ("--no-publish" in flags) limits.no_publish = true;
  if ("--allow-publish" in flags) limits.no_publish = false;
  for (const [key, flag] of verificationOptions)
    if (flag in flags || requirements?.[key]) limits[key] = true;
  return limits;
}

export interface PrepareCall {
  restrictions?: Restrictions;
  repo: string;
  issue: number;
  description?: string;
  base?: string;
}

interface Plan {
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareStop = (issue: number, problem: Problem): Result =>
  stopped("prepare", problem, { issue });

type OpenIssue = Exclude<ReturnType<typeof openIssueOf>, Problem>;
type Agreement = { plan: Result; opened: OpenIssue };

const planOf = (
  { repo, issue, description }: PrepareCall,
  agreement?: Agreement,
): Plan | Result => {
  const source = remoteRepository(repo);
  if ("reason" in source) return prepareStop(issue, source);
  const { repository } = source;
  if (agreement && agreement.plan.repository !== repository) return mismatch();
  const confirmed = agreement?.opened;
  if (confirmed && confirmed.found.number !== issue) return mismatch();
  const opened = confirmed ?? openIssueOf(issue, repository, repo);
  if ("reason" in opened) return prepareStop(issue, opened);
  const { found, type } = opened;
  const words = description ?? descriptionOf(found.title);
  if (words === null) {
    return prepareStop(issue, {
      reason: "no-description",
      next: guide("retry", "description"),
      detail: `The title of Issue #${issue} has fewer than 2 English words.`,
    });
  }
  const target = publishTargetOf(repository, repo);
  if ("reason" in target) return prepareStop(issue, target);
  const branch = `${type}/${issue}-${words}`;
  const worktree = workspaceOf(repo, issue);
  if (!worktree) return mismatch();
  return {
    repository,
    baseBranch: target.defaultBranch,
    branch,
    worktree,
    issueDigest: digestOf(found),
  };
};

export const preflight = (directory: string): Result => {
  const repo = exactRoot(directory);
  if (!repo)
    return stopped("preflight", {
      reason: "repo-unreadable",
      detail: `No worktree at ${directory}.`,
    });
  const source = remoteRepository(repo);
  if ("reason" in source) return stopped("preflight", source);
  const target = publishTargetOf(source.repository, repo);
  if ("reason" in target) return stopped("preflight", target);
  const base = fetchBase(repo, target.defaultBranch);
  if (typeof base !== "string")
    return stopped("preflight", { ...base, next: retryRead });
  try {
    const { command: check } = checkDetailsOf(repo, base);
    return {
      action: "preflight",
      ok: true,
      repo,
      repository: source.repository,
      base_branch: target.defaultBranch,
      base,
      check,
    };
  } catch (error) {
    return stopped("preflight", {
      reason: "fetch-failed",
      next: retryRead,
      detail: String(error),
    });
  }
};

const keepWorktree = guide("ask", "preserve-worktree");

const createWorktree = (
  { repo, issue, restrictions, base: expected }: PrepareCall,
  { repository, baseBranch, branch, worktree }: Plan,
): string | Result => {
  const restart = (condition: string) =>
    guide("start", condition, [
      "start",
      `https://github.com/${repository}/issues/${issue}`,
      "--repo",
      repo,
      ...(restrictions?.no_publish ? ["--no-publish"] : []),
    ]);
  const inspectExisting = restart("existing-worktree");
  const base = fetchBase(repo, baseBranch);
  if (typeof base !== "string")
    return prepareStop(issue, { ...base, next: retryRead });
  if (expected && base !== expected)
    return prepareStop(issue, {
      reason: "base-changed",
      next: restart("base-changed"),
      detail: `Expected ${expected}, found ${base}.`,
    });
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
    return base;
  return prepareStop(issue, {
    reason: "worktree-failed",
    next: keepWorktree,
    detail: `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.`,
  });
};

export const prepareWorktree = (
  call: PrepareCall,
  agreement?: Agreement,
): Result => {
  sweepTempDirs();
  const repo = exactRoot(call.repo);
  if (!repo)
    return prepareStop(call.issue, {
      reason: "repo-unreadable",
      detail: "Select the exact Git root.",
    });
  const plan = planOf({ ...call, repo }, agreement);
  if ("ok" in plan) return plan;
  if (agreement && plan.issueDigest !== agreement.plan.issue_digest)
    return mismatch();
  const base = createWorktree({ ...call, repo }, plan);
  if (typeof base !== "string") return base;
  const { issue } = call;
  const { repository, baseBranch, branch, worktree, issueDigest } = plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null)
    return prepareStop(issue, {
      reason: "submodule-failed",
      next: keepWorktree,
      detail: `${submoduleFailure}. ${kept}`,
    });
  const installFailure = installDependencies(worktree);
  if (installFailure !== null)
    return prepareStop(issue, {
      reason: "install-failed",
      next: keepWorktree,
      detail: `${installFailure}. ${kept}`,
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
    ...call.restrictions,
    issue,
    repository,
    branch,
    base,
    base_branch: baseBranch,
    issue_digest: issueDigest,
  };
  writeLaunch(join(gate.dir, LAUNCH_FILE), {
    ...launch,
    verification: agreement?.plan.verification,
  });
  return {
    action: "prepare",
    ok: true,
    issue,
    branch,
    worktree,
    base,
    ...(call.restrictions?.capture_required
      ? { capture_script: join(gate.dir, "capture.ts") }
      : {}),
  };
};

const recovery: Record<
  Recovery,
  (call: WorktreeCall) => Result | Promise<Result>
> = {
  fresh: (call) => implement({ ...call, fresh: true }),
  review,
  repair,
  continue: continueWork,
  capture,
  published,
};

const USAGE =
  "usage: launch.ts start <issue> [--repo <path>] [--no-publish]\n" +
  "       launch.ts resume <worktree> [--decide <id> <key> require|waive <reason> | --agree <id> | --publish <id> | --verify <id> | --ready <id> | --resume-partial <id> | --run-id <id> | --inspect local|publication | --recover " +
  Object.keys(recovery).join("|") +
  "] [--capture] [--require-check] [--no-publish] [--allow-publish] [--description <words>] [--media-checked <id>] [--model <name>] [--effort <level>] [--provider claude|codex|agy]\n";

export const gateDirOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate !== null &&
    statSync(gate.dir, { throwIfNoEntry: false })?.isDirectory()
    ? gate.dir
    : null;
};

const holderStopped = (
  action: string,
  call: WorktreeCall,
  { reason, detail, holder }: HolderStop,
): Result => {
  const extra = action === "run" ? runFields(call) : {};
  const next =
    reason === "busy"
      ? guide("retry", "holder-exit")
      : reason === "holder-write-failed"
        ? guide("retry", "record-permissions")
        : guide("ask", "holder-cleanup");
  return stopped(
    action,
    { reason, detail, next },
    holder === undefined ? extra : { ...extra, holder },
  );
};

export const runLogged = async (
  call: WorktreeCall,
  gateDir: string,
): Promise<Result> => {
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
  const { runRounds } = await import("./rounds.ts");
  const result = await runRounds(call, join(dir, "progress.jsonl")).finally(
    () => process.off("exit", onExit),
  );
  try {
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(result)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    return { ...result, ...failed(error) };
  }
  return result;
};

const confirmation = (...values: unknown[]) => sha256(JSON.stringify(values));
const mismatch = () =>
  stopped("resume", {
    reason: "confirmation-mismatch",
    detail: "The confirmed version no longer matches.",
  });

const currentWorktree = (worktree: string) => {
  const prepared = preparedAt(worktree);
  if (
    !prepared ||
    prepared.gate.root !== worktree ||
    git(["branch", "--show-current"], worktree) !== prepared.launch.branch
  )
    return null;
  return prepared;
};

export const start = ([input, ...options]: string[]):
  Agreement | Result | null => {
  const flags = readFlags(options, ["--repo"], ["--no-publish"]);
  const match =
    /^(?:https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/|#)?([1-9]\d*)\/?$/.exec(
      input,
    );
  if (!flags || !match || !Number.isSafeInteger(Number(match[2]))) return null;
  const issue = Number(match[2]);
  const base = preflight(flags["--repo"] ?? ".");
  if (!base.ok) return base;
  const repo = String(base.repo);
  const repository = String(base.repository);
  if (match[1] && match[1].toLowerCase() !== repository.toLowerCase()) {
    return stopped("start", {
      reason: "repository-mismatch",
      detail: `${input} does not belong to ${repository}.`,
    });
  }
  const opened = openIssueOf(issue, repository, repo, "start");
  if ("reason" in opened) return stopped("start", opened);
  const { title, body, comments, url } = opened.found;
  if (!Array.isArray(comments))
    return stopped("start", {
      reason: "issue-unreadable",
      detail: "Missing Issue comments.",
    });
  const worktree = workspaceOf(repo, issue);
  if (!worktree) return mismatch();
  const existing = currentWorktree(worktree);
  if (
    existsSync(worktree) &&
    (!existing ||
      existing.launch.repository !== repository ||
      existing.launch.issue !== issue)
  )
    return mismatch();
  const limits = "--no-publish" in flags ? ["--no-publish"] : [];
  const requirements = requirementsOf(String(body));
  const issueDigest = digestOf(opened.found);
  const state = confirmation(existing?.stored);
  const id = confirmation(base, issue, issueDigest, comments, state, limits);
  const optional_flags: string[] = [];
  const required: string[] = [];
  for (const [key, flag] of verificationOptions) {
    if (requirements[key]) required.push(flag);
    else optional_flags.push(flag);
  }
  if (existing?.launch.no_publish && !limits.length)
    optional_flags.push("--allow-publish");
  const plan = {
    ...base,
    ...requirements,
    action: "start",
    optional_flags,
    required_flags: !existing && !descriptionOf(title) ? ["--description"] : [],
    verification: { body, base: existing?.launch.base ?? base.base },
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
      ...required,
    ),
  };
  return { plan, opened };
};

const verifyDraft = async (
  call: WorktreeCall,
  switchNow = false,
): Promise<Result> => {
  const { worktree } = call;
  const version = preparedAt(worktree)?.stored;
  const checked = await ready(call, !switchNow);
  if (checked.switched !== undefined) return checked;
  if (
    !checked.ok &&
    checked.reason !== "checks-pending" &&
    checked.reason !== "media-unverified"
  )
    return checked;
  const flag = checked.ok ? "--ready" : "--verify";
  const media =
    checked.reason === "media-unverified"
      ? ["--media-checked", String(checked.confirmation)]
      : call.mediaChecked
        ? ["--media-checked", call.mediaChecked]
        : [];
  const condition = checked.ok
    ? "post-publication-checks"
    : checked.reason === "checks-pending"
      ? "ci-complete"
      : "media-review";
  return {
    ...checked,
    next: resumeWith(
      worktree,
      condition,
      flag,
      confirmation(flag, worktree, version, media[1]),
      ...media,
    ),
  };
};

const refreshCheck = async (worktree: string): Promise<Result | null> => {
  const prepared = currentWorktree(worktree);
  if (!prepared) return mismatch();
  const { stored, launchPath, gate } = prepared;
  const tree = legacyPass(stored);
  if (!tree || tree !== treeHash(worktree)) return null;
  const problem = recordProblem(worktree, stored);
  if (problem) return stopped("resume", problem);
  const check = await checkTurn(
    worktree,
    gate.root,
    stored,
    true,
    gate.dir,
    tree,
  );
  if (!check)
    return stopped(
      "resume",
      unverifiedCheck(
        "Restore check:feedback and its lockfile to verify the previous result.",
      ),
    );
  if (
    confirmation(currentWorktree(worktree)?.stored) !== confirmation(stored) ||
    treeHash(worktree) !== tree
  )
    return mismatch();
  writeLaunch(launchPath, {
    ...stored,
    checks: [...listOf(stored, "checks"), check],
  });
  return check.outcome === "passed"
    ? null
    : stopped("resume", checkFailure(worktree, check));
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
    "--ready",
    "--run-id",
    "--inspect",
    "--recover",
  ];
  const childFlags = ["--provider", "--model", "--effort"];
  const flags = readFlags(
    options,
    [...modes, ...childFlags, "--description", "--media-checked"],
    [...LIMITS, "--allow-publish", "--capture"],
  );
  if (!flags) return null;
  const [mode, extra] = modes.filter((key) => key in flags);
  if (extra) return null;
  if (mode === "--inspect" && !["local", "publication"].includes(flags[mode]))
    return null;
  if (mode === "--recover" && !Object.hasOwn(recovery, flags[mode]))
    return null;
  if (
    mode &&
    !["--inspect", "--recover", "--run-id"].includes(mode) &&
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
  const effort = flags["--effort"];
  if (provider !== undefined && !isProvider(provider)) return null;
  if (effort !== undefined && !EFFORTS.includes(effort)) return null;
  if ("--description" in flags && !DESCRIPTION.test(flags["--description"]))
    return null;
  if (
    mode !== "--agree" &&
    ["--allow-publish", "--description", "--capture"].some(
      (key) => key in flags,
    )
  )
    return null;
  if ("--allow-publish" in flags && "--no-publish" in flags) return null;
  if (mode && mode !== "--agree" && LIMITS.some((key) => key in flags))
    return null;
  if (
    "--media-checked" in flags &&
    ((mode !== "--verify" && mode !== "--ready") ||
      !isDigest(flags["--media-checked"]))
  )
    return null;
  const restrictions: Restrictions =
    mode === "--agree" ? {} : restrictionsOf(flags);
  const call: WorktreeCall = {
    worktree,
    provider,
    model: flags["--model"],
    effort,
    mediaChecked: flags["--media-checked"],
    restrictions,
  };
  const preparing = performance.now();
  const existingAgreement = mode === "--agree" && existsSync(worktree);
  let agreement: Agreement | undefined;
  const confirm = (): Result | null | undefined => {
    const issue = /^implement-([1-9]\d*)$/.exec(basename(worktree))?.[1];
    if (!issue) return null;
    const limits = "--no-publish" in flags ? ["--no-publish"] : [];
    const started = start([issue, "--repo", sourceOf(worktree), ...limits]);
    if (!started || "ok" in started) return started;
    const { plan } = started;
    if (plan.worktree !== worktree || plan.confirmation !== flags[mode])
      return mismatch();
    if (Boolean(plan.existing) !== existingAgreement) return mismatch();
    Object.assign(restrictions, restrictionsOf(flags, plan));
    if (existingAgreement) {
      agreement = started;
    } else {
      if ("--allow-publish" in flags) return null;
      const made = prepareWorktree(
        {
          repo: String(plan.repo),
          issue: Number(issue),
          base: String(plan.base),
          description: flags["--description"],
          restrictions,
        },
        started,
      );
      if (!made.ok) return made;
    }
  };
  if (mode === "--agree" && !existingAgreement) {
    const problem = confirm();
    if (problem !== undefined) return problem;
  }
  const dir = gateDirOf(worktree);
  if (!dir) return mismatch();
  const advance = async (): Promise<Result> => {
    const prepared = currentWorktree(worktree);
    if (!prepared) return mismatch();
    const source = sourceOf(worktree);
    if (workspaceOf(source, prepared.launch.issue, "resume") !== worktree)
      return mismatch();
    const remote = remoteRepository(source);
    if ("reason" in remote || remote.repository !== prepared.launch.repository)
      return mismatch();
    if (mode === "--decide") {
      const problem = recordProblem(worktree, prepared.stored);
      if (problem) return stopped("decide", problem);
      return decide(
        prepared,
        flags[mode],
        decision[0],
        decision[1],
        decision[2],
      );
    }
    if (mode === "--inspect") return publishable(call);
    if (
      legacyPass(prepared.stored) &&
      ["--publish", "--ready", "--verify"].includes(mode)
    ) {
      return stopped(
        "resume",
        unverifiedCheck("Unverified legacy check result.", worktree, "resume"),
      );
    }
    if (mode === "--recover" && ["review", "published"].includes(flags[mode])) {
      const blocked = await refreshCheck(worktree);
      if (blocked) return blocked;
    }
    if (mode === "--recover" || mode === "--resume-partial") {
      const result =
        mode === "--resume-partial"
          ? await implement({ ...call, resumePartial: flags[mode] })
          : await recovery[flags[mode] as Recovery](call);
      if (!result.ok) return result;
      return {
        ...result,
        next: resumeWith(worktree, "recovery-result"),
      };
    }
    if (mode === "--ready" || mode === "--verify") {
      if (
        flags[mode] !==
        confirmation(mode, worktree, prepared.stored, call.mediaChecked)
      )
        return mismatch();
      return verifyDraft(call, mode === "--ready");
    }
    if (mode === "--publish") {
      const draft = await body(call, false, false);
      if (!draft.ok) return draft;
      if (
        flags[mode] !==
        confirmation(mode, worktree, prepared.stored, draft.body_digest)
      )
        return mismatch();
      const sent = publish({ ...call, bodyDigest: String(draft.body_digest) });
      if (!sent.ok) return sent;
      return { ...(await verifyDraft(call)), publication: sent };
    }
    const problem = reviewOrderProblem(prepared.stored);
    if (problem) return stopped("resume", problem);
    let reuseScript = false;
    if (agreement) {
      const { plan, opened } = agreement;
      if (plan.state_digest !== confirmation(prepared.stored))
        return mismatch();
      const agreed = agree(
        call,
        String(plan.issue_digest),
        plan.verification,
        opened,
      );
      if (!agreed.ok) return agreed;
      reuseScript =
        !!plan.capture_required &&
        !!prepared.launch.capture_required &&
        !agreed.changed &&
        objectOf(prepared.stored.verification)?.base === prepared.launch.base;
    }
    const script = join(dir, "capture.ts");
    const scriptFile = prepared.launch.capture_required
      ? lstatSync(script, { throwIfNoEntry: false })
      : undefined;
    if (
      (restrictions.capture_required && !reuseScript) ||
      (prepared.launch.capture_required &&
        (!scriptFile?.isFile() || !scriptFile.size))
    ) {
      if (
        !agreement &&
        (restrictions.no_publish || restrictions.check_required)
      ) {
        const problem = recordProblem(worktree, prepared.stored);
        if (problem) return stopped("resume", problem);
        writeLaunch(prepared.launchPath, {
          ...prepared.stored,
          ...restrictions,
        });
      }
      const next = resumeWith(
        worktree,
        "capture-script",
        ...childFlags.flatMap((key) => (key in flags ? [key, flags[key]] : [])),
      );
      return {
        action: "resume",
        ok: true,
        worktree,
        capture_script: script,
        next,
      };
    }
    if (legacyPass(prepared.stored)) {
      const blocked = await refreshCheck(worktree);
      if (blocked) return blocked;
    }
    const {
      report: _,
      parallel_runs: _runs,
      ...result
    } = await runLogged(call, dir);
    const summary = inspect(call, false);
    if (!summary.ok) return summary;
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
      return { ...(await verifyDraft(call)), summary };
    const draft = await body(call, false);
    if (!draft.ok) return draft;
    const version = preparedAt(worktree)?.stored;
    const next = resumeWith(
      worktree,
      "publication-review",
      "--publish",
      confirmation("--publish", worktree, version, draft.body_digest),
    );
    return { ...draft, next };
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
    const result: Result = local
      ? { action: "inspect", ok: true }
      : mode === "--inspect"
        ? await advance()
        : await timeWorkflow(dir, mode, advance);
    const detailed = local || mode === "--inspect";
    const summary =
      objectOf(result.summary) ??
      inspect({ ...call, runId: flags["--run-id"] }, detailed);
    if (local && !summary.ok) return summary as Result;
    if (mode === "--inspect") result.next = guide("report", "inspection");
    if (mode === "--run-id") {
      result.next = resumeWith(worktree, "interruption-resolved");
    }
    if (!summary.ok) return result;
    const warning = warningOf(
      typeof summary.review_output_tokens === "number"
        ? summary.review_output_tokens
        : null,
    );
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
