/// <reference types="node" />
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
  const args = ["cat-file", "--batch"];
  const requests = tree ? [...ids].map((path) => tree + ":" + path) : [...ids];
  const separator = tree ? "\0" : "\n";
  if (tree) args.push("-Z");
  const batch = spawnSync("git", args, {
    cwd: root,
    input: requests.join(separator) + separator,
    maxBuffer: Infinity,
  });
  if (tree && batch.status === 129) {
    for (const path of ids) {
      const file = readBlob(root, tree, path);
      if (file) blobs.set(path, file.toString("utf8"));
    }
    return blobs;
  }
  assert(batch.status === 0 && !batch.error, "Cannot read Git blobs");
  const output = batch.stdout;
  let offset = 0;
  for (const id of ids) {
    const end = output.indexOf(separator, offset);
    assert(end >= offset, "Invalid Git blob batch header");
    const line = output.toString("utf8", offset, end);
    if (tree && line === tree + ":" + id + " missing") {
      offset = end + 1;
      continue;
    }
    const header = /^([0-9a-f]+) blob (\d+)$/.exec(line);
    assert(
      header && (tree || header[1] === id),
      "Invalid Git blob batch object",
    );
    const size = Number(header[2]);
    const start = end + 1;
    assert(
      Number.isSafeInteger(size) &&
        size < output.length - start &&
        output[start + size] === separator.charCodeAt(0),
      "Invalid Git blob batch body",
    );
    blobs.set(id, output.toString("utf8", start, start + size));
    offset = start + size + 1;
  }
  assert(offset === output.length, "Invalid Git blob batch trailing output");
  return blobs;
}
