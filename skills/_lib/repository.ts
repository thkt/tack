/// <reference types="node" />
import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { git, readJson } from "./gate_record.ts";

export const oneLine = (text: string): string =>
  text.trim().replace(/\s+/g, " ");

export const outputOf = (
  run: Pick<SpawnSyncReturns<string>, "stdout" | "stderr" | "error">,
): string =>
  oneLine(
    `${run.stdout ?? ""} ${run.stderr ?? ""} ${run.error?.message ?? ""}`,
  );

export const runQuiet = (
  file: string,
  args: string[],
  cwd: string,
): SpawnSyncReturns<string> =>
  spawnSync(file, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

const INSTALL_BY_LOCKFILE: [string, string, string[]][] = [
  ["bun.lock", "bun", ["install", "--frozen-lockfile", "--ignore-scripts"]],
  ["package-lock.json", "npm", ["ci", "--ignore-scripts"]],
];

export const lockfiles = INSTALL_BY_LOCKFILE.map(([name]) => name);

function runnerFor(has: (name: string) => boolean) {
  const found = INSTALL_BY_LOCKFILE.find(([lockfile]) => has(lockfile));
  return found === undefined ? null : { file: found[1], install: found[2] };
}

function checkFiles(worktree: string, base: string) {
  const listed = git(
    [
      "ls-tree",
      "--full-tree",
      "--name-only",
      "-z",
      base,
      "--",
      "package.json",
      ...lockfiles,
    ],
    worktree,
  );
  if (listed === null) throw new Error(`Cannot list files of ${base}.`);
  return listed.split("\0");
}

export const runnerOf = (
  worktree: string,
  base?: string,
): { file: string; install: string[] } | null => {
  const files = base ? checkFiles(worktree, base) : undefined;
  return runnerFor((lockfile) =>
    files ? files.includes(lockfile) : existsSync(join(worktree, lockfile)),
  );
};

export const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

export const objectOf = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export const parseObject = (text: string): Record<string, unknown> | null => {
  try {
    return objectOf(JSON.parse(text));
  } catch {
    return null;
  }
};

const REMOTE_LINE = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/;
const GITHUB_URL =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
export const BRANCH_NAME = /^\w[\w./-]*$/;

export const REMOTE = "origin";

const remoteRepositoryOf = (repo: string): string | null => {
  const listed = runQuiet("git", ["-C", repo, "remote", "-v"], repo);
  const lines = (listed.status === 0 ? listed.stdout : "")
    .split("\n")
    .map((line) => REMOTE_LINE.exec(line.trim()))
    .filter(
      (match): match is RegExpExecArray =>
        match !== null && match[1] === REMOTE,
    );
  const kinds = new Set(lines.map((match) => match[3]));
  const names = new Set(lines.map((match) => GITHUB_URL.exec(match[2])?.[1]));
  const [name] = names;
  return kinds.has("fetch") &&
    kinds.has("push") &&
    names.size === 1 &&
    name !== undefined
    ? name
    : null;
};

export const fixAccess = {
  action: "ask" as const,
  args: undefined,
  instruction:
    "remote URL、gh の host・認証と権限を人に確認する。別の主体に切り替えない。",
};
type RepositoryProblem = {
  reason: string;
  detail: string;
  next: typeof fixAccess;
};

export const remoteRepository = (
  repo: string,
): { repository: string } | RepositoryProblem => {
  const host = (process.env.GH_HOST ?? "").trim();
  if (host !== "" && host !== "github.com") {
    return {
      reason: "gh-host",
      next: fixAccess,
      detail: `GH_HOST points at ${host}. launch.ts handles only github.com.`,
    };
  }
  const repository = remoteRepositoryOf(repo);
  if (repository !== null) return { repository };
  const detail = `The fetch and push URLs of remote ${REMOTE} in ${repo} do not all point at one repository on github.com. Fix the remote.`;
  return { reason: "remote-mismatch", next: fixAccess, detail };
};

export const remoteProblem = (
  repo: string,
  repository: string,
): RepositoryProblem | null => {
  const found = remoteRepository(repo);
  if ("reason" in found) return found;
  if (found.repository === repository) return null;
  const detail = `The fetch and push URLs of remote ${REMOTE} in ${repo} point at ${found.repository}, not at ${repository} on github.com. Fix the remote.`;
  return { reason: "remote-mismatch", next: fixAccess, detail };
};

export const repositoryInfoOf = (
  repository: string,
  repo: string,
):
  | { viewerPermission: unknown; defaultBranch: unknown; output: string }
  | RepositoryProblem => {
  const viewed = runQuiet(
    "gh",
    [
      "repo",
      "view",
      repository,
      "--json",
      "nameWithOwner,viewerPermission,defaultBranchRef",
    ],
    repo,
  );
  const found = viewed.status === 0 ? parseObject(viewed.stdout) : null;
  if (!found || typeof found.nameWithOwner !== "string") {
    return {
      reason: "repo-unreadable",
      next: fixAccess,
      detail: `gh could not read the repository ${repository}: ${outputOf(viewed)}`,
    };
  }
  const { nameWithOwner, viewerPermission } = found;
  if (nameWithOwner !== repository) {
    const detail = `GitHub names the repository ${nameWithOwner}, which differs from ${repository}, the repository that remote ${REMOTE} points at.`;
    return { reason: "repository-mismatch", next: fixAccess, detail };
  }
  return {
    viewerPermission,
    defaultBranch: objectOf(found.defaultBranchRef)?.name,
    output: outputOf(viewed),
  };
};

export const CHECK_SCRIPT = "check:feedback";

export const checkDetailsOf = (worktree: string, base?: string) => {
  if (base) {
    const files = checkFiles(worktree, base);
    const manifest = files.includes("package.json")
      ? git(["show", `${base}:package.json`], worktree)
      : null;
    return checkDetails(
      runnerFor((name) => files.includes(name)),
      parseObject(manifest ?? ""),
    );
  }
  const runner = runnerOf(worktree);
  return checkDetails(
    runner,
    runner && objectOf(readJson(join(worktree, "package.json"))),
  );
};

export function checkDetailsFromTree(
  files: ReadonlyMap<string, string>,
  manifest: string | undefined,
) {
  return checkDetails(
    runnerFor((name) => files.has(name)),
    parseObject(manifest ?? ""),
  );
}

function checkDetails(
  runner: ReturnType<typeof runnerFor>,
  manifest: Record<string, unknown> | null,
) {
  const script = objectOf(manifest?.scripts)?.[CHECK_SCRIPT];
  return {
    command:
      runner && typeof script === "string"
        ? [runner.file, "run", CHECK_SCRIPT]
        : null,
    script: typeof script === "string" ? script : null,
  };
}

export const fetchBase = (repo: string, branch: string) => {
  const ref = `refs/remotes/${REMOTE}/${branch}`;
  const fetched = spawnSync(
    "git",
    ["-C", repo, "fetch", REMOTE, `refs/heads/${branch}:${ref}`],
    { cwd: repo, stdio: ["ignore", 2, 2] },
  );
  const base =
    fetched.status === 0
      ? git(["rev-parse", "--verify", `${ref}^{commit}`], repo)
      : null;
  return (
    base ?? {
      reason: "fetch-failed",
      detail: `git fetch ${REMOTE} ${branch} exited ${fetched.status ?? fetched.error?.message ?? fetched.signal}; no verified commit.`,
    }
  );
};
