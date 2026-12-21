import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function treeChanges(
  root: string,
  base: string,
  tree: string,
  filter?: "AM",
) {
  const diff = spawnSync(
    "git",
    [
      "diff",
      "--no-renames",
      ...(filter ? ["--diff-filter=" + filter] : []),
      "--raw",
      "--no-abbrev",
      "-z",
      base,
      tree,
    ],
    { cwd: root, maxBuffer: Infinity },
  );
  assert(diff.status === 0 && !diff.error, "Cannot list tree changes");
  return parseChanges(diff.stdout, filter);
}

export function patchBetween(root: string, base: string, tree: string) {
  const diff = spawnSync(
    "git",
    [
      "diff",
      "--no-renames",
      "--no-ext-diff",
      "--raw",
      "--no-abbrev",
      "-z",
      "--binary",
      base,
      tree,
    ],
    { cwd: root, maxBuffer: Infinity },
  );
  if (diff.status !== 0 || diff.error) return null;
  const output = diff.stdout;
  if (!output.length) return { paths: [], patch: "" };
  const split = output.indexOf("\0\0");
  if (split < 0 || split + 2 === output.length) return null;
  try {
    const changes = parseChanges(output.subarray(0, split + 1));
    return {
      paths: changes.map((change) => change.path),
      patch: output.toString("utf8", split + 2),
    };
  } catch {
    return null;
  }
}

function parseChanges(raw: Buffer, filter?: "AM") {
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
    assert(!filter || filter.includes(status), "Unexpected change status");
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
      before: status === "A" ? null : oldId,
      after: status === "D" ? null : newId,
    });
  }
  return changes;
}
