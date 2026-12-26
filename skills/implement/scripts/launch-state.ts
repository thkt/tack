import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { hash, randomUUID } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { openDraftOf, viewIssue, type ViewedIssue } from "../../_lib/issue.ts";
import {
  runnerOf,
  parseObject,
  BRANCH_NAME,
  fixAccess,
  nonEmpty,
  objectOf,
  oneLine,
  outputOf,
  repositoryInfoOf,
  runQuiet,
} from "../../_lib/repository.ts";
export {
  nonEmpty,
  objectOf,
  oneLine,
  outputOf,
  parseObject,
  REMOTE,
  remoteProblem,
  runQuiet,
} from "../../_lib/repository.ts";
import {
  type GateLocation,
  gateLocation,
  git,
  LAUNCH_FILE,
  readJson,
  treeHash,
} from "../../_lib/gate_record.ts";
import { type Holding } from "./holders.ts";

export const runShown = (
  file: string,
  args: string[],
  cwd: string,
): SpawnSyncReturns<Buffer> =>
  spawnSync(file, args, { cwd, stdio: ["ignore", 2, 2] });

export const exitOf = (run: SpawnSyncReturns<Buffer>): string =>
  `exited ${run.status ?? run.error?.message ?? run.signal}; its output is on stderr`;

export const fetchSubmodules = (worktree: string): string | null => {
  if (!existsSync(join(worktree, ".gitmodules"))) return null;
  const run = runShown(
    "git",
    ["submodule", "update", "--init", "--recursive"],
    worktree,
  );
  return run.status === 0
    ? null
    : `git submodule update --init --recursive ${exitOf(run)}`;
};

export const installDependencies = (
  worktree: string,
  runner = runnerOf(worktree),
): string | null => {
  if (runner === null) return null;
  const run = runShown(runner.file, runner.install, worktree);
  return run.status === 0
    ? null
    : `${[runner.file, ...runner.install].join(" ")} ${exitOf(run)}`;
};

const DIGEST = /^[0-9a-f]{64}$/;

export const ASSESSED = [
  "code",
  "requirements",
  "tests",
  "documentation",
] as const;

export const SIDES = ["self", "independent"] as const;

export type Side = (typeof SIDES)[number];

type Action =
  "start" | "resume" | "ask" | "retry" | "scoping" | "report" | "verify";
export const guide = (action: Action, condition: string, args?: string[]) => ({
  action,
  condition,
  args,
});
export type Problem = {
  reason: string;
  condition?: import("./preflight.ts").Condition;
  detail: string;
  next?: ReturnType<typeof guide> & { pull?: number; url?: string };
};
export interface Result extends Record<string, unknown> {
  ok: boolean;
  next?: Problem["next"];
}
export const resumeWith = (
  worktree: string,
  condition = "same-worktree",
  ...args: string[]
) => guide("resume", condition, ["resume", worktree, ...args]);
export type Recovery =
  "review" | "repair" | "continue" | "capture" | "fresh" | "published";
export const recoverWith = (
  worktree: string,
  step: Recovery,
  condition: string,
  action: "ask" | "verify" | "resume" = "ask",
  ...flags: string[]
) =>
  guide(action, condition, ["resume", worktree, "--recover", step, ...flags]);
export const failedStep = (
  worktree: string,
  detail: string,
  ...[reason, retry]:
    | ["check-failed", "resume" | "continue"]
    | ["capture-failed", "resume" | "capture"]
): Problem => {
  if (retry === "resume")
    return {
      reason,
      detail,
      next: resumeWith(
        worktree,
        reason === "capture-failed" ? "capture-retry" : undefined,
      ),
    };
  return {
    reason,
    detail,
    next: recoverWith(
      worktree,
      retry,
      retry === "capture" ? "capture-retry" : "check-retry",
    ),
  };
};

export const unverifiedCheck = (
  detail: string,
  ...recovery: [] | [string, "resume" | "joined"]
): Problem => ({
  reason: "check-unverified",
  detail,
  next: !recovery.length
    ? undefined
    : recovery[1] === "joined"
      ? recoverWith(recovery[0], "continue", "joined-check")
      : resumeWith(recovery[0]),
});

