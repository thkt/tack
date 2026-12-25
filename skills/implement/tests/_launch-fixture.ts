/// <reference types="node" />
import { realGit } from "../../_lib/tests/_real-git.ts";
import type {
  LaunchStep,
  PrepareOptions,
  WorktreeStep,
} from "./_launch-step.ts";
import { snapshotFixture } from "../../_lib/tests/_snapshot-fixture.ts";
import { reportSchema } from "../scripts/prompts.ts";
import { panelContext, sealPanel } from "../scripts/decisions.ts";
import assert from "node:assert/strict";
import test from "node:test";
import {
  type SpawnSyncReturns,
  execFileSync,
  spawn,
  spawnSync,
} from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// @ts-expect-error
// oxlint-disable-next-line no-restricted-imports
import { afterAll, setDefaultTimeout } from "bun:test";

const HERE = import.meta.dirname;

export const SCRIPT = join(HERE, "..", "scripts", "launch.ts");

export const ISSUE = 42;

export const FEATURE_TITLE =
  "[Feature] publish_gate.ts が、サブシェルの中の公開を見つける";

export const SCOPE_LINE = "README.md must contain `publish_gate.ts`";

export const ISSUE_REPLY = {
  comments: [],
  number: ISSUE,
  url: `https://github.com/owner/repo/issues/${ISSUE}`,
  title: FEATURE_TITLE,
  body: `## 範囲\n\n- ${SCOPE_LINE}`,
  state: "OPEN",
};

export const REPO_REPLY = {
  nameWithOwner: "owner/repo",
  viewerPermission: "WRITE",
  defaultBranchRef: { name: "main" },
};

export const remotesOf = (
  name: string,
  fetchUrl: string,
  pushUrl = fetchUrl,
): string => `${name}\t${fetchUrl} (fetch)\n${name}\t${pushUrl} (push)\n`;

const DEFAULT_REMOTES = remotesOf(
  "origin",
  "https://github.com/owner/repo.git",
);

export const sha256 = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

export const digestOf = ({
  title,
  body,
  state,
}: Record<string, unknown>): string =>
  sha256(JSON.stringify([title, body, state]));

export function isolatedEnv(
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "launch-test",
    GIT_AUTHOR_EMAIL: "launch-test@example.invalid",
    GIT_COMMITTER_NAME: "launch-test",
    GIT_COMMITTER_EMAIL: "launch-test@example.invalid",
    LAUNCH_SWEEP_PLACES: "",
  };
  for (const key of [
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_WORK_TREE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_COMMON_DIR",
    "GH_HOST",
    "CODEX_THREAD_ID",
    "ANTIGRAVITY_CONVERSATION_ID",
    "ANTIGRAVITY_AGENT",
  ]) {
    delete env[key];
  }
  return { ...env, ...extra };
}

export function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    env: isolatedEnv(),
    encoding: "utf8",
  });
  assert.equal(
    result.status,
    0,
    `git ${args.join(" ")} failed: ${result.stderr}`,
  );
  return result.stdout.trim();
}

export function commitFile(repo: string, name: string, content: string): void {
  writeFileSync(join(repo, name), content);
  git(repo, "add", name);
  git(repo, "commit", "-q", "-m", `add ${name}`);
}

export interface Fixture {
  root: string;
  origin: string;
  repo: string;
  bin: string;
  logs: string;
  builtBodies?: ReadonlyMap<string, string>;
}

const createdRoots: string[] = [];

const templates = new Map<string, () => Fixture>();
export interface PlannedFixture extends Fixture {
  plan: Record<string, unknown> & { next: { args: string[] } };
}
type Snapshot<T extends Fixture> = {
  fixture: T;
  restore: ReturnType<typeof snapshotFixture>;
};
const activeSnapshots = new Set<Map<string, Snapshot<Fixture>>>();

export function useLaunchFixture(): void {
  setDefaultTimeout(300_000);
  afterAll(() => {
    for (const root of createdRoots.splice(0))
      rmSync(root, { recursive: true, force: true });
    templates.clear();
    for (const snapshots of activeSnapshots) snapshots.clear();
    activeSnapshots.clear();
  });
}

function newRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "launch-")));
  createdRoots.push(root);
  return root;
}

const layoutOf = (root: string): Fixture => ({
  root,
  origin: join(root, "origin.git"),
  repo: join(root, "repo"),
  bin: join(root, "bin"),
  logs: join(root, "logs"),
});

export function replayFixture<
  A extends (string | boolean | Record<string, string> | undefined)[],
  T extends Fixture,
>(build: (...args: A) => T) {
  const snapshots = new Map<string, Snapshot<T>>();
  return (...args: A): T => {
    const key = JSON.stringify([tmpdir(), ...args]);
    let saved = snapshots.get(key);
    if (saved) {
      const { root } = saved.fixture;
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { mode: 0o700 });
      saved.restore(root);
    } else {
      const fixture = build(...args);
      saved = { fixture, restore: snapshotFixture(fixture.root) };
      snapshots.set(key, saved);
      activeSnapshots.add(snapshots);
    }
    const copy = { ...saved.fixture };
    if ("plan" in copy) copy.plan = structuredClone(copy.plan);
    return copy;
  };
}

export function assertPlan(result: SpawnSyncReturns<string>) {
  const plan = assertSucceeded(result) as PlannedFixture["plan"];
  assert.ok(
    Array.isArray(plan.next?.args) &&
      plan.next.args.length > 0 &&
      plan.next.args.every((arg) => typeof arg === "string"),
    result.stdout,
  );
  return plan;
}

export function plannedFixture(f: Fixture): PlannedFixture {
  const plan = assertPlan(
    run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
  );
  return { ...f, plan };
}

export function planFor(f: Fixture) {
  return plannedFixture(f).plan.next.args;
}

export const startIssue = (f: Fixture) => run(f, planFor(f));

export function prepareVerification(fixture: Fixture) {
  const started = plannedFixture(fixture);
  const { plan } = started;
  assertSucceeded(
    prepare(started, {
      base: String(plan.base),
      restrictions: { no_publish: true },
      expected: {
        repository: String(plan.repository),
        issueDigest: String(plan.issue_digest),
        verification: plan.verification,
      },
    }),
  );
  return started;
}

function copierOf(template: Fixture): () => Fixture {
  const launches: string[] = [];
  const restore = snapshotFixture(template.root, (suffix) => {
    if (suffix.endsWith("/agent-gate/launch.json")) launches.push(suffix);
  });
  return () => {
    const copy = layoutOf(newRoot());
    restore(copy.root);
    for (const suffix of launches) {
      const path = copy.root + suffix;
      const stored = JSON.parse(readFileSync(path, "utf8"));
      for (const review of stored.reviews ?? []) {
        const { panel_seal, ...original } = review;
        if (review.empty_seal)
          review.empty_seal = panelContext(worktreeOf(copy), stored, review);
        if (panel_seal)
          review.panel_seal = sealPanel(worktreeOf(copy), stored, original);
      }
      if (stored.reviews?.some((r: Stored) => r.panel_seal || r.empty_seal))
        writeFileSync(path, JSON.stringify(stored, null, 2) + "\n");
    }
    return { ...copy, builtBodies: template.builtBodies };
  };
}

export function reused<A extends unknown[]>(
  name: string,
  build: (...args: A) => Fixture,
): (...args: A) => Fixture {
  return (...args) => {
    const key = JSON.stringify([tmpdir(), name, args]);
    const copy = templates.getOrInsertComputed(key, () =>
      copierOf(build(...args)),
    );
    return copy();
  };
}

const FAKE_ADAPTER_SOURCE = `import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
const ran = spawnSync(join(dirname(process.argv[1]), "fake-capture"), process.argv.slice(2), { stdio: "inherit" });
if (ran.signal) process.kill(process.pid, ran.signal);
process.exit(ran.status ?? 1);
`;

export const fixture = reused(
  "fixture",
  (config: Record<string, unknown> | null = null): Fixture => {
    if (config !== null) {
      const f = fixture();
      commitFile(f.repo, ".dotagents.json", `${JSON.stringify(config)}\n`);
      git(f.repo, "push", "-q", "origin", "main");
      return f;
    }
    const f = layoutOf(newRoot());
    mkdirSync(join(f.bin, "remote"), { recursive: true });
    mkdirSync(f.logs);
    git(f.root, "init", "--template=", "-q", "--bare", "-b", "main", f.origin);
    git(f.origin, "config", "receive.autogc", "false");
    git(
      f.root,
      "clone",
      "--template=",
      "-c",
      "maintenance.auto=false",
      "-q",
      f.origin,
      f.repo,
    );
    mkdirSync(join(f.repo, ".git", "hooks"));
    commitFile(f.repo, "README.md", "readme\n");
    commitFile(f.repo, "base.txt", "base\n");
    git(f.repo, "push", "-q", "origin", "main");
    fakeGh(f, ISSUE_REPLY);
    fakeGit(f, DEFAULT_REMOTES);
    writeFileSync(join(f.bin, FAKE_ADAPTER), FAKE_ADAPTER_SOURCE);
    return f;
  },
);

const GH_REPLY = "gh-reply.json";

const GIT_REMOTES = "git-remotes.txt";

const GH_PULLS_ARGS = "gh-pulls-args";

export const ghReplyPath = (f: Fixture): string => join(f.logs, GH_REPLY);

const remotesPath = (f: Fixture): string => join(f.logs, GIT_REMOTES);

const FAIL = "echo 'not found' >&2\nexit 1\n";

const onAdjacent = (first: string, second: string, body: string): string =>
  `prev=""\nfor arg in "$@"; do\n  if [ "$prev" = "${first}" ] && [ "$arg" = "${second}" ]; then\n${body}  fi\n  prev="$arg"\ndone\n`;

