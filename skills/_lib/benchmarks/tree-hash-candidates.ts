/// <reference types="node" />
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../gate_record.ts";

export function candidate(seed: boolean) {
  const trees = new Map<string, string>();
  const samples: { ms: number; bytes: number; calls: number }[] = [];
  return {
    samples,
    hash(root: string): string | null {
      const start = performance.now();
      const scratch = mkdtempSync(join(tmpdir(), "tree-hash-comparison-"));
      const index = join(scratch, "index");
      const env = { ...process.env, GIT_INDEX_FILE: index };
      let calls = 0;
      const run = (args: string[], isolated = true, input?: string) => {
        calls++;
        return git(args, root, isolated ? env : process.env, input);
      };
      try {
        const ignored = run(
          ["ls-files", "-z", "-ci", "--exclude-standard"],
          false,
        );
        const previous = trees.get(root);
        if (seed && previous && run(["read-tree", previous]) === null)
          return null;
        if (ignored === null || run(["add", "-A"]) === null) return null;
        if (
          ignored &&
          run(
            ["update-index", "--add", "--remove", "-z", "--stdin"],
            true,
            ignored,
          ) === null
        )
          return null;
        const tree = run(["write-tree"]) || null;
        if (tree) trees.set(root, tree);
        return tree;
      } finally {
        samples.push({
          ms: performance.now() - start,
          bytes: statSync(index, { throwIfNoEntry: false })?.size ?? 0,
          calls,
        });
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  };
}

export const userIndex = (root: string) =>
  readFileSync(join(root, ".git", "index"));
