/// <reference types="node" />
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export function indexEntries(
  path: string,
  paths?: string[],
): Map<string, string> | null {
  try {
    const data = readFileSync(path);
    if (data.length < 32 || data.toString("ascii", 0, 4) !== "DIRC")
      return null;
    const version = data.readUInt32BE(4);
    if (version !== 2 && version !== 3) return null;
    const hash = ["sha1", "sha256"].find((algorithm) => {
      const size = algorithm === "sha1" ? 20 : 32;
      return (
        data.length >= 12 + size &&
        createHash(algorithm)
          .update(data.subarray(0, -size))
          .digest()
          .equals(data.subarray(-size))
      );
    });
    if (!hash) return null;
    const size = hash === "sha1" ? 20 : 32;
    const end = data.length - size;
    const entries = new Map<string, string>();
    let offset = 12;
    let previous: Buffer | null = null;
    for (let i = 0; i < data.readUInt32BE(8); i++) {
      const start = offset;
      const flagsAt = start + 40 + size;
      if (flagsAt + 2 > end) return null;
      const flags = data.readUInt16BE(flagsAt);
      if (flags & 0x4000 && data.readUInt16BE(flagsAt + 2) & 0x2000)
        return null;
      const nameAt = flagsAt + 2 + (flags & 0x4000 ? 2 : 0);
      const nul = data.indexOf(0, nameAt);
      if (nul <= nameAt || nul >= end || flags & 0x3000) return null;
      if ((flags & 0x0fff) !== 0x0fff && (flags & 0x0fff) !== nul - nameAt)
        return null;
      const path = data.subarray(nameAt, nul);
      if (previous && Buffer.compare(previous, path) >= 0) return null;
      previous = path;
      paths?.push(path.toString("utf8"));
      const name = path.toHex();
      entries.set(
        name,
        data.subarray(start + 24, start + 28).toHex() +
          data.subarray(start + 40, flagsAt).toHex(),
      );
      offset = start + Math.ceil((nul + 1 - start) / 8) * 8;
      if (offset > end) return null;
    }
    while (offset < end) {
      if (offset + 8 > end || data[offset] < 65 || data[offset] > 90)
        return null;
      offset += 8 + data.readUInt32BE(offset + 4);
      if (offset > end) return null;
    }
    return entries;
  } catch {
    return null;
  }
}

export function sameIndexEntries(
  before: Map<string, string>,
  after: Map<string, string> | null,
  excluded = new Set<string>(),
): boolean {
  if (!after || (!excluded.size && before.size !== after.size)) return false;
  for (const [name, value] of before) {
    if (after.get(name) !== value && !excluded.has(name)) return false;
  }
  if (excluded.size) {
    for (const name of after.keys())
      if (!before.has(name) && !excluded.has(name)) return false;
  }
  return true;
}