export const captureUnavailable = (
  detail: string,
  ...recovery: [] | [string, "capture-environment" | "capture-script"]
): Problem => ({
  reason: "capture-unavailable",
  detail,
  next: recovery.length ? resumeWith(...recovery) : undefined,
});

export const requirementsChanged = (
  detail: string,
  phase: "agreement" | "execution",
): Problem => ({
  reason: "requirements-changed",
  detail,
  next:
    phase === "execution" ? guide("verify", "open-agreed-issue") : undefined,
});

export const retryRead = guide("retry", "remote-access");
export const retryCommit = (worktree: string) =>
  resumeWith(worktree, "commit-retry");

export interface Restrictions {
  capture_required?: boolean;
  no_publish?: boolean;
  check_required?: boolean;
}

export interface Launch extends Restrictions {
  issue: number;
  repository: string;
  branch: string;
  base: string;
  base_branch: string;
  issue_digest: string;
}

export const stopped = (
  action: string,
  { reason, detail, next }: Problem,
  extra: Record<string, unknown> = {},
): Result => ({
  action,
  ok: false,
  ...extra,
  reason,
  detail,
  next: next ?? guide("ask", "human-decision"),
});

export const STDERR_LIMIT = 500;

export const stderrOf = (run: SpawnSyncReturns<string>): string =>
  oneLine(`${run.stderr ?? ""} ${run.error?.message ?? ""}`).slice(
    0,
    STDERR_LIMIT,
  );

export const msFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const proofTimeoutMs = (): number =>
  msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", 120_000);

export const isDigest = (value: unknown): value is string =>
  typeof value === "string" && DIGEST.test(value);

export const listOf = (
  stored: Record<string, unknown>,
  name: string,
): unknown[] => (Array.isArray(stored[name]) ? stored[name] : []);

export const lastOf = (stored: Record<string, unknown>, name: string) =>
  objectOf(listOf(stored, name).at(-1));

