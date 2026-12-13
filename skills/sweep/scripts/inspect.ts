#!/usr/bin/env bun
/// <reference types="node" />
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

const lenses: Record<string, string> = {
  async: "ホットパスで独立処理を直列に待つ箇所。並行化で変わる待ち時間と順序",
  state: "真偽値の矛盾する組み合わせと、そこに至る遷移",
  modules: "呼び出し側に漏れた特殊処理・検証・引数の導出と、統合による責務の変化",
  defense: "重複検証・不要な例外処理。入力境界、失敗の形と確率、複雑さ",
  dead: "未使用コード・不要な互換処理・資料との矛盾。参照元と保存データへの影響",
  tests: "内部構造への依存や重複。削除候補には同じ条件で同じ失敗を検出する残りのテストと、対象を壊して確かめる方法を示す",
  suppressions: "同じ規則の抑制が 2 か所以上（型の拒否を試す `@ts-expect-error` は除く）。規則別か原因別にまとめ、1 か所で直す案か難しい理由を示す。規則の無効化・ファイル除外は提案しない",
  races: "await をまたぐ共有状態の読み書きと、呼び出し側の期待を破るイベントの順序",
};

const [lens, target] = process.argv.slice(2);
if (!Object.hasOwn(lenses, lens) || process.argv.length > 4 || Object.hasOwn(lenses, target)) {
  console.log(JSON.stringify({ ok: false, usage: "inspect.ts LENS [PATH]", lenses }));
  process.exit(2);
}

const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const options = ["--no-optional-locks", "--literal-pathspecs", "-c", "core.fileMode=true", "-c", "core.symlinks=true", "-c", "core.ignoreCase=false"];
const status = ["status", "--porcelain=v1", "-z", "--no-renames", "-uall", "--ignore-submodules=none"];

function git(cwd: string, args: string[], index?: string) {
  const env = index ? { ...process.env, GIT_INDEX_FILE: index } : process.env;
  const result = spawnSync("git", [...options, ...args], { cwd, env, maxBuffer: 64 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0 || result.stderr.length) throw new Error(result.stderr.toString() || "Git inspection failed");
  return utf8.decode(result.stdout);
}

function entries(repo: string, args: string[], index?: string) {
  return git(repo, args, index).split("\0").filter(Boolean);
}

type Exclusion = { path: string; index?: string; head?: string; flag?: string };

function inspect() {
  const override = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR"].find(key => process.env[key] !== undefined);
  if (override) throw new Error(`Unset ${override} before inspection`);
  process.env.GIT_NO_REPLACE_OBJECTS = "1";
  const root = git(process.cwd(), ["rev-parse", "--show-toplevel"]).slice(0, -1);
  let scope = target === undefined ? "" : relative(root, resolve(target));
  if (scope.startsWith("../")) scope = relative(root, realpathSync(target));
  if (target === "" || scope === ".." || scope.startsWith("../")) throw new Error("Expected a path inside the repository");
  const inScope = (path: string) => !scope || path === scope || path.startsWith(scope + "/");
  const files: string[] = [];
  const gitDir = git(root, ["rev-parse", "--absolute-git-dir"]).slice(0, -1);
  const temp = mkdtempSync(join(gitDir, "sweep-status-"));
  const excluded = new Map<string, Exclusion>();
  function record(path: string, state: Partial<Exclusion>) {
    if (!inScope(path) && !scope.startsWith(path + "/")) return;
    excluded.set(path, { path, ...excluded.get(path), ...state });
  }

  function compareHead(repo: string, prefix: string) {
    const index = join(mkdtempSync(join(temp, "repo-")), "index");
    const snapshot = ["-c", "core.ignoreStat=false", "-c", "core.sparseCheckout=false", "-c", "core.fsmonitor=false", "-c", "core.splitIndex=false"];
    for (const entry of entries(repo, ["ls-files", "-v", "-z"])) {
      if (/^[a-zS] /.test(entry)) record(join(prefix, entry.slice(2)), { flag: entry[0].toUpperCase() === "S" ? "skip-worktree" : "assume-unchanged" });
    }
    git(repo, [...snapshot, "read-tree", "HEAD"], index);
    for (const entry of entries(repo, [...snapshot, ...status], index)) {
      record(prefix || entry.slice(3), { head: prefix ? " M" : entry.slice(0, 2) });
    }
    for (const entry of entries(repo, [...snapshot, "ls-files", "--stage", "-z"], index)) {
      const path = entry.slice(entry.indexOf("\t") + 1);
      const full = join(prefix, path);
      if (entry.startsWith("100")) {
        if (inScope(full)) files.push(full);
        continue;
      }
      if (entry.startsWith("120000 ")) {
        record(full, { flag: "symlink" });
        continue;
      }
      const nested = join(repo, path);
      if (!lstatSync(nested, { throwIfNoEntry: false })?.isDirectory()) continue;
      if (existsSync(join(nested, ".git"))) compareHead(nested, full);
      else if (git(repo, ["ls-files", "--others", "--exclude-standard", "-z", "--", path], join(temp, "empty"))) {
        record(full, { head: " M" });
      }
    }
  }

  try {
    for (const entry of entries(root, status)) record(entry.slice(3), { index: entry.slice(0, 2) });
    compareHead(root, "");
    function blocked(path: string): boolean {
      return path !== "." && (excluded.has(path) || blocked(dirname(path)));
    }
    if (scope && !files.length && !excluded.size) throw new Error("No matching Git paths");
    return { root, files: files.filter(path => !blocked(path)), excluded: [...excluded.values()] };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  console.log(JSON.stringify({ ok: true, lens, instruction: lenses[lens], ...inspect() }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, reason: "inspect-failed", detail: String(error) }));
  process.exitCode = 1;
}
