/// <reference types="node" />
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
} from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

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

const MAX_FILES = 1000;
const MAX_BYTES = 16 * 1024 * 1024;

export function workingEntries(
  root: string,
  algorithm: "sha1" | "sha256",
  withReturns: string[] = [],
): Map<string, string> | null {
  const entries = new Map<string, string>();
  let bytes = 0;
  const visit = (parent: string): boolean =>
    readdirSync(join(root, parent)).every((name) => {
      const path = parent + name;
      if (path === ".git") return true;
      const file = join(root, path);
      const stat = lstatSync(file);
      if (stat.isDirectory()) return visit(path + "/");
      bytes += stat.size;
      if (entries.size >= MAX_FILES || bytes > MAX_BYTES) return false;
      const link = stat.isSymbolicLink();
      if (!link && !stat.isFile()) return false;
      const content = link
        ? readlinkSync(file, { encoding: "buffer" })
        : readFileSync(file);
      if (content.includes("\r")) withReturns.push(path);
      const mode = link ? 0o120000 : stat.mode & 0o100 ? 0o100755 : 0o100644;
      entries.set(
        Buffer.from(path).toHex(),
        mode.toString(16).padStart(8, "0") +
          createHash(algorithm)
            .update(`blob ${content.length}\0`)
            .update(content)
            .digest("hex"),
      );
      return true;
    });
  try {
    return visit("") ? entries : null;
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

const loosePath = (objects: string, id: string) =>
  join(objects, id.slice(0, 2), id.slice(2));

export function looseCommit(objects: string, id: string) {
  const path = loosePath(objects, id);
  if (!existsSync(path)) return null;
  const data = inflateSync(readFileSync(path));
  const algorithm = id.length === 40 ? "sha1" : "sha256";
  if (createHash(algorithm).update(data).digest("hex") !== id) return null;
  const [, tree, parents] =
    /^commit \d+\0tree ([0-9a-f]+)\n((?:parent [0-9a-f]+\n)*)/.exec(
      data.toString("latin1"),
    ) ?? [];
  return tree === undefined || parents === undefined
    ? null
    : { tree, parents: parents.match(/[0-9a-f]{40,}/g) ?? [] };
}

export const storedBlobs = (
  entries: Map<string, string>,
  objects: string,
): boolean =>
  entries
    .values()
    .every((value) => existsSync(loosePath(objects, value.slice(8))));

export function writtenTree(
  entries: Map<string, string>,
  objects: string | null,
): string | null {
  const write = (items: [path: string, value: string][]): string | null => {
    const parts: Buffer[] = [];
    let algorithm = "sha1";
    for (let i = 0; i < items.length;) {
      const [path, value] = items[i]!;
      const slash = path.indexOf("/");
      let name = path;
      let mode = Number.parseInt(value.slice(0, 8), 16).toString(8);
      let id: string | null = value.slice(8);
      if (slash < 0) i++;
      else {
        const prefix = path.slice(0, slash + 1);
        const inner: typeof items = [];
        for (; items[i]?.[0].startsWith(prefix); i++)
          inner.push([items[i]![0].slice(prefix.length), items[i]![1]]);
        name = path.slice(0, slash);
        mode = "40000";
        id = write(inner);
        if (!id) return null;
      }
      algorithm = id.length === 40 ? "sha1" : "sha256";
      parts.push(
        Buffer.from(`${mode} ${name}\0`, "latin1"),
        Buffer.from(id, "hex"),
      );
    }
    const body = Buffer.concat(parts);
    const id = createHash(algorithm)
      .update(`tree ${body.length}\0`)
      .update(body)
      .digest("hex");
    return !objects || existsSync(loosePath(objects, id)) ? id : null;
  };
  return write(
    Array.from(entries, ([name, value]) => [
      Buffer.from(name, "hex").toString("latin1"),
      value,
    ]),
  );
}