export const placeJson = (
  path: string,
  value: unknown,
  spaces?: number,
  mode?: number,
): string => {
  const text = `${JSON.stringify(value, null, spaces)}\n`;
  const temp = `${path}.${randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", mode);
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    return text;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

export const writeLaunch = (path: string, value: unknown): string => {
  const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
    ? realpathSync(path)
    : path;
  const prior = statSync(target, { throwIfNoEntry: false });
  if (prior) accessSync(target, constants.W_OK);
  return placeJson(target, value, 2, prior && prior.mode & 0o777);
};

export const gateAt = (worktree: string): GateLocation | null =>
  existsSync(worktree) ? gateLocation(worktree) : null;

export const openIssueOf = (
  issue: number,
  repository: string,
  repo: string,
  purpose?: "start",
): { found: ViewedIssue; type: string } | Problem => {
  const found = viewIssue(issue, repository, repo, purpose);
  if (typeof found === "string")
    return { reason: "issue-unreadable", next: retryRead, detail: found };
  const draft = openDraftOf(issue, found);
  if (!("reason" in draft)) return { found, type: draft.type };
  const condition =
    draft.reason === "issue-not-open" ? "issue-reopen" : "issue-edit";
  return { ...draft, next: guide("ask", condition) };
};

export const sha256 = (data: string | Buffer) => hash("sha256", data);

export const digestOf = ({
  title,
  body,
  state,
}: Record<string, unknown>): string =>
  sha256(JSON.stringify([title, body, state]));

const verificationDirs = (record: Record<string, unknown>): string[] => {
  const history = objectOf(record.history);
  if (history)
    return [
      objectOf(history.original)?.dir,
      objectOf(history.correction)?.dir,
      history.dir,
      objectOf(history.isolated)?.dir,
    ].filter(nonEmpty);
  return [
    record.dir,
    ...listOf(record, "rejectedDrafts").map((reply) => objectOf(reply)?.dir),
  ].filter(nonEmpty);
};

const invalidatedVerificationDirs = (stored: Record<string, unknown>) => {
  const record = objectOf(stored.verification);
  const dirs = listOf(stored, "invalidated_verification_dirs").filter(nonEmpty);
  if (record) dirs.push(...verificationDirs(record));
  return dirs;
};

export function integrationOutcome(receipt: Record<string, unknown>) {
  if (receipt.outcome === "repair" && receipt.passed === false) return "repair";
  if (
    receipt.outcome === "review" &&
    receipt.passed === true &&
    !receipt.staticFailure &&
    nonEmpty(receipt.evidence)
  )
    return "review";
  return null;
}

export function matchingIntegration(
  stored: Record<string, unknown>,
  session: unknown,
  checkpoint?: Record<string, unknown>,
) {
  const saved = checkpoint ?? objectOf(stored.integration);
  if (!saved || !nonEmpty(saved.dir)) return null;
  let text;
  try {
    text = readFileSync(join(saved.dir, ".git", "integration.json"), "utf8");
  } catch {
    return null;
  }
  const receipt = parseObject(text);
  const verification = objectOf(stored.verification);
  if (
    !receipt ||
    receipt.dir !== saved.dir ||
    receipt.tree !== saved.tree ||
    receipt.generation !== stored.agreement_generation ||
    receipt.seal !== verification?.seal ||
    receipt.base !== verification?.base ||
    receipt.session !== session ||
    !nonEmpty(receipt.tree) ||
    !nonEmpty(receipt.base)
  )
    return null;
  const intact =
    checkpoint?.digest !== undefined
      ? sha256(text) === checkpoint.digest
      : JSON.stringify(receipt) === JSON.stringify(saved);
  return intact ? receipt : null;
}

export function passedIntegration(
  stored: Record<string, unknown>,
  session: unknown,
  tree: string | null,
) {
  const receipt = matchingIntegration(stored, session);
  if (!receipt || receipt.tree !== tree) return null;
  return integrationOutcome(receipt) === "review" ? receipt : null;
}

export const appliedImplementation = (stored: Record<string, unknown>) => {
  const work = objectOf(stored.implement);
  const joined = matchingIntegration(stored, work?.session_id);
  if (joined) return { tree: joined.tree, base: joined.base };
  const tree = stored.delivered_implementation ?? work?.partial;
  return tree
    ? { tree, base: work?.base ?? objectOf(stored.verification)?.base }
    : {
        tree: stored.previous_implementation,
        base: stored.previous_implementation_base,
      };
};

export const invalidateWork = (
  stored: Record<string, unknown>,
  reason: "agreement" | "base",
  verification: unknown,
) => {
  const prior = objectOf(stored.verification);
  const unfinished = implementStateOf(stored) !== "finished";
  const applied = appliedImplementation(stored);
  const history = {
    reason,
    base: prior?.base ?? stored.base,
    issue_digest: stored.issue_digest,
    agreement_generation: stored.agreement_generation,
    implement: stored.implement,
    verification: prior,
    integration: stored.integration,
    ...(Array.isArray(stored.parallel_runs)
      ? { parallel_runs: stored.parallel_runs }
      : {}),
  };
  return {
    verification,
    parallel_runs: undefined,
    invalidated_verification_dirs: invalidatedVerificationDirs(stored),
    invalidated_work: [...listOf(stored, "invalidated_work"), history],
    agreement_generation: Number(stored.agreement_generation ?? 0) + 1,
    previous_implementation: applied.tree,
    previous_implementation_base: applied.base,
    ...(unfinished
      ? {
          implement: undefined,
          pending_implementation: undefined,
          delivered_implementation: undefined,
        }
      : {}),
  };
};

export type DesignInspection = { closedByMerge: () => boolean };

export const agreedIssueOf = (
  { issue, repository, issue_digest, base }: Launch,
  worktree: string,
  purpose?: "start" | "inspect" | DesignInspection,
): { found: ViewedIssue } | Problem => {
  const found = viewIssue(
    issue,
    repository,
    worktree,
    purpose === "start" ? purpose : undefined,
  );
  if (typeof found === "string")
    return { reason: "issue-unreadable", next: retryRead, detail: found };
  if (digestOf(found) === issue_digest) return { found };
  if (
    typeof purpose === "object" &&
    found.state === "CLOSED" &&
    digestOf({ ...found, state: "OPEN" }) === issue_digest &&
    purpose.closedByMerge()
  )
    return { found };
  let dirs: string[] = [];
  if (purpose !== "inspect" && typeof purpose !== "object") {
    const prepared = preparedAt(worktree);
    if (
      prepared?.launch.base === base &&
      prepared.launch.issue_digest === issue_digest
    ) {
      const { stored, launchPath } = prepared;
      const record = objectOf(stored.verification);
      dirs = invalidatedVerificationDirs(stored);
      if (record && !record.invalidated_digest) {
        writeLaunch(launchPath, {
          ...stored,
          ...invalidateWork(stored, "agreement", {
            base,
            invalidated_digest: issue_digest,
          }),
        });
      }
    }
  }
  let detail = `The title, body, or state of Issue #${issue} of ${repository} changed after the agreed version was recorded.`;
  if (dirs.length)
    detail += "\nInvalidated verification directories:\n" + dirs.join("\n");
  return requirementsChanged(detail, "execution");
};

