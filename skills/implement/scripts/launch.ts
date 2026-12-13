#!/usr/bin/env bun
/// <reference types="node" />
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { isAbsolute, join } from "node:path";
import { gateLocation, git, LAUNCH_FILE } from "../../_lib/gate_record.ts";
import { endAll } from "./claude-child.ts";
import { removeSchemaDirs } from "./codex-child.ts";
import { type HolderStop, hold } from "./holders.ts";
import { isMainModule } from "../../_lib/entry-point.ts";
import { digestOf, gateAt, isDigest, isProvider, type Launch, publishTargetOf, REMOTE, remoteRepository, type Result, runnerOf, setHolding, stopped, openIssueOf, type WorktreeCall, writeLaunch } from "./launch-state.ts";
import { capture, endCapture, filesOf } from "./capture.ts";
import { checkCommandOf } from "./check.ts";
import { endProofs } from "./proof.ts";
import { agree, continueWork, implement, inspect, repair, reread, review, runFields, runProviderOf, runRounds } from "./rounds.ts";
import { body, publish, publishable, published, ready } from "./publish.ts";
import { sweepAgeOf, sweepPlacesOf, sweepTempDirs } from "./sweep-temp-dirs.ts";

const DESCRIPTION = /^[a-z0-9]+(-[a-z0-9]+){1,3}$/;

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

type Flags = Record<string, string>;

const readFlags = (argv: string[], allowed: readonly string[], switches: readonly string[] = []): Flags | null => {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; ) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (Object.hasOwn(flags, name)) return null;
    if (switches.includes(name)) {
      flags[name] = "";
      index += 1;
      continue;
    }
    if (!allowed.includes(name) || value === undefined || value === "") return null;
    flags[name] = value;
    index += 2;
  }
  return flags;
};

const runShown = (file: string, args: string[], cwd: string): SpawnSyncReturns<Buffer> =>
  spawnSync(file, args, { cwd, stdio: ["ignore", 2, 2] });

const exitOf = (run: SpawnSyncReturns<Buffer>): string =>
  `exited ${run.status ?? run.error?.message ?? run.signal}; its output is on stderr`;

const descriptionOf = (title: string): string | null => {
  const words = (title.replace(/^\[\w+\]/, "").toLowerCase().match(/[a-z0-9]+/g) ?? []).slice(0, 4);
  return words.length >= 2 ? words.join("-") : null;
};

const fetchSubmodules = (worktree: string): string | null => {
  if (!existsSync(join(worktree, ".gitmodules"))) return null;
  const run = runShown("git", ["submodule", "update", "--init", "--recursive"], worktree);
  return run.status === 0 ? null : `git submodule update --init --recursive ${exitOf(run)}`;
};

const installDependencies = (worktree: string): string | null => {
  const runner = runnerOf(worktree);
  if (runner === null) return null;
  const run = runShown(runner.file, runner.install, worktree);
  return run.status === 0 ? null : `${[runner.file, ...runner.install].join(" ")} ${exitOf(run)}`;
};

interface PrepareCall {
  repo: string;
  issue: number;
  description: string | undefined;
  capture: boolean;
  base?: string;
}

interface Plan {
  repository: string;
  baseBranch: string;
  branch: string;
  worktree: string;
  issueDigest: string;
}

const prepareCall = (argv: string[]): PrepareCall | null => {
  const flags = readFlags(argv, ["--repo", "--issue", "--description", "--base"], ["--capture"]);
  if (flags === null) return null;
  const call = {
    repo: flags["--repo"] ?? "",
    issue: Number(flags["--issue"]),
    description: flags["--description"],
    base: flags["--base"],
    capture: "--capture" in flags,
  };
  const fits =
    isAbsolute(call.repo) &&
    (call.base === undefined || /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(call.base)) &&
    /^[1-9]\d*$/.test(flags["--issue"] ?? "") &&
    (call.description === undefined || DESCRIPTION.test(call.description));
  return fits ? call : null;
};

const prepareStop = (issue: number, reason: string, detail: string): Result =>
  stopped("prepare", reason, detail, { issue });

const planOf = ({ repo, issue, description }: PrepareCall): Plan | Result => {
  const source = remoteRepository(repo);
  if ("reason" in source) return prepareStop(issue, source.reason, source.detail);
  const { repository } = source;
  const opened = openIssueOf(issue, repository, repo);
  if ("reason" in opened) return prepareStop(issue, opened.reason, opened.detail);
  const { found, type } = opened;
  const words = description ?? descriptionOf(found.title);
  if (words === null) {
    return prepareStop(issue, "no-description", `The title of Issue #${issue} has fewer than 2 English words; pass --description.`);
  }
  const target = publishTargetOf(repository, repo);
  if ("reason" in target) return prepareStop(issue, target.reason, target.detail);
  const branch = `${type}/${issue}-${words}`;
  const worktree = join(repo, ".claude", "worktrees", `implement-${issue}`);
  return { repository, baseBranch: target.defaultBranch, branch, worktree, issueDigest: digestOf(found) };
};

