import { isProofPath } from "../proof.ts";
import { readBlob } from "../../../_lib/git-blobs.ts";
import { treeHash, git } from "../../../_lib/gate.ts";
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

function treeAtBase(dir: string, base: string) {
  const tree = treeHash(dir);
  return tree && git(["rev-parse", "HEAD"], dir) === base ? tree : null;
}

export function readPatch(dir: string, base: string, from: string) {
  const tree = treeAtBase(dir, base);
  if (!tree) return null;
  const diff =
    tree === from ? { changes: [], patch: "" } : patchBetween(dir, from, tree);
  if (!diff) return null;
  const { changes, patch } = diff;
  const paths = changes.map((change) => change.path);
  const deleted = changes
    .filter((change) => !change.after)
    .map((change) => change.path);
  return {
    changes,
    tests: { tree, paths, patch, ...(deleted.length && { deleted }) },
  };
}

export function snapshot(dir: string, base: string, from: string) {
  return readPatch(dir, base, from)?.tests ?? null;
}

export function isVerificationPath(path: string) {
  if (isProofPath(path)) return true;
  const parts = path.split("/");
  return (
    !path.includes("\0") &&
    parts.every((part) => part && part !== "." && part !== "..") &&
    parts.some(
      (part, i) =>
        (part === "test" || part === "tests") &&
        parts[i + 1] === "fixtures" &&
        i + 2 < parts.length,
    )
  );
}

export function testPatch(
  dir: string,
  base: string,
  original: { paths: string[]; tree: string; patch: string },
) {
  const paths = original.paths.filter(isVerificationPath);
  if (paths.length === original.paths.length) return original.patch;
  const diff = paths.length
    ? git(
        [
          "--literal-pathspecs",
          "diff",
          "--binary",
          "--no-ext-diff",
          "--no-renames",
          base,
          original.tree,
          "--",
          ...paths,
        ],
        dir,
      )
    : "";
  return diff ? diff + "\n" : (diff ?? undefined);
}

export function preservesRestoredTests(
  dir: string,
  before: string,
  after: string,
  paths: string[],
) {
  const stats = git(
    ["diff", "--no-renames", "--numstat", "-z", before, after],
    dir,
  );
  if (stats === null) return false;
  const restored = new Set(paths);
  const rows = stats.split("\0");
  if (rows.pop() !== "") return false;
  for (const row of rows) {
    const entry = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
    if (!entry) return false;
    const [, added, deleted, path] = entry;
    if (!restored.has(path)) continue;
    if (!isVerificationPath(path) || !(Number(added) > 0)) return false;
    if (deleted === "0") continue;
    if (
      deleted !== "1" ||
      !appendsAfterMissingNewline(dir, before, after, path)
    )
      return false;
  }
  return true;
}

function appendsAfterMissingNewline(
  dir: string,
  before: string,
  after: string,
  path: string,
) {
  const old = readBlob(dir, before, path);
  if (!old || old.at(-1) === 10) return false;
  const next = readBlob(dir, after, path);
  if (!next || !next.subarray(0, old.length).equals(old)) return false;
  const suffix = next.subarray(old.length);
  return (
    (suffix[0] === 10 && suffix.length > 1) ||
    (suffix[0] === 13 && suffix[1] === 10 && suffix.length > 2)
  );
}