const publishedCommitOf = (stored: Record<string, unknown>): string | null => {
  const published = lastOf(stored, "publications")?.commit;
  return nonEmpty(published) ? published : null;
};

export const commitOntoOf = (
  stored: Record<string, unknown>,
  { base }: Launch,
): string => publishedCommitOf(stored) ?? base;

export const uncommittedOf = (
  worktree: string,
): string | { unreadable: string } => {
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: worktree,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
  });
  if (status.status !== 0) return { unreadable: outputOf(status) };
  return status.stdout.trim();
};

export const commitAll = (
  worktree: string,
  onto: string,
  message: string,
  expectedTree: string,
): Problem | null => {
  const failed = (detail: string): Problem => ({
    reason: "commit-failed",
    next: retryCommit(worktree),
    detail,
  });
  const resolved = runQuiet(
    "git",
    ["rev-parse", "HEAD", "--path-format=absolute", "--git-path", "index"],
    worktree,
  );
  if (resolved.status !== 0) return failed(outputOf(resolved));
  const newline = resolved.stdout.indexOf("\n");
  if (newline <= 0) return failed("Cannot locate the worktree index.");
  const head = resolved.stdout.slice(0, newline);
  const index = resolved.stdout.slice(newline + 1).replace(/\n$/, "");
  if (!index) return failed("Cannot locate the worktree index.");
  const commit =
    head === onto
      ? ["commit", "-m", message]
      : ["commit", "--amend", "--no-edit"];
  const lock = index + ".lock";
  let locked = false;
  try {
    writeFileSync(lock, "", { flag: "wx" });
    locked = true;
    copyFileSync(index, lock);
    const { atime, mtimeMs } = statSync(index);
    utimesSync(lock, atime, Math.floor(mtimeMs) / 1000);
    const env = { ...process.env, GIT_INDEX_FILE: lock };
    const staged = spawnSync("git", ["add", "-A"], {
      cwd: worktree,
      encoding: "utf8",
      env,
    });
    if (staged.status !== 0) return failed(outputOf(staged));
    const prior = runQuiet(
      "git",
      ["diff", "--cached", "--quiet", "--ignore-submodules=none", head, "--"],
      worktree,
    );
    if (prior.status !== 0 && prior.status !== 1)
      return failed(outputOf(prior));
    const alreadyStaged =
      prior.status === 1 &&
      runQuiet(
        "git",
        [
          "diff",
          "--cached",
          "--quiet",
          "--ignore-submodules=none",
          expectedTree,
          "--",
        ],
        worktree,
      ).status === 0;
    if (
      git(["write-tree"], worktree, env) !== expectedTree ||
      treeHash(worktree) !== expectedTree
    )
      return {
        reason: "tree-changed",
        detail: "The working tree or staged tree changed before commit.",
        next: resumeWith(worktree),
      };
    if (prior.status === 0 || alreadyStaged) {
      renameSync(lock, index);
      locked = false;
    }
    const common = git(
      ["rev-parse", "--path-format=absolute", "--git-common-dir"],
      worktree,
    );
    if (!common) return failed("Cannot locate Git's common directory.");
    const scratch = createTempDir("launch-commit-");
    try {
      writeFileSync(join(scratch, "HEAD"), head + "\n");
      const candidate = {
        ...process.env,
        GIT_DIR: scratch,
        GIT_COMMON_DIR: common,
        GIT_WORK_TREE: worktree,
        GIT_INDEX_FILE: locked ? lock : index,
      };
      const ran = spawnSync("git", commit, {
        cwd: worktree,
        encoding: "utf8",
        env: candidate,
      });
      if (ran.status !== 0) return failed(outputOf(ran));
      const [oid, committedTree] =
        git(["rev-parse", "HEAD", "HEAD^{tree}"], worktree, candidate)?.split(
          "\n",
        ) ?? [];
      if (
        !oid ||
        committedTree !== expectedTree ||
        treeHash(worktree) !== expectedTree
      )
        return {
          reason: "tree-changed",
          detail: "Committed tree differs from the checked tree.",
          next: resumeWith(worktree),
        };
      const update = runQuiet(
        "git",
        ["update-ref", "-m", "launch: checked commit", "HEAD", oid, head],
        worktree,
      );
      if (update.status !== 0) return failed(outputOf(update));
    } finally {
      removeTempDir(scratch);
    }
    if (locked) {
      renameSync(lock, index);
      locked = false;
    }
  } catch (error) {
    return failed(String(error));
  } finally {
    if (locked) rmSync(lock, { force: true });
  }
  return null;
};

