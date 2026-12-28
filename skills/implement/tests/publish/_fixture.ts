import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Fixture,
  ASSET_A,
  ASSET_B,
  ISSUE_REPLY,
  ISSUE,
  REPO_REPLY,
  PR_URL,
  BRANCH,
  ghReplyPath,
  bunCommand,
  git,
  worktreeOf,
  PUBLISHED,
  isolatedEnv,
  outputOf,
  run,
} from "../fixtures/_launch-fixture.ts";
type GhCall =
  | "repo"
  | "view"
  | "checks"
  | "ready"
  | "issue"
  | "pulls"
  | "create"
  | "edit"
  | "issue-create"
  | "search"
  | "issue-list";

type PullsReply = "live" | { live: Record<string, unknown> } | unknown[];

export interface PublishGh {
  repo?: Record<string, unknown>;
  pr?: { number: number; body: string } | null;
  pulls?: PullsReply[];
  view?: { stdout: string; status?: number };
  rollup?: { stdout: string; status?: number };
  checks?: { stdout: string; stderr?: string; status?: number };
  failCreate?: number[];
  createdOnFail?: boolean;
  createStdout?: string;
  failEdit?: number[];
  during?: { call: GhCall; index: number; shell: string };
}

interface RecordedGh {
  args: string[];
  cwd: string;
  body: string | null;
}

const publishGhPlanPath = (f: Fixture): string =>
  join(f.logs, "publish-gh-plan.json");

const publishGhStatePath = (f: Fixture): string =>
  join(f.logs, "publish-gh-state.json");

export function pullReads(f: Fixture): number {
  return (
    JSON.parse(readFileSync(publishGhStatePath(f), "utf8")).counts.pulls ?? 0
  );
}

export function fakePublishGh(f: Fixture, plan: PublishGh = {}): void {
  writeFileSync(ghReplyPath(f), JSON.stringify(ISSUE_REPLY));
  writeFileSync(publishGhPlanPath(f), JSON.stringify(plan));
  writeFileSync(
    publishGhStatePath(f),
    JSON.stringify({ pr: plan.pr ?? null, counts: {} }),
  );
  const settings = {
    plan: publishGhPlanPath(f),
    issueNumber: ISSUE,
    state: publishGhStatePath(f),
    issue: ghReplyPath(f),
    logs: f.logs,
    origin: f.origin,
    branch: BRANCH,
    repo: REPO_REPLY,
    url: PR_URL.slice(0, PR_URL.lastIndexOf("/") + 1),
    image: ASSET_A,
    video: ASSET_B,
  };
  bunCommand(
    f,
    "gh",
    `
const { spawnSync } = require("node:child_process");
const s = ${JSON.stringify(settings)};
const plan = JSON.parse(fs.readFileSync(s.plan, "utf8"));
const state = JSON.parse(fs.readFileSync(s.state, "utf8"));
const save = () => fs.writeFileSync(s.state, JSON.stringify(state));
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const call =
  args[0] === "issue" && args[1] === "view" ? "issue"
  : args[0] === "api" && args[1] === "user" ? "user"
  : args[0] === "api" && (String(args[1]).endsWith("/pulls") || String(args[1]).startsWith("repos/owner/repo/pulls/")) ? "pulls"
  : args[0] === "repo" && args[1] === "view" ? "repo"
  : args[0] === "pr" && ["view", "checks", "ready"].includes(args[1]) ? args[1]
  : args[0] === "pr" && args[1] === "create" ? "create"
  : args[0] === "pr" && args[1] === "edit" ? "edit"
  : args[0] === "issue" && args[1] === "create" ? "issue-create"
  : args[0] === "api" && args[1] === "search/issues" ? "search"
  : args[0] === "api" && args.includes("repos/owner/repo/issues") ? "issue-list"
  : "unknown";
const index = (state.counts[call] || 0) + 1;
state.counts[call] = index;
save();
if (plan.during && plan.during.call === call && plan.during.index === index) {
  spawnSync("/bin/sh", ["-c", plan.during.shell], { stdio: ["ignore", 2, 2] });
}
const record = (body) => fs.writeFileSync(s.logs + "/gh-" + call + "-" + index + ".json", JSON.stringify({ args, cwd: process.cwd(), body }));
const bodyFile = flag("--body-file") === "-" ? 0 : flag("--body-file");
const stored = (body) => body.replaceAll("\\\\u0000", "\\\\^@");
const fail = () => {
  process.stderr.write("gh " + call + "  failed\\n   on purpose\\n");
  process.exit(1);
};
const livePull = () => {
  const head = spawnSync("git", ["-C", s.origin, "rev-parse", "--verify", "--quiet", "refs/heads/" + s.branch], { encoding: "utf8" });
  return {
    number: state.pr.number,
    html_url: s.url + state.pr.number,
    state: "open",
    draft: false,
    user: { login: "launch-test" },
    head: { ref: s.branch, sha: head.status === 0 ? head.stdout.trim() : null, repo: { full_name: "owner/repo" } },
    base: { ref: state.pr.base || "main", repo: { full_name: "owner/repo" } },
    body: state.pr.body,
  };
};
if (call === "issue") {
  process.stdout.write(fs.readFileSync(s.issue, "utf8"));
} else if (call === "user") {
  process.stdout.write("launch-test\\n");
} else if (call === "repo") {
  process.stdout.write(JSON.stringify(plan.repo || s.repo));
} else if (call === "pulls") {
  const reply = (plan.pulls || [])[index - 1] || "live";
  const live = state.pr === null ? [] : [livePull()];
  const pulls = Array.isArray(reply) ? reply : reply === "live" ? live : live.map((pull) => ({ ...pull, ...reply.live }));
  process.stdout.write(JSON.stringify(args[1].endsWith("/pulls") ? pulls : pulls[0] ?? null));
} else if (call === "view" || call === "checks") {
  record(null);
  const rollup = call === "view" && flag("--json") === "statusCheckRollup";
  const reply = rollup ? plan.rollup : plan[call];
  const value = rollup ? { statusCheckRollup: [] } : call === "view"
    ? { closingIssuesReferences: [{ number: s.issueNumber, repository: { owner: { login: "owner" }, name: "repo" } }] }
    : [{ name: "check", state: "SUCCESS", bucket: "pass" }];
  process.stdout.write(reply?.stdout ?? JSON.stringify(value));
  process.stderr.write(reply?.stderr ?? "");
  process.exitCode = reply?.status ?? 0;
} else if (call === "ready") {
  record(null);
  fail();
} else if (call === "create") {
  const body = fs.readFileSync(bodyFile, "utf8");
  record(body);
  const remember = () => {
    state.pr = { number: 9, body: stored(body), base: flag("--base") };
    save();
  };
  if ((plan.failCreate || []).includes(index)) {
    if (plan.createdOnFail) remember();
    fail();
  }
  remember();
  process.stdout.write(plan.createStdout === undefined ? s.url + "9\\n" : plan.createStdout);
} else if (call === "edit") {
  const body = bodyFile === null ? null : fs.readFileSync(bodyFile, "utf8");
  record(body);
  if ((plan.failEdit || []).includes(index)) fail();
  if (body !== null) {
    let text = body;
    args.forEach((arg, at) => {
      if (arg !== "--attach") return;
      const path = args[at + 1];
      fs.copyFileSync(path, s.logs + "/attached-" + path.split("/").pop());
      const attached = /\\.webm$/i.test(path) ? s.video : "![" + path + "](" + s.image + ")";
      text = text.replaceAll("![" + path + "](" + path + ")", () => attached);
    });
    state.pr = { ...state.pr, body: stored(text) };
    save();
  }
} else if (["search", "issue-list", "issue-create"].includes(call)) {
  record(null);
  fail();
} else {
  process.stderr.write("unknown gh call\\n");
  process.exit(1);
}
`,
  );
  if (!plan.during) {
    writeFileSync(
      join(f.logs, "publish-reader"),
      readFileSync(join(f.bin, "commands/gh.js")),
    );
    writeFileSync(
      join(f.logs, "publish-repo"),
      JSON.stringify(plan.repo ?? REPO_REPLY),
    );
  } else rmSync(join(f.logs, "publish-reader"), { force: true });
}

