import { scriptedClaude, scriptedTurn, logLines } from "./command.ts";
import { realGit } from "../../../_lib/tests/fixtures/git.ts";
import type { LaunchStep, PrepareOptions, WorktreeStep } from "./step.ts";
import { snapshotFixture } from "../../../_lib/tests/fixtures/snapshot.ts";
import { reportSchema } from "../../scripts/prompts.ts";
import { launchStorage } from "../../scripts/launch/state.ts";
import {
  panelContext,
  sealPanel,
  restoreReviews,
} from "../../scripts/review/decisions.ts";
import assert from "node:assert/strict";
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
// oxlint-disable-next-line no-restricted-imports
import { afterAll, setDefaultTimeout } from "bun:test";

const HERE = import.meta.dirname;

export const SCRIPT = join(HERE, "../../scripts/launch.ts");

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
    "REIN_FULL",
    "REIN_BASE",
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
  isolatedSteps?: boolean;
  submission?: Record<string, unknown>;
  builtBodies?: ReadonlyMap<string, string>;
}

const createdRoots: string[] = [];

interface PlannedFixture extends Fixture {
  plan: Record<string, unknown> & { next: { args: string[] } };
}
const activeSnapshots = new Set<Map<string, unknown>>();

function fixtureCache<A extends unknown[], T extends object>(
  build: (...args: A) => T,
  restore?: (saved: T) => void,
) {
  const cache = new Map<string, T>();
  return (...args: A): T => {
    activeSnapshots.add(cache);
    const key = JSON.stringify([tmpdir(), args]);
    const saved = cache.get(key);
    if (saved) {
      restore?.(saved);
      return saved;
    }
    const fresh = build(...args);
    cache.set(key, fresh);
    return fresh;
  };
}

