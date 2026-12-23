import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstatSync,
  readFileSync,
  readlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

const git = (...args: string[]) =>
  execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 16 * 1024 * 1024,
  }).trimEnd();

function snapshot(before: boolean) {
  const [head, tree, ...parents] = git("log", "-1", "--format=%H %T %P").split(
    " ",
  );
  git("diff-files", "--quiet", "--ignore-submodules=none");
  const index = git("write-tree");
  if (!before && (parents.length !== 1 || tree !== index)) return;
  const hash = createHash("sha256").update(
    JSON.stringify([before ? head : parents[0], index]),
  );
  const files = git(
    "ls-files",
    "--stage",
    "--others",
    "--exclude-standard",
    "-z",
  );
  for (const entry of files.split("\0")) {
    if (!entry) continue;
    const match = /^(\d+) ([a-f0-9]+) 0\t(.+)$/s.exec(entry);
    if (!match) return;
    const [, mode, oid, path] = match;
    const stat = lstatSync(path);
    if (mode === "160000") {
      if (
        path !== "rein" ||
        !stat.isDirectory() ||
        git("-C", path, "rev-parse", "HEAD") !== oid ||
        git("-C", path, "status", "--porcelain", "--ignore-submodules=none")
      )
        return;
      continue;
    }
    const content = stat.isFile()
      ? readFileSync(path)
      : stat.isSymbolicLink()
        ? readlinkSync(path, "buffer")
        : undefined;
    if (!content) return;
    hash
      .update(JSON.stringify([path, stat.mode, content.length]))
      .update(content);
  }
  return hash.digest("hex");
}

function receipt() {
  const call = /^(pre|post)([a-f0-9]{64})$/.exec(
    process.env.TACK_FEEDBACK_CALL ?? "",
  );
  if (!call || process.env.REIN_FULL || process.env.REIN_BASE) return;
  try {
    const path = join(
      git("rev-parse", "--absolute-git-dir"),
      "tack-feedback-" + call[2],
    );
    const before = call[1] === "pre";
    const previous = lstatSync(path, { throwIfNoEntry: false });
    const saved =
      !before && previous?.isFile() ? readFileSync(path, "utf8") : undefined;
    if (previous) unlinkSync(path);
    const key = snapshot(before);
    if (key) return { path, key, before, saved };
  } catch {
    return;
  }
}

const proof = receipt();
delete process.env.TACK_FEEDBACK_CALL;
if (!proof || proof.key !== proof.saved) {
  const result = spawnSync(process.execPath, ["run", "check:local"], {
    stdio: "inherit",
  });
  process.exitCode = result.status ?? 1;
  if (proof?.before && result.status === 0) {
    try {
      if (snapshot(true) === proof.key)
        writeFileSync(proof.path, proof.key, { flag: "wx", mode: 0o600 });
    } catch {
      console.warn("commit 後に再検査します");
    }
  }
}