export type WorktreeState =
  | { done: true; head: string; tree: string }
  | { done: false; unreadable: boolean; detail: string; restackOnto?: string };

const unreadableOf = (worktree: string, output: string): WorktreeState => ({
  done: false,
  unreadable: true,
  detail: `git could not read the state of the worktree ${worktree}: ${output}`,
});

export const worktreeStateOf = (
  worktree: string,
  stored: Record<string, unknown>,
  launch: Launch,
): WorktreeState => {
  const uncommitted = uncommittedOf(worktree);
  if (typeof uncommitted !== "string")
    return unreadableOf(worktree, uncommitted.unreadable);
  if (uncommitted !== "") {
    return {
      done: false,
      unreadable: false,
      detail: `The worktree ${worktree} has uncommitted changes: ${oneLine(uncommitted)}`,
    };
  }
  const listed = runQuiet(
    "git",
    ["rev-list", "-n", "1", "--no-commit-header", "--format=%H %T %P", "HEAD"],
    worktree,
  );
  if (listed.status !== 0) return unreadableOf(worktree, outputOf(listed));
  const [head, tree, ...parents] = listed.stdout.trim().split(/\s+/);
  if (!head || !tree)
    return unreadableOf(
      worktree,
      `git rev-list printed no commit or tree for HEAD: ${outputOf(listed)}`,
    );
  const published = publishedCommitOf(stored);
  const onto = published ?? launch.base;
  if (head === published || (parents.length === 1 && parents[0] === onto))
    return { done: true, head, tree };
  const detail =
    head === onto
      ? `HEAD of the worktree ${worktree} is ${head}, the commit to stack the change on, so the change is not committed.`
      : `HEAD of the worktree ${worktree} is ${head}, which is neither the commit to stack the change on (${onto}) nor a single commit on top of it.`;
  return {
    done: false,
    unreadable: false,
    detail,
    restackOnto: head === onto ? undefined : onto,
  };
};

export const notDoneOf = (
  worktree: string,
  state: WorktreeState,
  canContinue = true,
): Problem | null =>
  state.done
    ? null
    : {
        reason: "not-done",
        detail: state.detail,
        next:
          canContinue && !state.unreadable ? resumeWith(worktree) : undefined,
      };

const PUSH_PERMISSIONS = ["ADMIN", "MAINTAIN", "WRITE"];