const fetchBase = (repo: string, branch: string) => {
  const ref = `refs/remotes/${REMOTE}/${branch}`;
  const fetched = runShown("git", ["-C", repo, "fetch", REMOTE, `refs/heads/${branch}:${ref}`], repo);
  const base = fetched.status === 0 ? git(["rev-parse", "--verify", `${ref}^{commit}`], repo) : null;
  return base ?? { reason: "fetch-failed", detail: `git fetch ${REMOTE} ${branch} ${exitOf(fetched)}; no verified commit.` };
};

const preflight = (argv: string[]): Result | null => {
  const directory = readFlags(argv, ["--repo"])?.["--repo"];
  if (!directory) return null;
  const repo = git(["rev-parse", "--show-toplevel"], directory);
  if (!repo) return stopped("preflight", "repo-unreadable", `No worktree at ${directory}.`);
  const source = remoteRepository(repo);
  if ("reason" in source) return stopped("preflight", source.reason, source.detail);
  const target = publishTargetOf(source.repository, repo);
  if ("reason" in target) return stopped("preflight", target.reason, target.detail);
  const base = fetchBase(repo, target.defaultBranch);
  if (typeof base !== "string") return stopped("preflight", base.reason, base.detail);
  const files = filesOf(repo, base);
  if (!files) return stopped("preflight", "fetch-failed", `Cannot list files of ${base}.`);
  return { action: "preflight", ok: true, repo, repository: source.repository, base_branch: target.defaultBranch, base, check: checkCommandOf(repo, { sha: base, files }) };
};

const createWorktree = ({ repo, issue, base: expected }: PrepareCall, { baseBranch, branch, worktree }: Plan): string | Result => {
  const base = fetchBase(repo, baseBranch);
  if (typeof base !== "string") return prepareStop(issue, base.reason, base.detail);
  if (expected && base !== expected) return prepareStop(issue, "base-changed", `Expected ${expected}, found ${base}. Repeat preflight.`);
  if (git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo) !== null) {
    return prepareStop(issue, "branch-exists", `The branch ${branch} already exists in ${repo}.`);
  }
  if (existsSync(worktree)) return prepareStop(issue, "worktree-exists", `${worktree} already exists.`);
  const added = runShown("git", ["-C", repo, "worktree", "add", "-b", branch, worktree, base], repo);
  if (added.status === 0 && git(["rev-parse", "HEAD"], worktree) === base) return base;
  return prepareStop(issue, "worktree-failed", `git worktree add for ${branch} at ${worktree} ${exitOf(added)}.`);
};

const prepare = (argv: string[]): Result | null => {
  const call = prepareCall(argv);
  if (call === null) return null;
  const { uid } = userInfo();
  sweepTempDirs({
    places: sweepPlacesOf(process.env.LAUNCH_SWEEP_PLACES),
    now: Date.now(),
    ageMs: sweepAgeOf(process.env.LAUNCH_SWEEP_AGE_MS),
    uid,
  });
  const plan = planOf(call);
  if ("ok" in plan) return plan;
  const base = createWorktree(call, plan);
  if (typeof base !== "string") return base;
  const { issue } = call;
  const { repository, baseBranch, branch, worktree, issueDigest } = plan;
  const kept = `The worktree ${worktree} and the branch ${branch} are left in place.`;
  const submoduleFailure = fetchSubmodules(worktree);
  if (submoduleFailure !== null) return prepareStop(issue, "submodule-failed", `${submoduleFailure}. ${kept}`);
  const installFailure = installDependencies(worktree);
  if (installFailure !== null) return prepareStop(issue, "install-failed", `${installFailure}. ${kept}`);
  const gate = gateLocation(worktree);
  if (gate === null) return prepareStop(issue, "worktree-failed", `git could not locate the record directory of ${worktree}. ${kept}`);
  mkdirSync(gate.dir, { recursive: true });
  const launch: Launch = { issue, repository, branch, base, base_branch: baseBranch, issue_digest: issueDigest, ...(call.capture ? { capture_required: true } : {}) };
  writeLaunch(join(gate.dir, LAUNCH_FILE), launch);
  return { action: "prepare", ok: true, issue, branch, worktree, base, ...(call.capture ? { capture_script: join(gate.dir, "capture.ts") } : {}) };
};

