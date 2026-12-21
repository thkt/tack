/// <reference types="node" />
import { createTempDir, removeTempDir } from "../sweep-temp-dirs.ts";
import { join } from "node:path";
import { git } from "../gate_record.ts";

export function legacyTreeHash(root: string): string | null {
  const scratch = createTempDir("done-gate-index-");
  try {
    const trackedButIgnored = git(
      ["ls-files", "-z", "-ci", "--exclude-standard"],
      root,
    );
    const env = { ...process.env, GIT_INDEX_FILE: join(scratch, "index") };
    if (trackedButIgnored === null || git(["add", "-A"], root, env) === null)
      return null;
    if (
      trackedButIgnored &&
      git(
        ["update-index", "--add", "--remove", "-z", "--stdin"],
        root,
        env,
        trackedButIgnored,
      ) === null
    )
      return null;
    return git(["write-tree"], root, env) || null;
  } finally {
    removeTempDir(scratch);
  }
}
