/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function readBlobs(root: string, ids: Set<string>) {
  const blobs = new Map<string, string>();
  if (!ids.size) return blobs;
  const batch = spawnSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input: [...ids].join("\n") + "\n",
    maxBuffer: Infinity,
  });
  assert(batch.status === 0 && !batch.error, "Cannot read Git blobs");
  const output = batch.stdout;
  let offset = 0;
  for (const id of ids) {
    const end = output.indexOf(10, offset);
    assert(end >= offset, "Invalid Git blob batch header");
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(
      output.toString("utf8", offset, end),
    );
    assert(header && header[1] === id, "Invalid Git blob batch object");
    const size = Number(header[2]);
    const start = end + 1;
    assert(
      Number.isSafeInteger(size) &&
        size < output.length - start &&
        output[start + size] === 10,
      "Invalid Git blob batch body",
    );
    blobs.set(id, output.toString("utf8", start, start + size));
    offset = start + size + 1;
  }
  assert(offset === output.length, "Invalid Git blob batch trailing output");
  return blobs;
}
