import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export function referenceTree(root: string, seed?: string) {
  const ignored = execFileSync(
    "git",
    ["ls-files", "-z", "-ci", "--exclude-standard"],
    { cwd: root },
  );
  const scratch = mkdtempSync(join(tmpdir(), "tree-hash-reference-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") };
    const run = (args: string[], input?: Buffer) =>
      execFileSync("git", args, { cwd: root, env, input, encoding: "utf8" });
    if (seed) run(["read-tree", seed]);
    run(["add", "-A"]);
    if (ignored.length)
      run(["update-index", "--add", "--remove", "-z", "--stdin"], ignored);
    return run(["write-tree"]).trimEnd();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