export const ghPullsArgsPath = (f: Fixture): string =>
  join(f.logs, GH_PULLS_ARGS);

interface ApiReplies {
  user?: string | null;
  pulls?: string | null;
}

const onPulls = (body: string): string =>
  `api=""\npulls=""\nfor arg in "$@"; do\n  [ "$arg" = "api" ] && api=1\n  case "$arg" in */pulls) pulls=1 ;; esac\ndone\nif [ -n "$api" ] && [ -n "$pulls" ]; then\n${body}fi\n`;

export function fakeGh(
  f: Fixture,
  reply: Record<string, unknown> | null,
  repoReply: Record<string, unknown> | null = REPO_REPLY,
  { user = "launch-test\n", pulls = "[]" }: ApiReplies = {},
): void {
  function answer(
    name: string,
    value: string | Record<string, unknown> | null,
  ): string {
    if (value === null) return FAIL;
    writeFileSync(
      join(f.logs, name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
    return reply === null ? FAIL : `exec cat "$LOGS/${name}"\n`;
  }
  const userBody = answer("gh-user-reply.txt", user);
  const pullsBody = `printf '%s\\n' "$@" > "$LOGS/${GH_PULLS_ARGS}"\n${answer("gh-pulls-reply.json", pulls)}`;
  const repoBody = answer("gh-repo-reply.json", repoReply);
  if (reply !== null) writeFileSync(ghReplyPath(f), JSON.stringify(reply));
  const body = reply === null ? FAIL : `exec cat "$LOGS/${GH_REPLY}"\n`;
  const script = `#!/bin/sh\n${onAdjacent("api", "user", userBody)}${onPulls(pullsBody)}${onAdjacent("repo", "view", repoBody)}${body}`;
  executable(f, "gh", script);
  const fixed = join(f.logs, "fixed-gh");
  if (reply && repoReply && user !== null && pulls !== null)
    writeFileSync(fixed, script);
  else rmSync(fixed, { force: true });
}

export function fakeGit(f: Fixture, remotes: string | null): void {
  if (remotes === null) rmSync(remotesPath(f), { force: true });
  else writeFileSync(remotesPath(f), remotes);
  interceptGit(f, "", "remote/git");
  writeFileSync(
    join(f.logs, "fixed-remote"),
    readFileSync(join(f.bin, "remote/git")),
  );
}

export function interceptGit(f: Fixture, before: string, name = "git"): void {
  const answer = `if [ -f "$LOGS/${GIT_REMOTES}" ]; then exec cat "$LOGS/${GIT_REMOTES}"; fi\nexit 1\n`;
  executable(
    f,
    name,
    `#!/bin/sh\n${before}\n${onAdjacent("remote", "-v", answer)}exec '${realGit}' "$@"\n`,
  );
}

export function executable(f: Fixture, name: string, source: string): void {
  rmSync(join(f.bin, "commands", name), { force: true });
  writeFileSync(join(f.bin, name), source, { mode: 0o755 });
}

const shellClaude =
  (prefix: string) =>
  (f: Fixture, body: string): void => {
    const call = prefix ? `echo call >> "$LOGS/${prefix}calls"\n` : "";
    executable(
      f,
      "claude",
      `#!/bin/sh
${call}pwd -P > "$LOGS/${prefix}cwd"
printf '%s\\n' "$@" > "$LOGS/${prefix}args"
prompt_file="$LOGS/${prefix}stdin"
if test -f "$LOGS/improvement-votes" && test -n "$TACK_LAUNCH_SIDE"; then prompt_file="$prompt_file-$$"; fi
cat > "$prompt_file"
${body}`,
    );
  };

export const fakeClaude = shellClaude("");
export const fakeRepairer = shellClaude("repair-");
export const fakeRereader = shellClaude("reread-");
export const fakeContinuer = shellClaude("continue-");

export const SESSION_REPLY = `echo '{"type":"result","session_id":"s-1","result":"finished","total_cost_usd":0.5,"duration_ms":1200}'\n`;

export const SESSION_CHANGE = "echo change >> CHANGE.md\n";

export const FAKE_ADAPTER = "fake-adapter.mjs";

export const launchEnv = (
  f: Fixture,
  extra: Record<string, string> = {},
  remote = true,
): NodeJS.ProcessEnv =>
  isolatedEnv({
    PATH: `${f.bin}/commands:${f.bin}:${remote ? f.bin + "/remote:" : ""}${process.env.PATH}`,
    LOGS: f.logs,
    NODE: process.execPath,
    BUN_JSC_useJIT: process.env.BUN_JSC_useJIT ?? "false",
    LAUNCH_CAPTURE_ADAPTER: join(f.bin, FAKE_ADAPTER),
    ...extra,
  });

type Options = Omit<WorktreeStep, "action" | "worktree">;

export const stepArgs = (args: LaunchStep) => [
  join(HERE, "_launch-step.ts"),
  JSON.stringify(args),
];

export function run(
  f: Fixture,
  args: LaunchStep | string[],
  env: Record<string, string> = {},
): SpawnSyncReturns<string> {
  const options = { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 } as const;
  const custom = existsSync(join(f.bin, "git"));
  const cli = Array.isArray(args);
  if (cli && (custom || !["start", "resume"].includes(args[0])))
    return spawnSync(SCRIPT, args, { ...options, env: launchEnv(f, env) });

  const preloads = ["--preload", join(HERE, "_remote-preload.ts")];
  if (
    !custom &&
    existsSync(join(f.logs, "fixed-gh")) &&
    !existsSync(join(f.logs, "publish-gh-plan.json"))
  )
    preloads.push("--preload", join(HERE, "_tree-preload.ts"));

  const remote =
    cli ||
    "repo" in args ||
    ["body", "publish", "publishable", "published", "ready"].includes(
      args.action,
    );
  const command = cli ? [SCRIPT, ...args] : stepArgs(args);
  return spawnSync(cli ? "bun" : process.execPath, [...preloads, ...command], {
    ...options,
    env: launchEnv(
      f,
      {
        ...env,
        LAUNCH_TEST_REMOTE_GIT:
          remote && !custom ? join(f.bin, "remote", "git") : "",
      },
      false,
    ),
  });
}

export function replaceAfterPreparation(
  f: Fixture,
  action: "run" | "body",
  replacement: Record<string, unknown>,
): SpawnSyncReturns<string> {
  const file = join(f.logs, "replacement.json");
  writeFileSync(file, JSON.stringify(replacement));
  const script = `
import { mock } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import * as state from "../scripts/launch-state.ts";
const original = { ...state };
const file = process.env.REPLACEMENT;
mock.module("../scripts/launch-state.ts", () => ({
  ...original,
  preparedAt(worktree) {
    const prepared = original.preparedAt(worktree);
    if (prepared && existsSync(file)) renameSync(file, prepared.launchPath);
    return prepared;
  },
}));
const { exercise } = await import("./_launch-step.ts");
process.exitCode = await exercise(JSON.parse(process.argv[1]));
`;
  return spawnSync(
    process.execPath,
    ["-e", script, JSON.stringify({ action, worktree: worktreeOf(f) })],
    {
      cwd: HERE,
      encoding: "utf8",
      env: launchEnv(f, { REPLACEMENT: file }),
    },
  );
}

export function prepare(
  f: Fixture,
  extra: PrepareOptions = {},
): SpawnSyncReturns<string> {
  return run(f, { action: "prepare", repo: f.repo, issue: ISSUE, ...extra });
}

export function outputOf(
  result: SpawnSyncReturns<string>,
): Record<string, unknown> {
  const lines = result.stdout.split("\n").filter((line) => line !== "");
  assert.equal(
    lines.length,
    1,
    `stdout is one JSON line: ${result.stdout}\nstderr: ${result.stderr}`,
  );
  return JSON.parse(lines[0]);
}

export function assertSucceeded(result: SpawnSyncReturns<string>) {
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  return outputOf(result);
}

export function assertStopped(
  result: SpawnSyncReturns<string>,
  reason: string,
  expectedAction?: string,
): Record<string, unknown> {
  if (result.status !== 1)
    assert.fail(
      `Expected stop ${reason}, exit=${result.status} signal=${result.signal}\n${result.stdout}\n${result.stderr}`,
    );
  const out = outputOf(result);
  assert.equal(out.ok, false);
  if (out.reason !== reason)
    assert.fail(
      `Expected ${reason}, got ${String(out.reason)} in ${String(out.action)}\n${String(out.detail)}\nnext=${JSON.stringify(out.next)}`,
    );
  assert.equal(typeof out.detail, "string");
  const next = out.next as { action: string; condition: string };
  assert.ok(
    next?.action && /^[a-z]+(?:-[a-z]+)*$/.test(next.condition ?? ""),
    JSON.stringify(out),
  );
  if (expectedAction) assert.equal(next.action, expectedAction, reason);
  return out;
}

export const worktreeOf = (f: Fixture) =>
  join(f.repo + "-worktrees", `implement-${ISSUE}`);

const worktreeAction =
  (action: WorktreeStep["action"]) =>
  (f: Fixture, extra: Options = {}, env: Record<string, string> = {}) =>
    run(f, { action, worktree: worktreeOf(f), ...extra }, env);

export const review = worktreeAction("review");
export const repair = worktreeAction("repair");
export const runLaunch = worktreeAction("run");
export const agree = worktreeAction("agree");
export const reread = worktreeAction("reread");
export const continueWork = worktreeAction("continue");
export const implementAt = worktreeAction("implement");

export const baseOf = (f: Fixture): string =>
  git(f.origin, "rev-parse", "main");

const gateDir = (worktree: string): string => {
  const pointer = join(worktree, ".git");
  if (statSync(pointer, { throwIfNoEntry: false })?.isFile()) {
    const dir = /^gitdir: (\/.*)$/.exec(
      readFileSync(pointer, "utf8").trim(),
    )?.[1];
    if (dir) return join(dir, "agent-gate");
  }
  return git(
    worktree,
    "rev-parse",
    "--path-format=absolute",
    "--git-path",
    "agent-gate",
  );
};

export const launchPathOf = (f: Fixture): string =>
  join(gateDir(worktreeOf(f)), "launch.json");

export function launchRecord(worktree: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(gateDir(worktree), "launch.json"), "utf8"),
  );
}

