import { snapshotFixture } from "./_snapshot-fixture.ts";
import { execFileSync } from "node:child_process";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const GIT_ENV: Record<string, string> = {
  ...(process.env as Record<string, string>),
  GIT_AUTHOR_NAME: "git-repo-test",
  GIT_AUTHOR_EMAIL: "git-repo-test@example.com",
  GIT_COMMITTER_NAME: "git-repo-test",
  GIT_COMMITTER_EMAIL: "git-repo-test@example.com",
};

let restore: ReturnType<typeof snapshotFixture> | undefined;

export function withTempRepo<T>(fn: (repo: string) => T): T {
  using directory = mkdtempDisposableSync(join(tmpdir(), "git-repo-test-"));
  const repo = directory.path;
  if (restore) restore(repo);
  else {
    const options = { cwd: repo, env: GIT_ENV };
    execFileSync("git", ["init", "-q"], options);
    execFileSync("git", ["config", "gc.auto", "0"], options);
    execFileSync("git", ["config", "maintenance.auto", "false"], options);
    restore = snapshotFixture(repo);
  }
  return fn(repo);
}
