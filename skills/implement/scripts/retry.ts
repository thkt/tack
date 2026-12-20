/// <reference types="node" />
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { checkCommandOf } from "./check.ts";
import { nonEmpty, objectOf, runQuiet, sha256, type Prepared } from "./launch-state.ts";

export function retryDigest({ gate: { root }, stored, launch }: Prepared, tree: string) {
  const receipt = objectOf(stored.integration);
  const command = checkCommandOf(root);
  if (!command || !receipt || !nonEmpty(receipt.dir) || receipt.tree !== tree || receipt.passed !== true ||
      receipt.outcome !== "review" || !stored.verification || receipt.head !== git(["rev-parse", "HEAD"], root)) return null;
  try {
    const files: unknown[] = [];
    const scan = (path: string) => {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        files.push([path, stat.mode]);
        for (const entry of readdirSync(path).sort()) if (entry !== ".git") scan(join(path, entry));
      } else if (stat.isSymbolicLink() && realpathSync(path).startsWith(root + sep)) {
        files.push([path, realpathSync(path)]);
      } else if (stat.isFile() && stat.size <= 256 * 1024 * 1024) {
        files.push([path, stat.mode, sha256(readFileSync(path))]);
      } else throw new Error("Unresolved check input");
    };
    scan(root);
    for (const file of ["original.json", "implementation.patch", "independent.patch", "integration.json", "runs.json"])
      scan(join(receipt.dir, ".git", file));
    for (const tool of new Set(["bun", command[0]])) {
      const result = runQuiet("sh", ["-c", 'command -v "$1"', "retry", tool], root);
      if (result.status !== 0) return null;
      scan(realpathSync(result.stdout.trim()));
    }
    const index = git(["ls-files", "--stage", "-z"], root);
    return index === null ? null : sha256(JSON.stringify([launch.issue_digest, launch.base, stored.agreement_generation,
      stored.verification, receipt, files, index, command, process.execPath, process.versions, Object.keys(process.env).sort().map(key => [key, process.env[key]])]));
  } catch {
    return null;
  }
}