export const REVIEW_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings", "verified"],
  properties: {
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "quote",
          "proof",
          "evidence",
          "location",
          "condition",
          "problem",
          "action",
        ],
        properties: {
          quote: { type: "string" },
          proof: {
            type: "object",
            additionalProperties: false,
            required: ["kind", "path", "content", "rule"],
            properties: {
              kind: { type: "string", enum: ["none", "test", "ast-grep"] },
              path: { type: "string" },
              content: { type: "string" },
              rule: { type: "string" },
            },
          },
          evidence: {
            type: "object",
            additionalProperties: false,
            required: ["occurrence", "expected", "observed", "impact"],
            properties: {
              occurrence: { type: "string" },
              expected: { type: "string" },
              observed: { type: "string" },
              impact: { type: "string" },
            },
          },
          location: { type: "string" },
          condition: { type: "string" },
          problem: { type: "string" },
          action: { type: "string" },
        },
      },
    },
    verified: { type: "string" },
  },
};

export interface Step {
  reply?: Record<string, unknown> | string;
  exit?: number;
  edit?: string;
  git?: string[][];
  issue?: Record<string, unknown>;
}

export const ASSESSMENTS = {
  code: "code reason",
  requirements: "requirements reason",
  tests: "tests reason",
  documentation: "documentation reason",
};

export const PUBLISHED = {
  assessments: ASSESSMENTS,
  documents: [],
  handoff: [],
};

export const shaped = (
  session: string,
  findings: Record<string, unknown>[] = [],
  cost = 1,
): Record<string, unknown> => ({
  session_id: session,
  structured_output: { findings, verified: `${session} checked` },
  total_cost_usd: cost,
  duration_ms: 10,
});

export const CLEAN = {
  self: { reply: shaped("self-1") },
  independent: { reply: shaped("ind-1") },
};

export const bunInterpreter =
  /\s/.test(process.execPath) || Buffer.byteLength(process.execPath) > 125
    ? "/usr/bin/env bun"
    : process.execPath;

export function bunCommand(f: Fixture, name: string, script: string): void {
  executable(
    f,
    name,
    `#!${bunInterpreter}
const fs = require("node:fs");
const logs = process.env.LOGS;
const args = process.argv.slice(2);
${script}`,
  );
  const dir = join(f.bin, "commands");
  mkdirSync(dir, { recursive: true });
  symlinkSync(join(HERE, "_launch-command.sh"), join(dir, name));
}

const providerPrelude = (prompt: string, provider: string) => `
function waitForValue(read, limitMs, intervalMs = 20) {
  const until = Date.now() + limitMs;
  for (;;) {
    const value = read();
    if (value || Date.now() >= until) return value;
    Bun.sleepSync(intervalMs);
  }
}
if (["evaluation", "evaluation-retry"].includes(process.env.TACK_LAUNCH_ROLE)) {
  const { readEvaluation } = require(${JSON.stringify(join(HERE, "_evaluation.ts"))});
  const descriptor = JSON.parse(${prompt}.split("EVALUATION_INPUT\\n").at(-1).split("\\n")[0]);
  const input = readEvaluation(descriptor);
  const { scriptedVotes } = require(${JSON.stringify(join(HERE, "_panel.ts"))});
  const votes = scriptedVotes(input);
  const side = process.env.TACK_LAUNCH_SIDE;
  if (fs.existsSync(logs + "/improvement-votes")) {
    const choices = JSON.parse(fs.readFileSync(logs + "/improvement-votes", "utf8"));
    for (const [i, report] of input.cases.entries()) {
      const choice = choices[report.finding.condition];
      if (choice && votes[i].priority === "optional") Object.assign(votes[i], { missing: [], improvement: choice });
    }
  }
  const answers = logs + "/assessment.json";
  if (fs.existsSync(answers)) {
    if (input.phase === "initial" && side === "self" && fs.existsSync(logs + "/independent-first")) {
      const usage = fs.readFileSync(logs + "/independent-first", "utf8");
      if (!waitForValue(() => fs.readFileSync(usage, "utf8").includes('"session_id":"assessment"'), 10000, 10)) process.exit(9);
    }
    if (fs.existsSync(logs + "/check-private")) {
      const checkpoint = fs.readFileSync(logs + "/check-private", "utf8");
      const files = fs.readdirSync(descriptor.dir).map(file => fs.readFileSync(descriptor.dir + "/" + file, "utf8"));
      if (fs.existsSync(checkpoint) || [${prompt}, ...files].some(text => text.includes("private rationale"))) process.exit(5);
    }
    const correcting = process.env.TACK_LAUNCH_ROLE === "evaluation-retry";
    if (correcting && fs.existsSync(logs + "/correct-once")) {
      const retry = JSON.parse(fs.readFileSync(logs + "/correct-once", "utf8") || "null");
      fs.appendFileSync(logs + "/corrections", side + " " + args[args.indexOf("--resume") + 1] + "\\n");
      if (retry === "failed") process.exit(3);
      if (retry) Object.assign(votes.at(-1), retry);
    }
    const change = correcting && fs.existsSync(logs + "/correct-once") ? null : JSON.parse(fs.readFileSync(answers, "utf8"))[input.phase]?.[side];
    if (change === "failed") process.exit(3);
    if (change === "missing-index") fs.unlinkSync(descriptor.dir + "/" + descriptor.index);
    else if (change === "missing") votes.pop();
    else if (change) Object.assign(votes[0], change);
    fs.writeFileSync(logs + "/" + input.phase + "-" + side, JSON.stringify(input));
  }
  const structured_output = { votes, read_error: "" };
  const emit = event => console.log(JSON.stringify(event));
  const usage = { input_tokens: 0, output_tokens: 0, cached_input_tokens: 0, total_tokens: 0 };
  if ("${provider}" === "codex") {
    emit({ type: "thread.started", thread_id: "assessment" });
    emit({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(structured_output) } });
    emit({ type: "turn.completed", usage });
  } else if ("${provider}" === "agy") {
    emit({ event: "init", conversation_id: "assessment", model: "fake" });
    emit({ event: "result", result: { conversation_id: "assessment", status: "SUCCESS", response: JSON.stringify(structured_output), structured_output, usage } });
  } else emit({ session_id: "assessment", structured_output, total_cost_usd: 0 });
  process.exit(0);
}
`;

const scriptedClaude = (f: Fixture, script: string) =>
  bunCommand(
    f,
    "claude",
    `const stdin = fs.readFileSync(0, "utf8");\nif (process.env.TACK_LAUNCH_ROLE === "body") {
  fs.appendFileSync(logs + "/body-inputs", JSON.stringify(stdin) + "\\n");
  const file = logs + "/body-reply";
  const structured_output = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : ${JSON.stringify(PUBLISHED)};
  process.stdout.write(JSON.stringify({ type: "result", session_id: "publication", structured_output }));
  process.exit(0);
}
${providerPrelude("stdin", "claude")}${script}`,
  );

export function fakeReviewer(f: Fixture, plan: Record<string, Step>): void {
  writeFileSync(join(f.logs, "plan.json"), JSON.stringify(plan));
  scriptedClaude(
    f,
    `
const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const name = process.env.TACK_LAUNCH_ROLE === "again" ? "again-" + resumed : process.env.TACK_LAUNCH_ROLE;
fs.appendFileSync(logs + "/calls", name + "\\n");
fs.writeFileSync(logs + "/" + name + ".json", JSON.stringify({ cwd: process.cwd(), args, stdin }));
if (name === "self" || name === "independent") {
  fs.writeFileSync(logs + "/started-" + name, "");
  const other = logs + "/started-" + (name === "self" ? "independent" : "self");
  if (!waitForValue(() => fs.existsSync(other), 10000)) process.exit(9);
}
const step = JSON.parse(fs.readFileSync(logs + "/plan.json", "utf8"))[name] || {};
if (step.edit) fs.writeFileSync(step.edit, "changed by the reviewer\\n");
for (const argv of step.git || []) require("node:child_process").execFileSync("git", argv, { stdio: "ignore" });
if (step.issue) fs.writeFileSync(logs + "/gh-reply.json", JSON.stringify(step.issue));
if (step.reply !== undefined) process.stdout.write(typeof step.reply === "string" ? step.reply : JSON.stringify(step.reply));
process.exit(step.exit || 0);
`,
  );
}

export const implemented = reused(
  "implemented",
  (beforeCheck: string = "", config?: Record<string, unknown>): Fixture => {
    const f = config ? prepared(config) : prepared();
    fakeClaude(f, beforeCheck + SESSION_CHANGE + SESSION_REPLY);
    assertSucceeded(implementAt(f));
    return f;
  },
);

export const CALC_TEST = `import { expect, test } from "bun:test";
import { double } from "./calc.ts";
test("doubles two", () => expect(double(2)).toBe(4));
`;

const CHANGED_CALC =
  "export const double = (n: number): number => (n < 0 ? 0 : n * 2);";