export const publishTargetOf = (
  repository: string,
  repo: string,
): { defaultBranch: string } | Problem => {
  const info = repositoryInfoOf(repository, repo);
  if ("reason" in info) return info;
  const { viewerPermission, defaultBranch } = info;
  if (
    typeof viewerPermission !== "string" ||
    !PUSH_PERMISSIONS.includes(viewerPermission)
  ) {
    const permission =
      typeof viewerPermission === "string" && viewerPermission !== ""
        ? viewerPermission
        : "unknown";
    return {
      reason: "no-permission",
      next: fixAccess,
      detail: `The permission of the gh user on ${repository} is ${permission}, which cannot push.`,
    };
  }
  if (typeof defaultBranch === "string" && BRANCH_NAME.test(defaultBranch))
    return { defaultBranch };
  return {
    reason: "repo-unreadable",
    next: fixAccess,
    detail: `gh returned no default branch name for the repository ${repository}: ${info.output}`,
  };
};

export const launchOf = (value: unknown): Launch | null => {
  const fields = objectOf(value);
  if (!fields) return null;
  const { issue, repository, branch, base, base_branch, issue_digest } = fields;
  if (
    !Number.isInteger(issue) ||
    !nonEmpty(repository) ||
    !nonEmpty(branch) ||
    !nonEmpty(base) ||
    !nonEmpty(base_branch)
  )
    return null;
  if (!isDigest(issue_digest)) return null;
  const session = objectOf(fields.implement)?.session_id;
  if (!isProvider(fields.provider)) {
    if (fields.provider !== undefined || nonEmpty(session)) return null;
  } else if (
    nonEmpty(session) &&
    countsTokens(fields.provider) &&
    implementStateOf(fields) === "finished" &&
    !objectOf(objectOf(fields.thread_usage)?.[session])
  )
    return null;
  const check = lastOf(fields, "checks");
  if (check?.outcome === "failed" && !nonEmpty(check.action)) return null;
  const restrictions: Restrictions = {};
  for (const key of [
    "no_publish",
    "check_required",
    "capture_required",
  ] as const) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean")
      return null;
    if (fields[key]) restrictions[key] = true;
  }
  return {
    ...restrictions,
    issue: issue as number,
    repository,
    branch,
    base,
    base_branch,
    issue_digest,
  };
};

export type Provider = "claude" | "codex" | "agy";

const PROVIDERS: readonly Provider[] = ["claude", "codex", "agy"];

export const countsTokens = (provider: string) => provider !== "claude";

export const isProvider = (value: unknown): value is Provider =>
  PROVIDERS.includes(value as Provider);

export interface WorktreeCall {
  runId?: string;
  restrictions?: Restrictions;
  bodyDigest?: string;
  mediaChecked?: string;
  worktree: string;
  model?: string;
  effort?: string;
  fresh?: boolean;
  resumePartial?: string;
  provider?: Provider;
}

export interface ChildCall extends WorktreeCall {
  provider: Provider;
}

export interface Prepared {
  gate: GateLocation;
  launchPath: string;
  stored: Record<string, unknown>;
  launch: Launch;
}

export type ResumedRound =
  | { action: "repair"; reviewRound: unknown; targets: unknown[] }
  | { action: "reread" }
  | { action: "continue"; failed?: Record<string, unknown> };

export type SavedWork = Pick<Prepared, "stored" | "launch">;
export const hasPendingImplementation = (stored: Record<string, unknown>) =>
  !!stored.pending_implementation;

export function pendingImplementation({ stored, launch }: SavedWork) {
  const implementation = objectOf(stored.implement);
  const saved = stored.pending_implementation ?? implementation?.pending;
  const answer = objectOf(saved);
  const reusable =
    implementation?.agreement_generation === stored.agreement_generation &&
    implementation?.issue_digest === launch.issue_digest &&
    nonEmpty(answer?.session_id) &&
    answer.session_id === implementation?.session_id
      ? answer
      : null;

  return { saved, reusable };
}