export const ghCallsOf = (f: Fixture, call: GhCall): RecordedGh[] =>
  readdirSync(f.logs)
    .filter((name) => name.startsWith(`gh-${call}-`) && name.endsWith(".json"))
    .sort(
      (a, b) =>
        Number(a.slice(`gh-${call}-`.length, -5)) -
        Number(b.slice(`gh-${call}-`.length, -5)),
    )
    .map((name) => JSON.parse(readFileSync(join(f.logs, name), "utf8")));

export function onOrigin(
  f: Fixture,
  sha: string,
  pr: { number: number; body: string },
): void {
  git(worktreeOf(f), "push", "-q", f.origin, `${sha}:refs/heads/${BRANCH}`);
  const statePath = publishGhStatePath(f);
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  writeFileSync(statePath, JSON.stringify({ ...state, pr }));
}

export const originBranchOf = (f: Fixture): string | null => {
  const result = spawnSync(
    "git",
    [
      "-C",
      f.origin,
      "rev-parse",
      "--verify",
      "--quiet",
      `refs/heads/${BRANCH}`,
    ],
    { env: isolatedEnv(), encoding: "utf8" },
  );
  return result.status === 0 ? result.stdout.trim() : null;
};

export const publish = (
  f: Fixture,
  env: Record<string, string> = {},
  id?: string,
) => {
  const worktree = worktreeOf(f);
  const request =
    id ??
    (
      outputOf(run(f, { action: "body", worktree }, env)).next as {
        args?: string[];
      }
    )?.args?.[3] ??
    "";
  return run(
    f,
    {
      action: "publish",
      worktree,
      submission: {
        id: request,
        input: JSON.stringify(f.submission ?? PUBLISHED),
      },
    },
    env,
  );
};