export const proofImplemented = reused("proofImplemented", (): Fixture => {
  const f = fixture();
  commitToBase(f, {
    "package.json": `${JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" })}\n`,
    "calc.ts": "export const double = (n: number): number => n * 2;\n",
    "calc.test.ts": CALC_TEST,
    "a.ts": "console.log(1);\n",
  });
  assertSucceeded(prepare(f));
  fakeClaude(
    f,
    `printf '%s\\n' '${CHANGED_CALC}' > calc.ts\nprintf 'console.log(2);\\n' > b.ts\n${SESSION_REPLY}`,
  );
  assertSucceeded(implementAt(f));
  return f;
});

export const callOf = (
  f: Fixture,
  name: string,
): { cwd: string; args: string[]; stdin: string } =>
  JSON.parse(readFileSync(join(f.logs, `${name}.json`), "utf8"));

export const flagValue = (args: string[], flag: string): string => {
  const index = args.indexOf(flag);
  assert.ok(index >= 0, `Missing ${flag}`);
  const value = args[index + 1];
  assert.ok(value && !value.startsWith("--"), `Missing value for ${flag}`);
  return value;
};

export function assertStream(args: string[]) {
  assert.equal(flagValue(args, "--output-format"), "stream-json");
  assert.ok(args.includes("--verbose"));
}

export function assertResumedSession(
  f: Fixture,
  action: "continue" | "repair" | "reread",
) {
  assert.equal(
    readFileSync(join(f.logs, `${action}-cwd`), "utf8").trim(),
    realpathSync(worktreeOf(f)),
  );
  const args = readFileSync(join(f.logs, `${action}-args`), "utf8").split("\n");
  assertStream(args);
  assert.equal(flagValue(args, "--resume"), "s-1");
  assert.ok(!args.includes("--fork-session"));
  assert.deepEqual(JSON.parse(flagValue(args, "--json-schema")), reportSchema);
  assert.equal(flagValue(args, "--model"), "opus");
  return args;
}

export const NO_PROOF = { kind: "none", path: "", content: "", rule: "" };

export const NEGATIVE_INPUT = {
  condition: "double(-1)",
  evidence: {
    occurrence: "calc.ts",
    expected: "-2",
    observed: "0",
    impact: "negative values lost",
  },
};

export const DOC = {
  occurrence: "README.md",
  expected: "publish_gate.ts",
  observed: "missing",
  impact: "no guidance",
};

export const QUOTED = { evidence: DOC, quote: SCOPE_LINE, proof: NO_PROOF };

export const UNQUOTED = { quote: "", proof: NO_PROOF };

export const SELF_REQUIRED = {
  ...QUOTED,
  location: "a.ts:1",
  condition: "c1",
  problem: "p1",
  action: "a1",
};

export const SELF_OPTIONAL = {
  ...UNQUOTED,
  location: "a.ts:2",
  condition: "c2",
  problem: "p2",
  action: "a2",
};

export const INDEPENDENT_REQUIRED = {
  ...QUOTED,
  location: "",
  condition: "c3",
  problem: "p3",
  action: "a3",
};

export const REJECTED: Record<string, Step> = {
  self: { reply: shaped("self-1", [SELF_REQUIRED, SELF_OPTIONAL]) },
  independent: { reply: shaped("ind-1", [INDEPENDENT_REQUIRED]) },
};

export const REPAIR_REPLY = `echo '{"type":"result","session_id":"s-1","result":"repaired","total_cost_usd":0.7,"duration_ms":900}'\n`;

export const EDIT_FILE = "echo fixed >> README.md\n";

export const rejected = reused("rejected", (): Fixture => {
  const f = implemented();
  fakeReviewer(f, REJECTED);
  assert.equal(reviewOut(f).verdict, "rejected");
  return f;
});

export interface Stored extends Record<string, unknown> {
  reviews: Record<string, unknown>[];
  repairs: Record<string, unknown>[];
}

export const EARLIER_KEYS = ["1-self-1", "1-independent-1"];

export const judging = (
  session: string,
  states: Record<string, string>,
  findings: Record<string, unknown>[] = [],
): Record<string, unknown> => ({
  session_id: session,
  structured_output: {
    findings,
    verified: `${session} checked`,
    previous: Object.entries(states).map(([key, state]) => ({
      key,
      state,
      reason: `${session} saw ${key} ${state}`,
    })),
  },
  total_cost_usd: 1,
  duration_ms: 10,
});

export const allStates = (state: string): Record<string, string> =>
  Object.fromEntries(EARLIER_KEYS.map((key) => [key, state]));

export const BOTH_OPEN: Record<string, Step> = {
  self: { reply: judging("self-2", allStates("open")) },
  independent: { reply: judging("ind-2", allStates("open")) },
};

export const JUDGING_SCHEMA = {
  ...REVIEW_SCHEMA,
  required: ["findings", "verified", "previous"],
  properties: {
    ...REVIEW_SCHEMA.properties,
    previous: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["key", "state", "reason"],
        properties: {
          key: { type: "string" },
          state: { type: "string", enum: ["fixed", "open", "withdrawn"] },
          reason: { type: "string" },
        },
      },
    },
  },
};

export function rewriteLaunch(
  f: Fixture,
  change: (stored: Record<string, unknown>) => Record<string, unknown>,
): void {
  const path = launchPathOf(f);
  writeFileSync(
    path,
    `${JSON.stringify(change(JSON.parse(readFileSync(path, "utf8"))), null, 2)}\n`,
  );
}

export function moveBaseToParent(f: Fixture): string {
  const parent = git(f.origin, "rev-parse", "main~1");
  assert.notEqual(parent, baseOf(f));
  assert.notEqual(parent, headOf(f));
  rewriteLaunch(f, (stored) => ({ ...stored, base: parent }));
  return parent;
}

type ReviewOut = {
  ok: boolean;
  verdict: string;
  required: Record<string, unknown>[];
  reviews: Record<string, { verdict: string; previous: unknown[] }>;
};

export const reviewOut = (f: Fixture): ReviewOut =>
  assertSucceeded(review(f)) as ReviewOut;

interface ReviewRecord extends Record<string, unknown> {
  required: Record<string, unknown>[];
}

export const lastReview = (f: Fixture): ReviewRecord => {
  const reviews = (launchRecord(worktreeOf(f)) as Stored).reviews;
  return reviews.at(-1) as ReviewRecord;
};

export const REQUIRED_FIELDS = [
  "key",
  "side",
  "location",
  "condition",
  "problem",
  "action",
  "reopened",
  "basis",
  "quote",
  "proof",
  "current",
  "base",
];

export interface Turn {
  acceptance?: boolean;
  files?: Record<string, string>;
  reply?: Record<string, unknown> | string;
  exit?: number;
  edit?: boolean;
  screen?: boolean;
  change?: boolean;
  issue?: Record<string, unknown>;
}

export type Script = Partial<
  Record<
    | "resolve"
    | "verify"
    | "compare"
    | "implement"
    | "self"
    | "independent"
    | "repair"
    | "reread"
    | "continue",
    Turn[]
  >
>;

export const CLEAN_REVIEWS = {
  self: [CLEAN.self],
  independent: [CLEAN.independent],
};

export interface StepOutput extends Record<string, unknown> {
  steps: Record<string, unknown>[];
}
export interface ReviewOutput extends Record<string, unknown> {
  reviews: Record<string, Record<string, unknown>>;
  required: Record<string, unknown>[];
}

export interface RunOut extends StepOutput {
  action: string;
  ok: boolean;
  verdict: string | null;
  required: Record<string, unknown>[];
  report: Record<string, string> | null;
  rounds: number;
  provider: string;
  cost_usd: number;
  launch_file: string | null;
  reason?: string;
  detail?: string;
}

export const runOut = (result: SpawnSyncReturns<string>): RunOut =>
  outputOf(result) as RunOut;

export const ranOk = (f: Fixture): RunOut =>
  assertSucceeded(runLaunch(f)) as RunOut;

export const actionsOf = (out: RunOut): unknown[] =>
  out.steps.map((step) => step.action);

export const sampleTest = (name: string) =>
  `import test from "node:test"; test("${name}", () => {});\n`;

function scriptedTurn(name: "run" | "agy" | "codex") {
  const file = name === "run" ? "script.json" : `${name}-plan.json`;
  return `
const log = logs + "/${name}-calls";
const prefix = role + " ";
const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n") : [];
const index = calls.filter(line => line.startsWith(prefix)).length;
const readTurn = () => JSON.parse(fs.readFileSync(logs + "/${file}", "utf8"))[role]?.[index] || {};
const recordCall = data => fs.appendFileSync(log, prefix + JSON.stringify(data) + "\\n");
`;
}

export function fakeRounds(f: Fixture, script: Script): void {
  const plan = {
    verify: [
      {
        files: { "result.test.ts": sampleTest("verify 0") },
        reply: {
          session_id: "verifier",
          result: JSON.stringify({
            expected: "observable outcome",
            findings: [],
          }),
        },
      },
    ],
    compare: [
      {
        reply: {
          session_id: "comparison",
          result: JSON.stringify({
            reason: "Assertion covers the agreed outcome",
            findings: [],
          }),
        },
      },
    ],
    ...script,
  };
  writeFileSync(join(f.logs, "script.json"), JSON.stringify(plan));
  roundWorker(f, {});
}

