import { git } from "../../../_lib/gate.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

function rawDiff(root: string, base: string, tree: string, ...flags: string[]) {
  return spawnSync(
    "git",
    [
      "diff",
      "--no-renames",
      "--no-ext-diff",
      "--raw",
      "--no-abbrev",
      "-z",
      ...flags,
      base,
      tree,
    ],
    { cwd: root, maxBuffer: Infinity },
  );
}

export function treeChanges(root: string, base: string, tree: string) {
  const diff = rawDiff(root, base, tree);
  assert(diff.status === 0 && !diff.error, "Cannot list tree changes");
  return parseChanges(diff.stdout);
}

export function patchBetween(root: string, base: string, tree: string) {
  const diff = rawDiff(root, base, tree, "--binary");
  if (diff.status !== 0 || diff.error) return null;
  const output = diff.stdout;
  if (!output.length) return { changes: [], patch: "" };
  const split = output.indexOf("\0\0");
  if (split < 0 || split + 2 === output.length) return null;
  try {
    return {
      changes: parseChanges(output.subarray(0, split + 1)),
      patch: output.toString("utf8", split + 2),
    };
  } catch {
    return null;
  }
}

function parseChanges(raw: Buffer) {
  const records = new TextDecoder("utf-8", { fatal: true })
    .decode(raw)
    .split("\0");
  assert(records.pop() === "", "Invalid tree changes");
  const changes = [];
  for (let i = 0; i < records.length; i += 2) {
    const entry = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([AMDT])$/.exec(
      records[i],
    );
    const path = records[i + 1];
    assert(entry && path, "Invalid tree change");
    const [, oldMode, newMode, oldId, newId, status] = entry;
    assert(
      (oldMode === "000000") === (status === "A") &&
        (newMode === "000000") === (status === "D"),
      "Invalid file modes",
    );
    const regular = [oldMode, newMode].every(
      (mode) => mode === "000000" || mode.startsWith("100"),
    );
    changes.push({
      path,
      regular,
      newMode,
      before: status === "A" ? null : oldId,
      after: status === "D" ? null : newId,
    });
  }
  return changes;
}

export const apply = (dir: string, patch: string, ...flags: string[]) =>
  !patch ||
  git(
    ["apply", "--whitespace=nowarn", ...flags, "-"],
    dir,
    process.env,
    patch,
  ) !== null;

export function mergeTests(
  dir: string,
  base: string,
  source: string,
  patch: string,
  reviewed: Set<string>,
) {
  if (!apply(dir, patch, "--cached")) return null;
  const independent = git(["write-tree"], dir);
  if (!independent || git(["read-tree", base], dir) === null) return null;
  const result = spawnSync(
    "git",
    [
      "-c",
      "merge.renames=false",
      "merge-tree",
      "--write-tree",
      "--name-only",
      "--no-messages",
      "-z",
      "--merge-base=" + base,
      source,
      independent,
    ],
    { cwd: dir, encoding: "utf8" },
  );
  const [tree, ...paths] = result.stdout?.split("\0") ?? [];
  const conflicts = new Set(paths.filter(Boolean));
  if (
    !tree ||
    result.status !== Number(conflicts.size > 0) ||
    [...conflicts].some((path) => !reviewed.has(path))
  )
    return null;
  const clean = git(
    [
      "diff",
      "--binary",
      "--no-renames",
      "--no-ext-diff",
      source,
      tree,
      "--",
      ...[...conflicts].map((path) => ":(exclude,literal)" + path),
    ],
    dir,
  );
  if (clean === null || (clean && !apply(dir, clean + "\n"))) return null;
  return conflicts;
}