const WORKTREE_FLAGS = ["--worktree"];
const CHILD_FLAGS = [...WORKTREE_FLAGS, "--model", "--effort", "--provider"];
const FLAG_USAGE: Record<string, string> = {
  "--body-digest": "--body-digest <sha256>",
  "--worktree": "--worktree <abs path>",
  "--model": "[--model <name>]",
  "--effort": "[--effort <level>]",
  "--provider": "[--provider claude|codex|agy]",
  "--fresh": "[--fresh]",
};

interface HeldAction {
  flags: readonly string[];
  switches?: readonly string[];
  act: (call: WorktreeCall) => Result | Promise<Result>;
  starts?: true;
}

const ENDS = [endAll, removeSchemaDirs, endCapture, endProofs];

const HELD_ACTIONS: Record<string, HeldAction> = {
  implement: { flags: CHILD_FLAGS, switches: ["--fresh"], act: implement, starts: true },
  review: { flags: CHILD_FLAGS, act: review, starts: true },
  repair: { flags: CHILD_FLAGS, act: repair, starts: true },
  inspect: { flags: WORKTREE_FLAGS, act: inspect },
  agree: { flags: WORKTREE_FLAGS, act: agree },
  reread: { flags: CHILD_FLAGS, act: reread, starts: true },
  continue: { flags: CHILD_FLAGS, act: continueWork, starts: true },
  run: { flags: CHILD_FLAGS, act: runRounds, starts: true },
  publishable: { flags: WORKTREE_FLAGS, act: publishable },
  published: { flags: WORKTREE_FLAGS, act: published, starts: true },
  body: { flags: WORKTREE_FLAGS, act: body },
  capture: { flags: WORKTREE_FLAGS, act: capture, starts: true },
  ready: { flags: WORKTREE_FLAGS, act: ready, starts: true },
  publish: { flags: [...WORKTREE_FLAGS, "--body-digest"], act: publish, starts: true },
};

const USAGE = "usage: launch.ts prepare --repo <abs path> --issue <number> [--base <sha>] [--description <words>] [--capture]\n" +
  "       launch.ts preflight --repo <path>\n" +
  Object.entries(HELD_ACTIONS).map(([name, { flags, switches = [] }]) => {
    const options = [...flags, ...switches].map((flag) => FLAG_USAGE[flag]).join(" ");
    return `       launch.ts ${name} ${options}\n`;
  }).join("");

const worktreeCall = (argv: string[], spec: HeldAction): WorktreeCall | null => {
  const flags = readFlags(argv, spec.flags, spec.switches);
  const worktree = flags?.["--worktree"];
  if (!flags || !worktree || !isAbsolute(worktree)) return null;
  const effort = flags["--effort"];
  if (effort !== undefined && !EFFORTS.includes(effort)) return null;
  const provider = flags["--provider"];
  if (provider !== undefined && !isProvider(provider)) return null;
  const bodyDigest = flags["--body-digest"];
  if (spec.flags.includes("--body-digest") && !isDigest(bodyDigest)) return null;
  return { worktree, bodyDigest, model: flags["--model"], effort, fresh: Object.hasOwn(flags, "--fresh"), provider };
};

const gateDirOf = (worktree: string): string | null => {
  const gate = gateAt(worktree);
  return gate !== null && statSync(gate.dir, { throwIfNoEntry: false })?.isDirectory() ? gate.dir : null;
};

const holderStopped = (action: string, call: WorktreeCall, { reason, detail, holder }: HolderStop): Result => {
  const extra = action === "run" ? runFields(call.worktree, [], runProviderOf(call)) : {};
  return stopped(action, reason, detail, holder === undefined ? extra : { ...extra, holder });
};

const actOn = async (action: string, argv: string[]): Promise<Result | null> => {
  if (action === "preflight") return preflight(argv);
  if (action === "prepare") return prepare(argv);
  if (!Object.hasOwn(HELD_ACTIONS, action)) return null;
  const spec = HELD_ACTIONS[action];
  const call = worktreeCall(argv, spec);
  if (call === null) return null;
  const gateDir = gateDirOf(call.worktree);
  if (gateDir === null) return spec.act(call);
  const held = hold(gateDir, action, call.worktree);
  if ("reason" in held) return holderStopped(action, call, held);
  setHolding(held);
  const result = await spec.act(call);
  held.release();
  return result;
};

export async function launch(argv: string[]): Promise<number> {
  const [action, ...rest] = argv;
  if (Object.hasOwn(HELD_ACTIONS, action) && HELD_ACTIONS[action].starts) {
    const handler = () => {
      for (const end of ENDS) end();
      process.exit(143);
    };
    for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, handler);
  }
  const result = await actOn(action ?? "", rest);
  if (result === null) {
    process.stderr.write(USAGE);
    return 2;
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return result.ok ? 0 : 1;
}

if (isMainModule(import.meta.url)) process.exitCode = await launch(process.argv.slice(2));