export function useLaunchFixture(): void {
  setDefaultTimeout(300_000);
  afterAll(() => {
    for (const root of createdRoots.splice(0))
      rmSync(root, { recursive: true, force: true });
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
  const cached = fixtureCache(
    (...args: A) => {
      const fixture = build(...args);
      return { fixture, restore: snapshotFixture(fixture.root) };
    },
    ({ fixture: { root }, restore }) => {
      rmSync(root, { recursive: true, force: true });
      mkdirSync(root, { mode: 0o700 });
      restore(root);
    },
  );
  return (...args: A): T => {
    const copy = { ...cached(...args).fixture };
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

function copierOf(template: Fixture): () => Fixture {
  const restore = snapshotFixture(template.root, (root, suffix, bytes) => {
    if (!suffix.endsWith("/agent-gate/launch.json")) return;
    const stored: Stored = JSON.parse(bytes.toString());
    if (!stored.reviews?.some((r) => r.panel_seal || r.empty_seal)) return;
    restoreReviews(stored);
    const worktree = worktreeOf(layoutOf(root));
    for (const review of stored.reviews) {
      if (review.empty_seal)
        review.empty_seal = panelContext(worktree, stored, review);
      if (review.panel_seal) {
        const { panel_seal: _, ...original } = review;
        review.panel_seal = sealPanel(worktree, stored, original);
      }
    }
    return JSON.stringify(launchStorage(stored), null, 2) + "\n";
  });
  return () => {
    const root = newRoot();
    restore(root);
    return { ...template, ...layoutOf(root) };
  };
}

export function reused<A extends unknown[]>(build: (...args: A) => Fixture) {
  const cached = fixtureCache((...args: A) => copierOf(build(...args)));
  return (...args: A) => cached(...args)();
}

export const fixture = reused(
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
  const single = pulls?.startsWith("[")
    ? JSON.stringify(JSON.parse(pulls)[0] ?? null)
    : pulls;
  const byNumber = onAdjacent(
    "api",
    "repos/owner/repo/pulls/9",
    answer("gh-one.json", single),
  );
  const repoBody = answer("gh-repo-reply.json", repoReply);
  if (reply !== null) writeFileSync(ghReplyPath(f), JSON.stringify(reply));
  const body = reply === null ? FAIL : `exec cat "$LOGS/${GH_REPLY}"\n`;
  const script = `#!/bin/sh\n${onAdjacent("api", "user", userBody)}${byNumber}${onPulls(pullsBody)}${onAdjacent("repo", "view", repoBody)}${body}`;
  executable(f, "gh", script);
  const fixed = join(f.logs, "fixed-gh");
  if (reply && repoReply && user !== null && pulls !== null)
    writeFileSync(fixed, script);
  else rmSync(fixed, { force: true });
}

export function fakeGit(f: Fixture, remotes: string | null): void {
  if (remotes === null) rmSync(remotesPath(f), { force: true });
  else writeFileSync(remotesPath(f), remotes);
  writeFileSync(
    join(f.logs, "fixed-remote"),
    interceptGit(f, "", "remote/git"),
  );
}

export function interceptGit(f: Fixture, before: string, name = "git") {
  const answer = `if [ -f "$LOGS/${GIT_REMOTES}" ]; then exec cat "$LOGS/${GIT_REMOTES}"; fi\nexit 1\n`;
  const script = `#!/bin/sh\n${before}\n${onAdjacent("remote", "-v", answer)}exec '${realGit}' "$@"\n`;
  executable(f, name, script);
  return script;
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

export const launchEnv = (
  f: Fixture,
  extra: Record<string, string> = {},
  remote = true,
): NodeJS.ProcessEnv =>
  isolatedEnv({
    PATH: `${f.bin}/commands:${f.bin}:${remote ? f.bin + "/remote:" : ""}${process.env.PATH}`,
    LOGS: f.logs,
    LAUNCH_TEST_REPLACEMENT: "",
    NODE: process.execPath,
    BUN_JSC_useJIT: process.env.BUN_JSC_useJIT ?? "false",
    ...(existsSync(join(f.bin, FAKE)) && {
      BUN_OPTIONS: `--preload=${join(f.bin, "capture-preload.mjs")}`,
    }),
    ...extra,
  });

type Options = Omit<WorktreeStep, "action" | "worktree">;

export const stepArgs = (f: Fixture, args: LaunchStep) => [
  ...(f.isolatedSteps ? ["--preload", join(HERE, "preload/step.ts")] : []),
  join(HERE, "step.ts"),
  JSON.stringify(args),
];

export function run(
  f: Fixture,
  args: LaunchStep | string[],
  env: Record<string, string> = {},
  input?: string,
): SpawnSyncReturns<string> {
  const options = {
    input,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  } as const;
  const custom = existsSync(join(f.bin, "git"));
  const cli = Array.isArray(args);
  if (cli && (custom || !["start", "resume"].includes(args[0])))
    return spawnSync("bun", [SCRIPT, ...args], {
      ...options,
      env: launchEnv(f, env),
    });

  const preloads = ["--preload", join(HERE, "preload/remote.ts")];
  if (
    !custom &&
    existsSync(join(f.logs, "fixed-gh")) &&
    !existsSync(join(f.logs, "publish-gh-plan.json"))
  )
    preloads.push("--preload", join(HERE, "preload/tree.ts"));

  const remote =
    cli ||
    "repo" in args ||
    ["body", "publish", "publishable", "published", "verify"].includes(
      args.action,
    );
  const command = cli ? [SCRIPT, ...args] : stepArgs(f, args);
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
  assert.ok(f.isolatedSteps);
  return run(
    f,
    { action, worktree: worktreeOf(f) },
    { LAUNCH_TEST_REPLACEMENT: file },
  );
}

export function prepare(
  f: Fixture,
  extra: PrepareOptions = {},
): SpawnSyncReturns<string> {
  const result = run(f, {
    action: "prepare",
    repo: f.repo,
    issue: ISSUE,
    ...extra,
  });
  if (result.status === 0) f.isolatedSteps = true;
  return result;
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
  const out = outputOf(result);
  assert.equal(out.ok, true, result.stdout);
  return out;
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
export const finalize = worktreeAction("finalize");
export function acceptAndFinalize(f: Fixture) {
  fakeReviewer(f, CLEAN);
  assertSucceeded(review(f));
  return finalize(f);
}
export function implementAndFinalize(f: Fixture) {
  assertSucceeded(implementAt(f));
  return acceptAndFinalize(f);
}
export const repair = worktreeAction("repair");
export const runLaunch = worktreeAction("run");
export const agree = worktreeAction("agree");
export const reread = worktreeAction("reread");
export const continueWork = worktreeAction("continue");
export const implementAt = worktreeAction("implement");

export const baseOf = (f: Fixture): string =>
  git(f.origin, "rev-parse", "main");

export const gateDir = (worktree: string): string => {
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
  const stored = JSON.parse(
    readFileSync(join(gateDir(worktree), "launch.json"), "utf8"),
  );
  if (stored.reviews) restoreReviews(stored);
  return stored;
}

export interface Step {
  reply?: Record<string, unknown> | string;
  exit?: number;
  edit?: string;
  git?: string[][];
  issue?: Record<string, unknown>;
}

const reported = ({ quote, ...fields }: Record<string, unknown>) => ({
  quote_id: ["", SCOPE_LINE].indexOf(String(quote)),
  ...fields,
});

export const shaped = (
  session: string,
  findings: Record<string, unknown>[] = [],
  cost = 1,
): Record<string, unknown> => ({
  session_id: session,
  structured_output: {
    findings: findings.map(reported),
    verified: `${session} checked`,
  },
  total_cost_usd: cost,
  duration_ms: 10,
});

export const CLEAN = {
  self: { reply: shaped("self-1") },
  independent: { reply: shaped("ind-1") },
};

export function fakeReviewer(f: Fixture, plan: Record<string, Step>): void {
  writeFileSync(join(f.logs, "plan.json"), JSON.stringify(plan));
  scriptedClaude(
    f,
    `
const resumed = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : null;
const name = process.env.TACK_LAUNCH_ROLE === "again" ? "again-" + resumed : process.env.TACK_LAUNCH_ROLE;
const evidence = args.includes("--add-dir") && (name === "self" || name === "independent")
  ? args[args.indexOf("--add-dir") + 1] : undefined;
const files = evidence && fs.readdirSync(evidence);
const diff = evidence && fs.readFileSync(evidence + "/changes.diff", "utf8");
fs.appendFileSync(logs + "/calls", name + "\\n");
fs.writeFileSync(logs + "/" + name + ".json", JSON.stringify({ cwd: process.cwd(), args, stdin, files, diff }));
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

export const proofImplemented = reused((): Fixture => {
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
): {
  cwd: string;
  args: string[];
  stdin: string;
  files?: string[];
  diff?: string;
} => JSON.parse(readFileSync(join(f.logs, `${name}.json`), "utf8"));

export const flagValue = (args: string[], flag: string): string => {
  const index = args.indexOf(flag);
  assert.ok(index >= 0, `Missing ${flag}`);
  const value = args[index + 1];
  assert.ok(value && !value.startsWith("--"), `Missing value for ${flag}`);
  return value;
};

export function assertJsonOutput(args: string[]) {
  assert.equal(flagValue(args, "--output-format"), "json");
  assert.ok(!args.includes("--verbose"));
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
  assertJsonOutput(args);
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

export const rejected = reused((): Fixture => {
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
    findings: findings.map(reported),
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
  rewriteLaunch(f, (stored) => ({
    ...stored,
    base: parent,
    verification: { ...(stored.verification as object), base: parent },
  }));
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

export const resolution = (path: string, before: string, after: string) => ({
  reply: {
    files: { [path]: [{ before, after }] },
    corrections: [],
    findings: [],
  },
});
export const sampleTest = (name: string) =>
  `import test from "node:test"; test("${name}", () => {});\n`;

export function fakeRounds(f: Fixture, script: Script): void {
  const plan = {
    verify: [
      {
        files: { "result.test.ts": sampleTest("verify 0") },
        reply: {
          session_id: "verifier",
          result: JSON.stringify({
            expected: "observable outcome",
            conditions: [{ clause: "observable outcome", method: "test" }],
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
    reductionVerdict?: "weakened";
    replacement?: string;
  },
) {
  scriptedClaude(
    f,
    `
if (process.env.TACK_LAUNCH_ROLE === "mapping") {
  const data = JSON.parse(stdin.split("\\n").at(-1));
  if (data.omittedInput) Object.assign(data,JSON.parse(fs.readFileSync(data.omittedInput,"utf8")));
  const cases = data.files.flatMap(([path, rows]) =>
    rows.map(([id, status, name]) => ({id, status, name, path, required:data.required.includes(path)})));
  const { independentDir, branchDir } = JSON.parse(fs.readFileSync(".git/original.json","utf8"));
  const runs = {
    independent: independentDir + "/.git/runs.json",
    implementation: branchDir + "/.git/runs.json",
    joined: process.cwd() + "/.git/runs.json",
  };
  fs.writeFileSync(logs+"/mapping-runs",JSON.stringify(runs));
  ${hooks.mapping ?? ""}
  fs.writeFileSync(logs+"/mapping-input",JSON.stringify(data));
  while (fs.existsSync(logs+"/pause-mapping")) Bun.sleepSync(20);
  if (fs.existsSync(logs+"/interrupt-mapping") && fs.existsSync(logs+"/"+fs.readFileSync(logs+"/interrupt-mapping","utf8")+"-0-stdin") && !fs.existsSync(logs+"/interrupted-once")) {
    fs.writeFileSync(logs+"/interrupted-once","yes");
    process.exit(1);
  }
  const effective = ${hooks.effective ?? true};
  const executed=cases.filter(c=>c.required&&!c.status.endsWith("?"));
  const failures=cases.filter(c=>c.status.endsWith("F")).map(c=>({id:c.id,verdict:c.status==="FFF"&&!c.required?"shared":"implementation",evidence:c.name}));
  const conditions=data.conditions.map((entry,id)=>({id,caseIds:executed.map(c=>c.id),verdict:!effective?"verification":executed.some(c=>c.status.endsWith("F"))?"implementation":"test",evidence:"fixture"}));
  const changes=data.changes.map((entry,id)=>({id,verdict:entry.kind?${JSON.stringify(hooks.reductionVerdict ?? "preserved")}:"preserved",evidence:"fixture"}));
  for(const row of changes) if(data.changes[row.id].kind==="removed") row.caseIds=executed.filter(c=>c.path===${JSON.stringify(hooks.replacement)}).map(c=>c.id);
  process.stdout.write(JSON.stringify({type:"result",session_id:"mapper",result:JSON.stringify({conditions,changes,failures,evidence:"fixture"})}));
  process.exit(0);
}
if (process.env.TACK_LAUNCH_ROLE === "resolve") {
  fs.appendFileSync(logs + "/resolve-calls", "resolve\\n");
  const solution = JSON.parse(fs.readFileSync(logs + "/script.json", "utf8")).resolve;
  if (!solution) process.exit(1);

  process.stdout.write(JSON.stringify({type:"result", session_id:"resolver", result:JSON.stringify(solution[0].reply)}));
  process.exit(0);
}
function roleOf() {
  const phase = process.env.TACK_LAUNCH_ROLE;
  return phase==="draft"?"verify":phase;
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
if (turn.reply?.session_id === "$session")
  turn.reply.session_id = args.includes("--resume") ? args[args.indexOf("--resume") + 1] : "s-1";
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
    session_id: "$session",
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

export const prepared = reused((config?: Record<string, unknown>): Fixture => {
  const f = config ? fixture(config) : fixture();
  assertSucceeded(prepare(f));
  return f;
});

export const CHANGED_BODY = {
  ...ISSUE_REPLY,
  body: "body changed after prepare",
};

const issueBlockOf = ({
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

export const launchFile = (f: Fixture): string =>
  readFileSync(launchPathOf(f), "utf8");

export const storedLaunch = (f: Fixture) => JSON.parse(launchFile(f));

export const AGREED_DIGEST = digestOf(CHANGED_BODY);

export const REREAD_REPLY = `echo '{"type":"result","session_id":"s-1","result":"reread","total_cost_usd":0.3,"duration_ms":700}'\n`;

export const accepted = reused((): Fixture => {
  const f = implemented();
  assertSucceeded(acceptAndFinalize(f));
  return f;
});

export const CONTINUE_REPLY = `echo '{"type":"result","session_id":"s-1","result":"continued","total_cost_usd":0.4,"duration_ms":800}'\n`;

export const unfinished = reused((): Fixture => {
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

export const interrupted = reused((): Fixture => {
  const f = prepared();
  fakeImplementer(f, [{ exit: 3 }]);
  assertStopped(implementAt(f), "child-failed");
  fakeImplementer(f, []);
  return f;
});

export const interruptedId = (f: Fixture): string =>
  String(implementRecordOf(f).session_id);

export const TWO_TURNS = {
  type: "result",
  session_id: "s-1",
  earlier_results: ["first report"],
  result: "second note",
  total_cost_usd: 0.6,
  duration_ms: 300,
};

export const JOINED_REPLY = "first report\n\nsecond note";

export const printing = (reply: object) => `echo '${JSON.stringify(reply)}'\n`;

export const headOf = (f: Fixture, rev = "HEAD"): string =>
  git(worktreeOf(f), "rev-parse", rev);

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

export const FAKE = "fake-capture";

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

export function commitChange(f: Fixture): void {
  const worktree = worktreeOf(f);
  const stored = launchRecord(worktree);
  const onto =
    (stored.publication as { commit: string } | undefined)?.commit ??
    stored.base;
  git(worktree, "add", "-A");
  const shape =
    git(worktree, "rev-parse", "HEAD") === onto
      ? ["-m", "change"]
      : ["--amend", "--no-edit"];
  git(worktree, "commit", "-q", "--allow-empty", ...shape);
}

export const recordedBase = (f: Fixture): string =>
  String(launchRecord(worktreeOf(f)).base);

export function commitAll(f: Fixture, message: string): void {
  git(worktreeOf(f), "add", "-A");
  git(worktreeOf(f), "commit", "-q", "-m", message);
}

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

export function refusing(f: Fixture, name: "claude" | "codex"): void {
  executable(
    f,
    name,
    `#!/bin/sh\necho called >> "$LOGS/${name}-calls"\nexit 9\n`,
  );
}

export const callCount = (
  f: Fixture,
  name:
    | "claude"
    | "codex"
    | "capture"
    | "continue"
    | "reread"
    | "repair"
    | "resolve",
): number => logLines(f, `${name}-calls`).length;

export const findingsOf = (
  findings: Record<string, unknown>[],
  extra: Record<string, unknown> = {},
) => ({
  findings: findings.map(reported),
  verified: "checked",
  ...extra,
});

export function answeringClaude(f: Fixture): void {
  executable(
    f,
    "claude",
    `#!/bin/sh\necho called >> "$LOGS/claude-calls"\ncat > /dev/null\n${SESSION_CHANGE}${SESSION_REPLY}`,
  );
}

export function failedLockCheck(change = "") {
  const f = fixture();
  commitToBase(f, {
    "package.json": JSON.stringify({ scripts: { "check:feedback": "exit 3" } }),
  });
  writeFileSync(join(f.bin, "npm"), "#!/bin/sh\nexit 3\n", { mode: 0o755 });
  assertSucceeded(prepare(f));
  fakeClaude(f, "echo '{}' > package-lock.json\n" + change + SESSION_REPLY);
  return { f, failure: assertStopped(implementAndFinalize(f), "check-failed") };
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

export function prepareResume(
  f = fixture(),
  restrictions?: PrepareOptions["restrictions"],
) {
  assertSucceeded(
    run(f, { action: "prepare", repo: f.repo, issue: ISSUE, restrictions }),
  );
  return f;
}

export const prepareVerification = (f: Fixture) =>
  prepareResume(f, { no_publish: true });

export function verifiedWork(f = fixture(), screen = false) {
  prepareResume(f);
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, screen }] });
  assertSucceeded(implementAt(f));
  return f;
}
export function assertInvalidated(f: Fixture, before: Record<string, unknown>) {
  const after = storedLaunch(f);
  assert.equal(after.verification.invalidated_digest, before.issue_digest);
  assert.equal(
    after.agreement_generation,
    Number(before.agreement_generation ?? 0) + 1,
  );
  const previous = after.invalidated_work.at(-1);
  assert.equal(previous.reason, "agreement");
  assert.deepEqual(previous.verification, before.verification);
  assert.deepEqual(previous.implement, before.implement);
  assert.equal(after.parallel_runs, undefined);
  for (const field of [
    "issue_digest",
    "base",
    "reviews",
    "repairs",
    "rereads",
    "continues",
    "publication",
  ])
    assert.deepEqual(after[field], before[field], field);
}
export function confirmInterrupted(f: Fixture) {
  const failure = assertStopped(implementAt(f), "verification-failed");
  const next = failure.next as { condition: string; args: string[] };
  assert.equal(next.condition, "interrupted-diff");
  assert.equal(next.args[2], "--resume-partial");
  return implementAt(f, { resumePartial: next.args[3] });
}
export function stepPlan(f: Fixture, running = false) {
  const result = run(f, { action: "plan", worktree: worktreeOf(f), running });
  assert.equal(result.status, 0, result.stderr);
  return outputOf(result);
}
