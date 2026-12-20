/// <reference types="node" />
import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join, sep } from "node:path";
import { git } from "../../_lib/gate_record.ts";
import { checkCommandOf } from "./check.ts";
import { nonEmpty, objectOf, runQuiet, sha256, type Prepared } from "./launch-state.ts";

const bunBuildInfo = (data: Buffer, root: string) =>
  data.length > 26 && data.subarray(0, 10).toString() === "bun check\0" &&
  data.readBigUInt64LE(10) === BigInt(data.length - 26) && data.includes(join(root, "tsconfig.json"));

export function retrySnapshot({ gate: { root }, stored, launch }: Prepared, tree: string) {
  const receipt = objectOf(stored.integration);
  const command = checkCommandOf(root);
  if (!command || !receipt || !nonEmpty(receipt.dir) || receipt.tree !== tree || receipt.passed !== true ||
      receipt.outcome !== "review" || !stored.verification || receipt.head !== git(["rev-parse", "HEAD"], root)) return null;
  try {
    const files: unknown[] = [];
    const buildInfo = join(root, "tsconfig.bun-check.tsbuildinfo");
    let output: [number, string] | undefined;
    const scan = (path: string) => {
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        files.push([path, stat.mode]);
        for (const entry of readdirSync(path).sort()) if (entry !== ".git") scan(join(path, entry));
      } else if (stat.isSymbolicLink() && realpathSync(path).startsWith(root + sep)) {
        files.push([path, realpathSync(path)]);
      } else if (stat.isFile() && stat.size <= 256 * 1024 * 1024) {
        const data = readFileSync(path);
        if (path === buildInfo && stat.nlink === 1 && !(stat.mode & 0o111) &&
            bunBuildInfo(data, root) && git(["check-ignore", "-q", "--", path], root) !== null)
          output = [stat.mode, sha256(data)];
        else files.push([path, stat.mode, sha256(data)]);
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
    if (index === null) return null;
    const inputs = sha256(JSON.stringify([launch.issue_digest, launch.base, stored.agreement_generation,
      stored.verification, receipt, files, index, command, process.execPath, process.versions, Object.keys(process.env).sort().map(key => [key, process.env[key]])]));
    return { inputs, hasOutput: !!output, digest: sha256(JSON.stringify([inputs, output])) };
  } catch {
    return null;
  }
}