export function roundWorker(
  f: Fixture,
  hooks: {
    beforeTurn?: string;
    beforeChange?: string;
    beforeReply?: string;
    afterReply?: string;
    mapping?: string;
    effective?: boolean;
  },
) {
  scriptedClaude(
    f,
    `
if (process.env.TACK_LAUNCH_ROLE === "mapping") {
  const data = JSON.parse(stdin.split("\\n").at(-1));
  if (data.failure) {
    fs.appendFileSync(logs+"/judgments",JSON.stringify(data.failure)+"\\n");
    if (!fs.existsSync(logs+"/judgment")) process.exit(1);
    const result = JSON.parse(fs.readFileSync(logs+"/judgment","utf8"));
    process.stdout.write(JSON.stringify({type:"result", session_id:"judge", result:JSON.stringify({ticket:data.failure.ticket,...result})}));
    process.exit(0);
  }
  if (data.omittedInput) Object.assign(data,JSON.parse(fs.readFileSync(data.omittedInput,"utf8")));
  let probes;
  if (fs.existsSync(logs+"/probe.json")) {
    const probe = JSON.parse(fs.readFileSync(logs+"/probe.json","utf8"));
    probes = data.checks.map(({ticket})=>({ticket,...probe}));
    fs.appendFileSync(logs+"/tickets",data.checks[0].ticket+"\\n");
  }
  ${hooks.mapping ?? ""}
  fs.writeFileSync(logs+"/mapping-input",JSON.stringify(data));
  while (fs.existsSync(logs+"/pause-mapping")) Bun.sleepSync(20);
  if (fs.existsSync(logs+"/interrupt-mapping") && fs.existsSync(logs+"/"+fs.readFileSync(logs+"/interrupt-mapping","utf8")+"-0-stdin") && !fs.existsSync(logs+"/interrupted-once")) {
    fs.writeFileSync(logs+"/interrupted-once","yes");
    process.exit(1);
  }
  const effective = ${hooks.effective ?? true};
  const targets = data.required.flatMap(path => {
    const source = fs.readFileSync(path, "utf8");
    const names = data.correctedCases?.[path] ?? Array.from(source.matchAll(/(?:test|check)\\(["']([^"']+)/g), m => m[1]);
    return names.map(name => ({path, name, input:"fixture", expected:"fixture", clause:data.body}));
  });
  const verdict = fs.existsSync(logs+"/reduction-review") ? fs.readFileSync(logs+"/reduction-review","utf8") : "preserved";
  const reductionReviews = data.runs.reductions.map(({id}) => ({
    id, verdict: verdict === "missing evidence" ? "preserved" : verdict, beforeInput:"[1,2,2]", afterInput:"[1,2]",
    evidence: verdict === "missing evidence" ? "" : "Each element remains checked and length is still asserted"
  }));
  process.stdout.write(JSON.stringify({type:"result", session_id:"mapper", result:JSON.stringify({probes, targets, reductionReviews, effective, evidence:"fixture", findings:[]})}));
  process.exit(0);
}
if (process.env.TACK_LAUNCH_ROLE === "resolve") {
  const solution = JSON.parse(fs.readFileSync(logs + "/script.json", "utf8")).resolve;
  if (!solution) process.exit(1);

  process.stdout.write(JSON.stringify({type:"result", session_id:"resolver", result:JSON.stringify({files:solution[0].files,findings:[]})}));
  process.exit(0);
}
function roleOf() {
  const phase = process.env.TACK_LAUNCH_ROLE;
  return { draft: "verify", correction: "verify", comparison: "compare", recheck: "compare" }[phase] ?? phase;
}
const role = roleOf();
${hooks.beforeTurn ?? ""}
${scriptedTurn("run")}
recordCall(args);
fs.writeFileSync(logs + "/" + role + "-" + index + "-stdin", stdin);
const turn = readTurn();
for (const [name, content] of Object.entries(turn.files || {})) fs.writeFileSync(name, content);
if (turn.acceptance) fs.writeFileSync("acceptance.test.ts", 'import {test,expect} from "bun:test"; import {allowed} from "./value"; test("boundary",()=>expect(allowed(10)).toBe(true));');
if (turn.edit) fs.appendFileSync("README.md", role + " " + index + "\\n");
if (turn.screen) fs.appendFileSync("app.tsx", role + " " + index + "\\n");
${hooks.beforeChange ?? ""}
if (turn.change) fs.appendFileSync("CHANGE.md", role + " " + index + "\\n");
if (turn.issue) fs.writeFileSync(logs + "/gh-reply.json", JSON.stringify(turn.issue));
${hooks.beforeReply ?? ""}
if (turn.reply !== undefined) process.stdout.write(typeof turn.reply === "string" ? turn.reply : JSON.stringify({ type: "result", ...turn.reply }));
${hooks.afterReply ?? ""}
process.exit(turn.exit || 0);
`,
  );
}

export function assertNoReview(roles: string[]) {
  assert.deepEqual(
    roles.filter((role) => role === "self" || role === "independent"),
    [],
  );
}

export const roundCalls = (f: Fixture): { role: string; args: string[] }[] =>
  logLines(f, "run-calls").map((line) => {
    const at = line.indexOf(" ");
    return { role: line.slice(0, at), args: JSON.parse(line.slice(at + 1)) };
  });

export const IMPLEMENTED: Turn = {
  change: true,
  reply: {
    session_id: "s-1",
    result: "finished",
    total_cost_usd: 0.5,
    duration_ms: 1200,
  },
};

export const CLEAN_RUN = { implement: [IMPLEMENTED], ...CLEAN_REVIEWS };

export const REPAIRED: Turn = {
  edit: true,
  change: true,
  reply: {
    session_id: "s-1",
    result: "repaired",
    total_cost_usd: 0.25,
    duration_ms: 900,
  },
};

export const prepared = reused(
  "prepared",
  (config?: Record<string, unknown>): Fixture => {
    const f = config ? fixture(config) : fixture();
    assertSucceeded(prepare(f));
    return f;
  },
);

export const CHANGED_BODY = {
  ...ISSUE_REPLY,
  body: "body changed after prepare",
};

export const issueBlockOf = ({
  title,
  body,
}: {
  title: string;
  body: string;
}): string => `\nISSUE_TEXT_BEGIN\n${title}\n\n${body}\nISSUE_TEXT_END\n`;

export const assertIssueInPrompt = (
  stdin: string,
  issue: { title: string; body: string },
  label = "prompt",
): void => {
  assert.ok(stdin.includes(issueBlockOf(issue)), `${label}: ${stdin}`);
  assert.ok(!stdin.includes("gh issue view"), `${label}: ${stdin}`);
};

export function fakeHangingClaude(f: Fixture): void {
  executable(
    f,
    "claude",
    `#!/bin/sh\nprintf '%s\\n' "$@" > "$LOGS/hanging-args"\necho $$ >> "$LOGS/hanging-claude-pids"\nsleep 60 &\necho $! >> "$LOGS/hanging-sleep-pids"\nwait\n`,
  );
}

export const logLines = (f: Fixture, name: string): string[] => {
  const path = join(f.logs, name);
  return existsSync(path)
    ? readFileSync(path, "utf8").split("\n").filter(Boolean)
    : [];
};

export const pidsIn = (f: Fixture, name: string): number[] =>
  logLines(f, name).map(Number);

export const BACKGROUND_CHILD =
  'sleep 15 </dev/null >/dev/null 2>&1 & echo $! > "$LOGS/background"';

export async function assertChildEnded(f: Fixture) {
  const children = pidsIn(f, "background");
  try {
    assert.equal(children.length, 1);
    await assertAllEnded(() => children);
  } finally {
    killPids(children.filter(isRunning));
  }
}

function signalPid(pid: number, signal: 0 | "SIGKILL"): boolean {
  try {
    process.kill(pid, signal);
    return true;
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
    if (error.code === "ESRCH") return false;
    if (error.code === "EPERM" && pid < -1) {
      const groups = execFileSync("/bin/ps", ["-A", "-o", "pgid=,stat="], {
        encoding: "utf8",
      });
      const live = groups
        .trim()
        .split("\n")
        .some((line) => {
          const [group, state] = line.trim().split(/\s+/);
          return Number(group) === -pid && !state.startsWith("Z");
        });
      if (!live || signal === 0) return live;
    }
    throw error;
  }
}

export const isRunning = (pid: number) => signalPid(pid, 0);

export async function waitFor(
  condition: () => boolean,
  limitMs: number,
): Promise<boolean> {
  const until = Date.now() + limitMs;
  while (!condition()) {
    if (Date.now() > until) return false;
    await delay(50);
  }
  return true;
}

export function spawnLaunch(
  f: Fixture,
  args: WorktreeStep | string[],
  {
    env = {},
    cleanup,
  }: { env?: Record<string, string>; cleanup?: () => void } = {},
) {
  const cli = Array.isArray(args);
  const child = spawn(
    cli ? SCRIPT : process.execPath,
    cli ? args : stepArgs(args),
    {
      stdio: ["ignore", "pipe", "pipe"],
      env: launchEnv(f, env),
    },
  );
  const output = { stdout: "", stderr: "" };
  for (const stream of ["stdout", "stderr"] as const) {
    child[stream].setEncoding("utf8").on("data", (chunk: string) => {
      output[stream] += chunk;
    });
  }
  const closed: Promise<{
    code: number | null;
    signal: NodeJS.Signals | null;
  }> = once(child, "close").then(([code, signal]) => ({ code, signal }));
  const stop = (signal: NodeJS.Signals) => {
    if (child.exitCode === null && child.signalCode === null)
      child.kill(signal);
    return closed;
  };
  return {
    pid: child.pid!,
    closed,
    output,
    stop,
    async [Symbol.asyncDispose]() {
      const done = stop("SIGKILL");
      try {
        cleanup?.();
      } finally {
        await done;
      }
    },
  };
}

type Waiting = ReturnType<typeof spawnLaunch>;

export function killPids(pids: number[]): void {
  for (const pid of pids) signalPid(pid, "SIGKILL");
}

