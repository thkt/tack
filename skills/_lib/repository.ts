import { type SpawnSyncReturns, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { git, readJson } from "./gate.ts";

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
  return new Set(listed.split("\0"));
}

export const runnerOf = (
  worktree: string,
  base?: string,
): { file: string; install: string[] } | null => {
  const files = base ? checkFiles(worktree, base) : undefined;
  return runnerFor(
    (lockfile) => files?.has(lockfile) ?? existsSync(join(worktree, lockfile)),
  );
};

export const nonEmpty = (value: unknown): value is string =>
  typeof value === "string" && value.trim() !== "";

export const objectOf = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export const parseObject = (text: string) => objectOf(parseJson(text));

export const parseArray = (text: string): unknown[] | null => {
  const value = parseJson(text);
  return Array.isArray(value) ? value : null;
};

const REMOTE_LINE = /^(\S+)\s+(\S+)\s+\((fetch|push)\)$/;
const GITHUB_URL =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?$/;
export const BRANCH_NAME = /^\w[\w./-]*$/;

export const REMOTE = "origin";

const remoteRepositoryOf = (repo: string): string | null => {
  const listed = runQuiet("git", ["-C", repo, "remote", "-v"], repo);
  if (listed.status !== 0) return null;
  const kinds = new Set<string>();
  const names = new Set<string>();
  for (const line of listed.stdout.split("\n")) {
    const match = REMOTE_LINE.exec(line.trim());
    if (match?.[1] !== REMOTE) continue;
    const name = GITHUB_URL.exec(match[2])?.[1];
    if (!name) return null;
    names.add(name);
    kinds.add(match[3]);
  }
  if (names.size !== 1 || !kinds.has("fetch") || !kinds.has("push"))
    return null;
  return names.values().next().value ?? null;
};

export const fixAccess = {
  action: "ask" as const,
  args: undefined,
  condition: "repository-access",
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
  return {
    reason: "remote-mismatch",
    next: fixAccess,
    detail: `The fetch and push URLs of remote ${REMOTE} in ${repo} do not all point at one repository on github.com. Fix the remote.`,
  };
};

export const remoteProblem = (
  repo: string,
  repository: string,
): RepositoryProblem | null => {
  const found = remoteRepository(repo);
  if ("reason" in found) return found;
  if (found.repository === repository) return null;
  return {
    reason: "remote-mismatch",
    next: fixAccess,
    detail: `The fetch and push URLs of remote ${REMOTE} in ${repo} point at ${found.repository}, not at ${repository} on github.com. Fix the remote.`,
  };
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
  if (typeof found?.nameWithOwner !== "string") {
    return {
      reason: "repo-unreadable",
      next: fixAccess,
      detail: `gh could not read the repository ${repository}: ${outputOf(viewed)}`,
    };
  }
  const { nameWithOwner, viewerPermission } = found;
  if (nameWithOwner !== repository) {
    return {
      reason: "repository-mismatch",
      next: fixAccess,
      detail: `GitHub names the repository ${nameWithOwner}, which differs from ${repository}, the repository that remote ${REMOTE} points at.`,
    };
  }
  return {
    viewerPermission,
    defaultBranch: objectOf(found.defaultBranchRef)?.name,
    output: outputOf(viewed),
  };
};

export const CHECK_SCRIPT = "check:feedback";

export const developmentScript = (manifest: unknown) =>
  nonEmpty(objectOf(objectOf(manifest)?.scripts)?.["check:development"])
    ? "check:development"
    : null;

export function checkDetailsOf(
  worktree: string,
  base?: string,
  required?: string[],
) {
  const files = base ? checkFiles(worktree, base) : null;
  const runner = files
    ? runnerFor((name) => files.has(name))
    : runnerOf(worktree);
  const manifest = files
    ? files.has("package.json") &&
      parseObject(git(["show", base + ":package.json"], worktree) ?? "")
    : runner && objectOf(readJson(join(worktree, "package.json")));
  const scripts = objectOf(manifest && manifest.scripts);
  const names = required ?? [CHECK_SCRIPT];
  const available = required
    ? required.every(
        (name) =>
          nonEmpty(scripts?.[name]) &&
          (!base || !/--watch\b/.test(scripts[name])),
      )
    : typeof scripts?.[CHECK_SCRIPT] === "string";
  return {
    command: runner && available ? [runner.file, "run", ...names] : null,
    development: developmentScript(manifest),
  };
}

export function checkDetailsFromTree(
  files: Pick<ReadonlySet<string>, "has">,
  manifest: string | null | undefined,
) {
  const runner = runnerFor((name) => files.has(name));
  const script = manifest
    ? objectOf(parseObject(manifest)?.scripts)?.[CHECK_SCRIPT]
    : null;
  if (typeof script !== "string") return { command: null, script: null };
  return {
    command: runner ? [runner.file, "run", CHECK_SCRIPT] : null,
    script,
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
