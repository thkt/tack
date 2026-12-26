import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { treeHash, gateLocation } from "../../_lib/gate_record.ts";

function contents(root: string) {
  const hash = createHash("sha256");
  function file(path: string) {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 1024 * 1024) return false;
    hash
      .update(JSON.stringify([path, stat.mode, stat.size]))
      .update(readFileSync(path));
    return true;
  }
  function walk(dir: string): boolean {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === ".git") {
        if (dir !== root) return false;
        continue;
      }
      if (
        entry.name === ".gitattributes" ||
        entry.name === ".gitmodules" ||
        entry.name === "node_modules"
      )
        return false;
      const path = join(dir, entry.name);
      if (entry.isDirectory() ? !walk(path) : !file(path)) return false;
    }
    return true;
  }
  try {
    const dot = join(root, ".git");
    let dir = dot;
    if (!lstatSync(dot).isDirectory()) {
      const match = /^gitdir: (.+)\n$/.exec(readFileSync(dot, "utf8"));
      if (!match) return;
      dir = resolve(root, match[1]);
    }
    const commonFile = join(dir, "commondir");
    const common = existsSync(commonFile)
      ? resolve(dir, readFileSync(commonFile, "utf8").trim())
      : dir;
    if (!walk(root)) return;
    for (const path of [
      join(dir, "index"),
      join(dir, "HEAD"),
      join(common, "config"),
      join(common, "info/exclude"),
      join(common, "info/attributes"),
    ]) {
      if (existsSync(path) && !file(path)) return;
    }
    return hash.digest("hex");
  } catch {
    return undefined;
  }
}

export function fixtureTree(read: typeof treeHash): typeof treeHash {
  const latest = new Map<
    string,
    { key: string; tree: string; paths: string[] }
  >();
  return (root, paths) => {
    const key = contents(root);
    if (!key) return read(root, paths);
    const saved = latest.get(root);
    if (saved?.key === key) {
      paths?.push(...saved.paths);
      return saved.tree;
    }
    const names: string[] = [];
    const tree = read(root, names);
    paths?.push(...names);
    if (tree && contents(root) === key)
      latest.set(root, { key, tree, paths: names });
    else latest.delete(root);
    return tree;
  };
}

export function fixtureGate(read: typeof gateLocation): typeof gateLocation {
  const locations = new Map<string, { key: string; dir: string }>();
  return (root) => {
    let key: string;
    try {
      const link = readFileSync(join(root, ".git"), "utf8");
      const dir = /^gitdir: (\/.+)\n$/.exec(link)?.[1];
      if (!dir) return read(root);
      const common = resolve(
        dir,
        readFileSync(join(dir, "commondir"), "utf8").trim(),
      );
      if (
        !existsSync(join(common, "objects")) ||
        !existsSync(join(common, "refs"))
      )
        return read(root);
      key = JSON.stringify([
        dir,
        common,
        readFileSync(join(dir, "HEAD"), "utf8"),
        readFileSync(join(common, "config"), "utf8"),
      ]);
    } catch {
      return read(root);
    }
    const cached = locations.get(root);
    if (cached?.key === key) return { root, dir: cached.dir };
    const gate = read(root);
    if (gate?.root === root) locations.set(root, { key, dir: gate.dir });
    return gate;
  };
}

export function fixtureGit(
  read: typeof import("../../_lib/gate_record.ts").git,
): typeof read {
  const detached = new Map<string, string>();
  return (args, root, env, input) => {
    if (env || input !== undefined) return read(args, root, env, input);
    if (
      args.length === 4 &&
      args[0] === "checkout" &&
      args[1] === "--quiet" &&
      args[2] === "--detach" &&
      /^[a-f0-9]{40}$/.test(args[3])
    ) {
      const result = read(args, root);
      if (result !== null) detached.set(root, args[3]);
      return result;
    }
    if (args.length !== 2 || args[0] !== "rev-parse" || args[1] !== "HEAD")
      return read(args, root);
    const dir = join(root, ".git");
    const last = detached.get(root);
    if (last) {
      try {
        if (
          readFileSync(join(dir, "HEAD"), "utf8") === last + "\n" &&
          existsSync(join(dir, "objects")) &&
          existsSync(join(dir, "refs"))
        )
          return last;
      } catch {
        detached.delete(root);
      }
    }
    const head = read(args, root);
    if (head && /^[a-f0-9]{40}$/.test(head)) detached.set(root, head);
    return head;
  };
}