async function signalWhileWaiting(
  f: Fixture,
  args: WorktreeStep,
  signal: NodeJS.Signals,
  pidFile: string,
  count: number,
  env: Record<string, string>,
  parentFile?: string,
) {
  const children = () => pidsIn(f, pidFile);
  const pids = () =>
    parentFile ? [...pidsIn(f, parentFile), ...children()] : children();
  await using waiting = spawnLaunch(f, args, {
    env,
    cleanup: () => killPids(pids()),
  });
  const started = await waitFor(() => children().length >= count, 20_000);
  assert.ok(
    started,
    `Timed out waiting for ${count} pids in ${pidFile}: ${waiting.output.stderr}`,
  );
  const recorded = new Set(pids());
  const ended = await waiting.stop(signal);
  await assertAllEnded(() => {
    for (const pid of pids()) recorded.add(pid);
    return [...recorded];
  });
  return {
    ...ended,
    ...waiting.output,
    pids: [...recorded],
  };
}

export function signalWhileClaudeWaits(
  f: Fixture,
  args: WorktreeStep,
  signal: NodeJS.Signals,
  claudes: number,
) {
  fakeHangingClaude(f);
  return signalWhileWaiting(
    f,
    args,
    signal,
    "hanging-sleep-pids",
    claudes,
    {},
    "hanging-claude-pids",
  );
}

export function signalWhileCommandWaits(
  f: Fixture,
  args: WorktreeStep,
  pidFile: string,
  count: number,
  env: Record<string, string> = {},
) {
  return signalWhileWaiting(f, args, "SIGTERM", pidFile, count, env);
}

export function assertEndedBySignal(
  result: Awaited<ReturnType<typeof signalWhileWaiting>>,
  claudes: number,
): void {
  assert.equal(
    result.code,
    143,
    `exit ${result.code} signal ${result.signal}: ${result.stderr}`,
  );
  assert.equal(result.stdout, "");
  assert.equal(result.pids.length, claudes * 2);
}

export const launchFile = (f: Fixture): string =>
  readFileSync(launchPathOf(f), "utf8");

export const storedLaunch = (f: Fixture) => JSON.parse(launchFile(f));

export const AGREED_DIGEST = digestOf(CHANGED_BODY);

export const REREAD_REPLY = `echo '{"type":"result","session_id":"s-1","result":"reread","total_cost_usd":0.3,"duration_ms":700}'\n`;

export function agreedAfterChange(
  arrange: () => Fixture = implemented,
): Fixture {
  const f = arrange();
  const last = publicationsOf(f)?.at(-1);
  const pulls = last ? [pullWithHead(f, String(last.commit))] : [];
  fakeGh(f, CHANGED_BODY, REPO_REPLY, { pulls: JSON.stringify(pulls) });
  assertSucceeded(agree(f));
  return f;
}

export const accepted = reused("accepted", (): Fixture => {
  const f = implemented();
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  return f;
});

export const CONTINUE_REPLY = `echo '{"type":"result","session_id":"s-1","result":"continued","total_cost_usd":0.4,"duration_ms":800}'\n`;

export const unfinished = reused("unfinished", (): Fixture => {
  const f = prepared();
  fakeClaude(f, SESSION_REPLY);
  assertStopped(implementAt(f), "not-done");
  return f;
});

export function indexBroken(f: Fixture): void {
  writeFileSync(
    git(
      worktreeOf(f),
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ),
    "broken!",
  );
  const status = spawnSync("git", ["status", "--porcelain"], {
    cwd: worktreeOf(f),
    env: isolatedEnv(),
    encoding: "utf8",
  });
  assert.notEqual(status.status, 0, status.stdout);
}

export interface Continued extends Record<string, unknown> {
  continues: Record<string, unknown>[];
}

export interface ImplementTurn {
  exit?: number;
  stderr?: string;
  change?: boolean;
  reply?: Record<string, unknown>;
}

interface ImplementCall {
  args: string[];
  stdin: string;
  launch: Record<string, unknown>;
}

export const NO_SESSION = (id: string): string =>
  `No conversation found with session ID: ${id}\n`;

export const FINISHED: ImplementTurn = {
  change: true,
  reply: {
    session_id: "s-2",
    result: "finished",
    total_cost_usd: 0.5,
    duration_ms: 1200,
  },
};

export function fakeImplementer(f: Fixture, turns: ImplementTurn[]): void {
  writeFileSync(join(f.logs, "implement-plan.json"), JSON.stringify(turns));
  rmSync(join(f.logs, "implement-calls"), { force: true });
  scriptedClaude(
    f,
    `
const log = logs + "/implement-calls";
const index = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\\n").filter(Boolean).length : 0;
const launch = JSON.parse(fs.readFileSync(${JSON.stringify(launchPathOf(f))}, "utf8"));
fs.appendFileSync(log, JSON.stringify({ args, stdin, launch }) + "\\n");
const turn = JSON.parse(fs.readFileSync(logs + "/implement-plan.json", "utf8"))[index] || {};
if (turn.change) fs.appendFileSync("CHANGE.md", "implement " + index + "\\n");
if (turn.stderr) process.stderr.write(turn.stderr);
if (turn.reply !== undefined) process.stdout.write(JSON.stringify({ type: "result", ...turn.reply }));
process.exit(turn.exit || 0);
`,
  );
}

export const implementCalls = (f: Fixture): ImplementCall[] =>
  logLines(f, "implement-calls").map((line) => JSON.parse(line));

export const implementRecordOf = (f: Fixture): Record<string, unknown> =>
  (launchRecord(worktreeOf(f)) as { implement: Record<string, unknown> })
    .implement;

export const interrupted = reused("interrupted", (): Fixture => {
  const f = prepared();
  fakeImplementer(f, [{ exit: 3 }]);
  assertStopped(implementAt(f), "child-failed");
  fakeImplementer(f, []);
  return f;
});

export const interruptedId = (f: Fixture): string =>
  String(implementRecordOf(f).session_id);

export const holdersOf = (f: Fixture): string =>
  join(gateDir(worktreeOf(f)), "launch-holders");

export const recordFilesOf = (f: Fixture): string[] =>
  existsSync(holdersOf(f))
    ? readdirSync(holdersOf(f))
        .filter((name) => /^\d+(\.children)?\.json$/.test(name))
        .sort()
    : [];

export const holderFile = (f: Fixture, pid: number, kind = ""): string =>
  join(holdersOf(f), `${pid}${kind}.json`);

export const readHolder = (f: Fixture, pid: number, kind = ""): unknown =>
  JSON.parse(readFileSync(holderFile(f, pid, kind), "utf8"));

export const groupRunning = (pid: number): boolean => isRunning(-pid);

export async function startWaiting(
  f: Fixture,
  args: WorktreeStep,
  claudes = 1,
): Promise<Waiting> {
  const waiting = spawnLaunch(f, args, {
    cleanup() {
      const groups = pidsIn(f, "hanging-claude-pids").map((pid) => -pid);
      killPids([...groups, ...pidsIn(f, "hanging-sleep-pids")]);
    },
  });
  try {
    const started = await waitFor(() => {
      if (pidsIn(f, "hanging-sleep-pids").length < claudes) return false;
      const children = readHolder(f, waiting.pid, ".children");
      const agents = pidsIn(f, "hanging-claude-pids");
      return (
        Array.isArray(children) &&
        agents.length >= claudes &&
        agents.every((pid) => children.includes(pid))
      );
    }, 20_000);
    assert.ok(
      started,
      `${claudes} claude started and recorded: ${waiting.output.stderr}`,
    );
    return waiting;
  } catch (error) {
    await waiting[Symbol.asyncDispose]();
    throw error;
  }
}

export async function implementWaiting(f: Fixture): Promise<Waiting> {
  fakeHangingClaude(f);
  return startWaiting(f, { action: "implement", worktree: worktreeOf(f) });
}

export const HELD_CALLS = [
  "inspect",
  "implement",
  "review",
  "repair",
  "agree",
  "reread",
  "continue",
  "run",
  "publishable",
  "published",
  "body",
  "capture",
] as const;

export const BRANCH = `feat/${ISSUE}-publish-gate-ts`;

export const publishable = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "publishable", worktree: worktreeOf(f) }, env);

export const acceptedWithChanges = reused(
  "acceptedWithChanges",
  (
    config: Record<string, unknown> | null = null,
    plan: Record<string, Step> = CLEAN,
  ): Fixture => {
    const edit = "echo changed >> README.md\necho new > NEW.md\n";
    const f = config === null ? implemented(edit) : implemented(edit, config);
    fakeReviewer(f, plan);
    assertSucceeded(review(f));
    assert.equal(lastReview(f).verdict, "accepted");
    return f;
  },
);

export const committed = reused(
  "committed",
  (...args: Parameters<typeof acceptedWithChanges>) => {
    const f = acceptedWithChanges(...args);
    bodyText(f);
    return f;
  },
);

export const PR_URL = "https://github.com/owner/repo/pull/9";

export const mismatchDetail = (names: string): string =>
  `The pull request ${PR_URL} differs from what launch.ts confirmed before the push: ${names}.`;

export const publicationStop =
  (action: "publishable" | "published") =>
  (f: Fixture, reason: string, next?: string) => {
    const before = launchFile(f);
    const out = assertStopped(
      run(f, { action, worktree: worktreeOf(f) }),
      reason,
      next,
    );
    assert.equal(out.action, action);
    assert.equal(launchFile(f), before, reason);
    return out;
  };

export function assertUnlocked(f: Fixture): void {
  const dir = holdersOf(f);
  assert.deepEqual(existsSync(dir) ? readdirSync(dir) : [], []);
}