export function pendingWork({ stored, launch }: SavedWork) {
  const implemented = objectOf(stored.implement)?.session_id;
  function read(pending: Record<string, unknown> | null, held = false) {
    const round = held ? { action: "reread" } : objectOf(pending?.round);
    const reply = objectOf(pending?.reply);
    if (
      !pending ||
      !round ||
      (round.action !== "reread" &&
        round.action !== "repair" &&
        round.action !== "continue") ||
      !stored.verification ||
      pending.base !== launch.base ||
      pending.issue_digest !== launch.issue_digest ||
      pending.agreement_generation !== stored.agreement_generation ||
      pending.implemented !== implemented ||
      !reply ||
      !nonEmpty(reply.session_id)
    )
      return null;
    return {
      round: round as ResumedRound,
      reply,
      before: nonEmpty(pending.before) ? pending.before : null,
      record: pending,
    };
  }
  const turn = read(objectOf(stored.pending_turn));
  const held = objectOf(stored.pending_reread);
  const rereading = turn?.round.action === "reread";
  return {
    turn: rereading ? null : turn,
    reread: held ? read(held, true) : rereading ? turn : null,
  };
}

export const preparedAt = (worktree: string): Prepared | null => {
  const gate = gateAt(worktree);
  const launchPath = gate ? join(gate.dir, LAUNCH_FILE) : "";
  const stored = gate ? objectOf(readJson(launchPath)) : null;
  const launch = launchOf(stored);
  return gate && stored && launch ? { gate, launchPath, stored, launch } : null;
};

export const notPrepared = (worktree: string): Problem => ({
  reason: "not-prepared",
  detail: `${worktree} has no launch.json that prepare wrote.`,
  next: guide("verify", "initial-start"),
});

type ImplementState = "none" | "unfinished" | "finished";

export const implementStateOf = (
  stored: Record<string, unknown>,
): ImplementState => {
  const record = objectOf(stored.implement);
  if (!nonEmpty(record?.session_id)) return "none";
  return typeof record?.at === "string" && !hasPendingImplementation(stored)
    ? "finished"
    : "unfinished";
};

export const finishedSessionOf = (
  stored: Record<string, unknown>,
): string | null =>
  implementStateOf(stored) === "finished"
    ? (objectOf(stored.implement)?.session_id as string)
    : null;

const notImplemented = (
  worktree: string,
  stored: Record<string, unknown>,
): string =>
  implementStateOf(stored) === "none"
    ? `launch.json of ${worktree} has no implement.session_id.`
    : `The implementing session of ${worktree} has not finished.`;

export const recordedProviderOf = (
  stored: Record<string, unknown>,
): Provider | null => (isProvider(stored.provider) ? stored.provider : null);

const providerFromEnv = (): Provider => {
  if ((process.env.CODEX_THREAD_ID ?? "") !== "") return "codex";
  return (process.env.ANTIGRAVITY_CONVERSATION_ID ?? "") !== ""
    ? "agy"
    : "claude";
};

export const chosenProviderOf = (given: Provider | undefined): Provider =>
  given ?? providerFromEnv();

export const providerOf = (
  call: WorktreeCall,
  stored: Record<string, unknown>,
): Provider | Problem => {
  const recorded = recordedProviderOf(stored);
  if (recorded === null) return chosenProviderOf(call.provider);
  if (call.provider === undefined || call.provider === recorded)
    return recorded;
  return {
    reason: "provider-mismatch",
    next: recoverWith(
      call.worktree,
      "fresh",
      "provider-reset",
      "ask",
      "--provider",
      call.provider,
    ),
    detail: `launch.json of ${call.worktree} records the provider ${recorded}, and --provider asks for ${call.provider}.`,
  };
};

interface Implemented extends Prepared {
  implemented: string;
}

export const implementedAt = (worktree: string): Implemented | Problem => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  const implemented = finishedSessionOf(prepared.stored);
  if (implemented === null)
    return {
      reason: "not-implemented",
      next: resumeWith(worktree),
      detail: notImplemented(worktree, prepared.stored),
    };
  return { ...prepared, implemented };
};

export let holding: Holding | null = null;

export const setHolding = (held: Holding | null): void => {
  holding = held;
};

export function errorMessage(error: unknown): string {
  if (Error.isError(error)) return error.message;
  const message = objectOf(error)?.message;
  return typeof message === "string" ? message : String(error);
}

export const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
