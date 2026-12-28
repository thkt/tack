import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

export function readBlob(root: string, tree: string, path: string) {
  const file = spawnSync("git", ["cat-file", "blob", tree + ":" + path], {
    cwd: root,
  });
  return file.status === 0 ? file.stdout : null;
}

export function readBlobs(root: string, ids: Set<string>, tree?: string) {
  const blobs = new Map<string, string>();
  if (!ids.size) return blobs;
  const prefix = tree ? tree + ":" : "";
  const requests = Array.from(ids, (id) => prefix + id);
  const batch = spawnSync("git", ["cat-file", "--batch", "-Z"], {
    cwd: root,
    input: requests.join("\0") + "\0",
    maxBuffer: Infinity,
  });
  assert(batch.status === 0 && !batch.error, "Cannot read Git blobs");
  const output = batch.stdout;
  let offset = 0;
  for (const id of ids) {
    const end = output.indexOf(0, offset);
    assert(end >= offset, "Invalid Git blob batch header");
    const line = output.toString("utf8", offset, end);
    offset = end + 1;
    if (tree && line === prefix + id + " missing") continue;
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(line);
    assert(
      header && (tree || header[1] === id),
      "Invalid Git blob batch object",
    );
    const size = Number(header[2]);
    const next = offset + size;
    assert(
      Number.isSafeInteger(size) && output[next] === 0,
      "Invalid Git blob batch body",
    );
    blobs.set(id, output.toString("utf8", offset, next));
    offset = next + 1;
  }
  assert(offset === output.length, "Invalid Git blob batch trailing output");
  return blobs;
}