export function assertPublication(
  f: Fixture,
  out: Record<string, unknown>,
  action: "publishable" | "published" | "publish",
  commit: string,
  base: unknown,
  pull: Record<string, unknown> = {},
  delivery: Record<string, boolean> = {},
) {
  const expected = {
    action,
    ok: true,
    issue: ISSUE,
    repository: "owner/repo",
    remote: "origin",
    base_branch: "main",
    branch: BRANCH,
    base,
    commit,
    tree: lastReview(f).tree,
    actor: "launch-test",
    ...pull,
    launch_file: launchPathOf(f),
    ...delivery,
  };
  assert.deepEqual(Object.entries(out), Object.entries(expected));
}

function builtBody(f: Fixture): string {
  const text = bodyText(f);
  f.builtBodies = new Map(f.builtBodies).set(headOf(f), text);
  return text;
}

export const builtBodyAt = (f: Fixture, sha: string): string | undefined =>
  f.builtBodies?.get(sha);

export const matchingPull = (
  f: Fixture,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  number: 9,
  html_url: PR_URL,
  state: "open",
  draft: true,
  user: { login: "launch-test" },
  ...("head" in extra
    ? {}
    : {
        head: {
          ref: BRANCH,
          sha: headOf(f),
          repo: { full_name: "owner/repo" },
        },
      }),
  base: { ref: "main", repo: { full_name: "owner/repo" } },
  ...("body" in extra ? {} : { body: builtBody(f) }),
  ...extra,
});

export const withPulls = (f: Fixture, pulls: unknown): void =>
  fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls: JSON.stringify(pulls) });

export const publishedReady = reused("publishedReady", (): Fixture => {
  const f = committed();
  withPulls(f, [matchingPull(f)]);
  return f;
});

export const published = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "published", worktree: worktreeOf(f) }, env);

export const PULL_UNREADABLE_DETAIL = `gh listed an open pull request for the branch ${BRANCH} that lacks a positive safe integer number or a non-empty html_url.`;

export const publishedOnce = reused("publishedOnce", (): Fixture => {
  const f = publishedReady();
  assertSucceeded(published(f));
  return f;
});

export const publicationsOf = (f: Fixture): Record<string, unknown>[] =>
  launchRecord(worktreeOf(f)).publications as Record<string, unknown>[];

export function reviewedEdit(f: Fixture, text: string): void {
  writeFileSync(join(worktreeOf(f), "README.md"), text);
  commitChange(f);
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  assert.equal(lastReview(f).verdict, "accepted");
}

export function stackCommit(f: Fixture, text: string): string {
  const published = headOf(f);
  reviewedEdit(f, text);
  return published;
}

const stackedCopy = reused("stacked", () => {
  const f = publishedOnce();
  reviewedEdit(f, "stacked change\n");
  return f;
});

export function stacked() {
  const f = stackedCopy();
  return { f, published: headOf(f, "HEAD^") };
}

export const pullWithHead = (
  f: Fixture,
  sha: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> =>
  matchingPull(f, {
    head: { ref: BRANCH, sha, repo: { full_name: "owner/repo" } },
    body: builtBodyAt(f, sha),
    ...extra,
  });

export const recordedNoPrDetail = `No open pull request of owner/repo uses the branch ${BRANCH}. Recorded pull request: ${PR_URL}.`;

const FIRST_TURN = {
  type: "result",
  session_id: "s-0",
  result: "first report",
  total_cost_usd: 0.5,
  duration_ms: 1200,
};

const SECOND_TURN = {
  type: "result",
  session_id: "s-1",
  result: "second note",
  total_cost_usd: 0.6,
  duration_ms: 300,
};

export const TWO_TURNS = [
  JSON.stringify(FIRST_TURN),
  JSON.stringify(SECOND_TURN),
];

export const JOINED_REPLY = "first report\n\nsecond note";

export const printing = (f: Fixture, lines: string[]): string => {
  writeFileSync(
    join(f.logs, "turns.out"),
    lines.map((line) => `${line}\n`).join(""),
  );
  return `cat "$LOGS/turns.out"\n`;
};

export const writeBody = (
  f: Fixture,
  worktree = worktreeOf(f),
  env: Record<string, string> = {},
) => run(f, { action: "body", worktree }, env);

interface ExpectedBody {
  media?: readonly string[];
  commit: string;
  code?: string;
  findings?: string[];
  documents?: string[];
  handoff?: string[];
}

export const expectedBody = ({
  commit,
  media = [],
  code = "code reason",
  findings = [],
  documents = [],
  handoff = [],
}: ExpectedBody): string =>
  `${[
    "Closes #42",
    "## Changes and rationale",
    code,
    "## Requirements coverage",
    "requirements reason",
    "## Verification and unverified items",
    `Target commit: ${commit}`,
    `launch.ts: the target commit holds the tree that the last review round accepted. Self review: accepted. Independent review: accepted.`,
    "tests reason",
    ...(findings.length > 0 ? ["## Findings and responses", ...findings] : []),
    "## Documents and sources",
    "documentation reason",
    ...documents,
    ...(media.length
      ? [
          "## Media",
          ...media.flatMap((path) => [`\`${path}\``, `![${path}](${path})`]),
        ]
      : []),
    "## Remaining work and owners",
    ...handoff,
    `- launch.ts: verify the published commit, body, ${media.length ? "media, " : ""}closing Issue and CI before marking the draft ready.`,
    "- Human: decide any change to requirements or permissions, and decide review, approval, and merge.",
  ].join("\n\n")}\n`;

export const headOf = (f: Fixture, rev = "HEAD"): string =>
  git(worktreeOf(f), "rev-parse", rev);

export function bodyText(f: Fixture, env: Record<string, string> = {}): string {
  const { commit, body, body_digest } = assertSucceeded(
    writeBody(f, worktreeOf(f), env),
  );
  assert.equal(commit, headOf(f));
  assert.ok(typeof body === "string");
  assert.equal(body_digest, sha256(body));
  return body;
}

export function rewriteReview(
  f: Fixture,
  index: number,
  change: (review: Record<string, unknown>) => Record<string, unknown>,
): void {
  rewriteLaunch(f, (stored) => {
    const reviews = stored.reviews as Record<string, unknown>[];
    return {
      ...stored,
      reviews: reviews.with(index, change(reviews.at(index)!)),
    };
  });
}

export function publicationReply(
  f: Fixture,
  change: (fields: Record<string, unknown>) => Record<string, unknown>,
): void {
  writeFileSync(join(f.logs, "body-reply"), JSON.stringify(change(PUBLISHED)));
  rewriteLaunch(f, ({ publication_body: _, ...stored }) => stored);
}

export const FAKE = "fake-capture";

export const COUNT_CHECK =
  '[ -z "$LOGS" ] || echo check >> "$LOGS/check-calls"';

export const PNG = Buffer.concat([
  Buffer.from("89504e470d0a1a0a", "hex"),
  Buffer.from("0123456789"),
]);

export const WRITE_PNG = 'cp "$LOGS/shot.png" "$last/list.png"\nexit 0\n';

export const SCREEN = "app.tsx";

export const WRITE_SCREEN = `echo screen >> ${SCREEN}\n`;

export function fakeCapture(f: Fixture, body: string): void {
  executable(
    f,
    FAKE,
    `#!/bin/sh\necho call >> "$LOGS/capture-calls"\npwd -P > "$LOGS/capture-cwd"\nprintf '%s\\n' "$@" > "$LOGS/capture-args"\nfor last; do :; done\nif [ -d "$last" ]; then ls -A "$last"; else echo missing; fi > "$LOGS/capture-listing"\n${body}`,
  );
}

export function checkedPackage(script: string, name = "example") {
  const dependencies = { control: "file:./control" };
  return {
    "package.json": JSON.stringify({
      name,
      dependencies,
      scripts: { "check:feedback": script },
    }),
    "control/package.json": JSON.stringify({
      name: "control",
      version: "1.0.0",
    }),
    "bun.lock": JSON.stringify({
      lockfileVersion: 1,
      configVersion: 1,
      workspaces: { "": { name, dependencies } },
      packages: { control: ["control@file:control", {}] },
    }),
  };
}

export function commitToBase(f: Fixture, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(f.repo, path)), { recursive: true });
    writeFileSync(join(f.repo, path), content);
  }
  git(f.repo, "add", "--", ...Object.keys(files));
  git(f.repo, "commit", "-q", "-m", "capture layout");
  git(f.repo, "push", "-q", "origin", "main");
}

export function planCapture(
  f: Fixture,
  script = "export default () => {}",
): void {
  writeFileSync(join(dirname(launchPathOf(f)), "capture.ts"), script);
}

const captureReady = reused("captureReady", (session: string): Fixture => {
  const f = prepared({ check: COUNT_CHECK });
  writeFileSync(join(f.logs, "shot.png"), PNG);
  planCapture(f);
  fakeClaude(f, session + SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  return f;
});

export function capturing(body = WRITE_PNG, session = WRITE_SCREEN): Fixture {
  const f = captureReady(session);
  fakeCapture(f, body);
  return f;
}

export const captureAt = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "capture", worktree: worktreeOf(f) }, env);

export function commitChange(f: Fixture): void {
  const worktree = worktreeOf(f);
  const stored = launchRecord(worktree);
  const publications = Array.isArray(stored.publications)
    ? stored.publications
    : [];
  const onto = publications.at(-1)?.commit ?? stored.base;
  git(worktree, "add", "-A");
  const shape =
    git(worktree, "rev-parse", "HEAD") === onto
      ? ["-m", "change"]
      : ["--amend", "--no-edit"];
  git(worktree, "commit", "-q", "--allow-empty", ...shape);
}

export async function assertAllEnded(readPids: () => number[]) {
  let alive: number[] = [];
  const ended = await waitFor(() => {
    const pids = readPids();
    assert.ok(pids.length > 0, "expected at least one recorded PID");
    alive = pids.filter(isRunning);
    return alive.length === 0;
  }, 5_000);
  assert.ok(ended, `still running after 5 seconds: ${alive.join(" ")}`);
}

export const recordedBase = (f: Fixture): string =>
  String(launchRecord(worktreeOf(f)).base);

export const MP4 = Buffer.concat([
  Buffer.from([0, 0, 0, 24]),
  Buffer.from("ftypisom"),
  Buffer.from("0123"),
]);

export const WRITE_PNG_AND_MP4 =
  'cp "$LOGS/shot.png" "$last/list.png"\ncp "$LOGS/clip.mp4" "$last/clip.mp4"\nexit 0\n';

export const ASSET_A =
  "https://github.com/user-attachments/assets/0123abcd-4567-89ab-cdef-0123456789ab";

export const ASSET_B =
  "https://github.com/user-attachments/assets/fedcba98-7654-3210-fedc-ba9876543210";

export const imageAttached = (
  text: string,
  path: string,
  asset: string,
): string => text.replaceAll(`![${path}](${path})`, `![${path}](${asset})`);

export const videoAttached = (
  text: string,
  path: string,
  asset: string,
): string => text.replaceAll(`![${path}](${path})`, asset);

export function capturedAndReviewed(f: Fixture): void {
  assert.equal(assertSucceeded(captureAt(f)).ok, true);
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
}

export function commitAll(f: Fixture, message: string): void {
  git(worktreeOf(f), "add", "-A");
  git(worktreeOf(f), "commit", "-q", "-m", message);
}

export const withMedia = reused("withMedia", (body?: string): Fixture => {
  const f = capturing(body);
  writeFileSync(join(f.logs, "clip.mp4"), MP4);
  capturedAndReviewed(f);
  if (!body || body === WRITE_PNG_AND_MP4) bodyText(f);
  return f;
});

export const twoMedia = (): Fixture => withMedia(WRITE_PNG_AND_MP4);

export const CLIP = "capture-media/clip.mp4";

export const LIST = "capture-media/list.png";

export const bothAttached = (text: string): string =>
  videoAttached(imageAttached(text, LIST, ASSET_A), CLIP, ASSET_B);

export function assertIncludesAll(
  text: string,
  parts: string[],
  label = "",
): void {
  for (const part of parts)
    assert.ok(
      text.includes(part),
      `${label} expected ${JSON.stringify(part)} in:\n${text}`,
    );
}

export const FINDING = {
  location: "calc.ts:1",
  condition: "c",
  problem: "p",
  action: "a",
};

export const testProof = (path: string, body: string) => ({
  kind: "test",
  path,
  content: `import { expect, test } from "bun:test";\nimport { double } from "./calc.ts";\n${body}\n`,
  rule: "",
});

export const astGrepProof = (pattern: string) => ({
  kind: "ast-grep",
  path: "",
  content: "",
  rule: `id: console\nlanguage: TypeScript\nrule:\n  pattern: ${pattern}\n`,
});

export const USAGE = {
  input_tokens: 10,
  cached_input_tokens: 4,
  output_tokens: 2,
};

export type Usage = typeof USAGE;

export const sumOf = (usages: Usage[]): Usage =>
  usages.reduce(
    (sum, usage) => ({
      input_tokens: sum.input_tokens + usage.input_tokens,
      cached_input_tokens: sum.cached_input_tokens + usage.cached_input_tokens,
      output_tokens: sum.output_tokens + usage.output_tokens,
    }),
    { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 },
  );

export function refusing(f: Fixture, name: "claude" | "codex"): void {
  executable(
    f,
    name,
    `#!/bin/sh\necho called >> "$LOGS/${name}-calls"\nexit 9\n`,
  );
}

export const callCount = (
  f: Fixture,
  name: "claude" | "codex" | "capture" | "continue" | "reread" | "repair",
): number => logLines(f, `${name}-calls`).length;

export const findingsOf = (
  findings: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({
  findings,
  verified: "checked",
  ...extra,
});

export function fakeProvider(
  f: Fixture,
  provider: "agy" | "codex",
  plan: object,
  identify: string,
  respond: string,
): void {
  writeFileSync(join(f.logs, `${provider}-plan.json`), JSON.stringify(plan));
  bunCommand(
    f,
    provider,
    `${identify}
${providerPrelude(provider === "agy" ? "prompt" : "stdin", provider)}
${scriptedTurn(provider)}
const turn = readTurn();
let n = 1;
for (;;) {
  try {
    fs.closeSync(fs.openSync(logs + "/${provider}-n-" + n, "wx"));
    break;
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    n += 1;
  }
}
function usageFor(parent, current, count = n) {
  const file = id => logs + "/${provider === "agy" ? "agy-conversation" : "codex-thread"}-" + id + ".json";
  const earlier = parent !== null && fs.existsSync(file(parent)) ? JSON.parse(fs.readFileSync(file(parent), "utf8")) : {};
  const own = Object.fromEntries(Object.entries(${JSON.stringify(USAGE)}).map(([key, value]) => [key, value * count]));
  const total = Object.fromEntries(Object.entries(own).map(([key, value]) => [key, (earlier[key] || 0) + value]));
  if (current) fs.writeFileSync(file(current), JSON.stringify(total));
  return { own, total };
}
const say = (event) => process.stdout.write(JSON.stringify(event) + "\\n");
function startTurn(event) {
  if (turn.hang) fs.appendFileSync(logs + "/${provider}-hanging", process.pid + "\\n");
  if (turn.breakLaunch) {
    fs.rmSync(turn.breakLaunch);
    fs.mkdirSync(turn.breakLaunch);
  }
  if (event) say(event);
  if (turn.hang) {
    Bun.sleepSync(30000);
    process.exit(4);
  }
}
${respond}
if (turn.stderr) process.stderr.write(turn.stderr);
process.exit(turn.exit || 0);
`,
  );
}

export interface ProviderCall {
  role: string;
  args: string[];
  env: Record<string, unknown>;
  n: number;
  own: Usage;
  total: Usage;
}

export const providerCalls = (f: Fixture, name: "agy" | "codex") =>
  logLines(f, `${name}-calls`).map((line) => {
    const at = line.indexOf(" ");
    return { role: line.slice(0, at), ...JSON.parse(line.slice(at + 1)) };
  });

export function answeringClaude(f: Fixture): void {
  executable(
    f,
    "claude",
    `#!/bin/sh\necho called >> "$LOGS/claude-calls"\ncat > /dev/null\n${SESSION_CHANGE}${SESSION_REPLY}`,
  );
}

export function testProviderHolders(
  provider: "agy" | "codex",
  arrange: () => Fixture,
) {
  for (const reason of ["child-left-running", "holder-unreadable"]) {
    test(`${reason} names the recorded ${provider} group`, () => {
      const f = arrange();
      const pid = spawnSync("true").pid as number;
      mkdirSync(holdersOf(f), { recursive: true });
      const owner = holderFile(f, pid);
      if (reason === "holder-unreadable") {
        writeFileSync(owner, "not json");
        const { detail } = assertStopped(agree(f), reason);
        assert.ok(
          String(detail).includes(`no launch.ts and no ${provider} it started`),
        );
        assert.doesNotMatch(String(detail), /no claude it started/);
        return;
      }
      const left = spawn("sleep", ["30"], { detached: true, stdio: "ignore" });
      try {
        writeFileSync(
          owner,
          JSON.stringify({
            pid,
            action: "implement",
            at: new Date().toISOString(),
          }),
        );
        writeFileSync(
          holderFile(f, pid, ".children"),
          JSON.stringify([left.pid]),
        );
        const { detail, holder } = assertStopped(agree(f), reason);
        assert.deepEqual((holder as Record<string, unknown>).children, [
          left.pid,
        ]);
        for (const phrase of [
          `ended and left ${provider} running on `,
          `A ${provider} that launch.ts ended`,
          `end each group that is ${provider}`,
          `no process in those groups is ${provider}.`,
        ]) {
          assert.ok(String(detail).includes(phrase), phrase);
        }
      } finally {
        left.kill("SIGKILL");
      }
    });
  }
}

export function failedLockCheck(change = "") {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({ scripts: { "check:feedback": "exit 3" } }),
  });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  assertSucceeded(prepare(f));
  fakeClaude(f, "echo '{}' > package-lock.json\n" + change + SESSION_REPLY);
  return { f, failure: assertStopped(implementAt(f), "check-failed") };
}

export function decideFinding(
  f: Fixture,
  key: string,
  judgment: string,
  reason: string,
) {
  const args = assertSucceeded(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  ).decision_args as string[];
  return run(f, [...args, key, judgment, reason]);
}

export function legacyReview({
  evidence: _,
  panel: _panel,
  panel_seal: _seal,
  empty_seal: _empty,
  pending: _pending,
  ...review
}: Record<string, unknown>) {
  for (const side of ["self", "independent"]) {
    const earlier = review[side] as { findings: Record<string, unknown>[] };
    review[side] = {
      ...earlier,
      findings: earlier.findings.map(
        ({ evidence: _claim, ...finding }) => finding,
      ),
    };
  }
  return review;
}

export const editId = (
  path: string,
  original: string,
  fragment = original,
  from = 0,
) => {
  const index = original.indexOf(fragment, from);
  if (index < 0) throw new Error(fragment);
  const start = Buffer.byteLength(original.slice(0, index));
  return sha256(
    JSON.stringify([
      path,
      sha256(original),
      start,
      start + Buffer.byteLength(fragment),
    ]),
  );
};
