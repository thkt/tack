/// <reference types="node" />
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { runInGroup } from "./capture.ts";
import { msFromEnv, proofTimeoutMs } from "./launch-state.ts";

export type Proof = { kind: "test"; path: string; content: string } | { kind: "ast-grep"; rule: string };

export interface Match {
  file: string;
  text: string;
  line: number;
  end_line: number;
  byteOffset?: { start: number; end: number };
}

type UnrunnableReason = "expand" | "path" | "not-bun" | "install" | "timeout" | "no-testcase" | "no-ast-grep" | "rule" | "error";

export type Judgment =
  | { verdict: "fails" | "passes"; output: string; matches?: Match[] }
  | { verdict: "unrunnable"; reason: UnrunnableReason; output: string };

const OUTPUT_TAIL = 2_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 300_000;
const STRIPPED_CHILD_ENV = ["BUN_OPTIONS", "REIN_RECORD_DIR", "REIN_RECORD_TOP", "REIN_RECORD_TEST"];
const STRIPPED_GIT_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"];

const tailOf = (text: string): string => text.slice(-OUTPUT_TAIL);

const envWithout = (names: string[], extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of names) delete env[name];
  return { ...env, ...extra };
};

const runGroup = (argv: string[], cwd: string, timeoutMs: number, keepStdout = false) =>
  runInGroup(argv, cwd, timeoutMs, { env: envWithout(STRIPPED_CHILD_ENV), tail: OUTPUT_TAIL, keepStdout });

const gitIn = (repo: string, args: string[], index: string): { ok: boolean; output: string; stdout: string } => {
  const result = spawnSync("git", args, { cwd: repo, env: envWithout([...STRIPPED_CHILD_ENV, ...STRIPPED_GIT_ENV], { GIT_INDEX_FILE: index }), encoding: "utf8" });
  return { ok: result.status === 0, output: tailOf(`${result.stdout ?? ""}${result.stderr ?? ""}${result.error?.message ?? ""}`), stdout: (result.stdout ?? "").trim() };
};

const expandTree = (repo: string, tree: string, work: string): string | null => {
  const index = join(work, "index");
  const resolved = gitIn(repo, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${tree}^{tree}`], index);
  if (!resolved.ok) return resolved.output;
  const read = gitIn(repo, ["read-tree", resolved.stdout], index);
  if (!read.ok) return read.output;
  mkdirSync(join(work, "tree"));
  const written = gitIn(repo, ["checkout-index", "-a", `--prefix=${join(work, "tree")}/`], index);
  return written.ok ? null : written.output;
};

export const isTestName = (name: string): boolean => /\.(?:test|spec)\./.test(name);

export const isProofPath = (path: string): boolean => {
  const parts = path.split("/");
  return (
    !path.startsWith("/") &&
    !path.includes("\0") &&
    parts.every((part) => part !== "" && part !== "..") &&
    isTestName(parts.at(-1)!)
  );
};

const usesBun = (root: string): boolean => {
  if (existsSync(join(root, "bun.lock"))) return true;
  try {
    const manifest: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
    const manager = (manifest as { packageManager?: unknown } | null)?.packageManager;
    return typeof manager === "string" && manager.startsWith("bun@");
  } catch {
    return false;
  }
};

const isWritableAt = (root: string, path: string): boolean => {
  const parts = path.split("/");
  for (let end = 1; end < parts.length; end += 1) {
    const stat = lstatSync(join(root, ...parts.slice(0, end)), { throwIfNoEntry: false });
    if (stat === undefined) return true;
    if (!stat.isDirectory()) return false;
  }
  const target = lstatSync(join(root, path), { throwIfNoEntry: false });
  return target === undefined || (!target.isSymbolicLink() && !target.isDirectory());
};

const xmlText = (value: string) => value.replaceAll("&quot;", '"').replaceAll("&apos;", "'")
  .replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

export const testcasesOf = (xml: string, path?: string) =>
  Array.from(xml.matchAll(/<testcase((?:\s+[\w:-]+="[^"]*")*)\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g))
    .filter(found => !path || xmlText(/ file="([^"]*)"/.exec(found[1])?.[1] ?? "") === path)
    .map(found => ({
      name: xmlText(/ name="([^"]*)"/.exec(found[1])?.[1] ?? ""),
      ...(/<error[\s/>]/.test(found[2] ?? "") && { error: true }),
      skipped: /<skipped[\s/>]/.test(found[2] ?? ""),
      failed: /<failure[\s/>]/.test(found[2] ?? ""),
    }));

const unrunnable = (reason: UnrunnableReason, output: string): Judgment => ({ verdict: "unrunnable", reason, output });

const judgeTest = async (work: string, root: string, path: string, content: string): Promise<Judgment> => {
  if (!usesBun(root)) return unrunnable("not-bun", "");
  let output = "";
  if (existsSync(join(root, "bun.lock"))) {
    const installed = await runGroup(["bun", "install", "--frozen-lockfile", "--ignore-scripts"], root, msFromEnv("LAUNCH_PROOF_INSTALL_TIMEOUT_MS", DEFAULT_INSTALL_TIMEOUT_MS));
    if ("error" in installed) return unrunnable("install", tailOf(installed.error));
    if (installed.timedOut || installed.code !== 0) return unrunnable("install", installed.output);
    output = installed.output;
  }
  if (!isWritableAt(root, path)) return unrunnable("path", output);
  try {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, content);
  } catch (error) {
    return unrunnable("path", tailOf((error as Error).message));
  }
  const xml = join(work, "junit.xml");
  const timeoutMs = proofTimeoutMs();
  const ran = await runGroup(["bun", "test", `./${path}`, `--timeout=${timeoutMs}`, "--reporter=junit", `--reporter-outfile=${xml}`], root, timeoutMs);
  if ("error" in ran) return unrunnable("no-testcase", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const cases = testcasesOf(existsSync(xml) ? readFileSync(xml, "utf8") : "");
  if (cases.some(item => item.error)) return unrunnable("error", ran.output);
  if (cases.some(item => item.failed)) return { verdict: "fails", output: ran.output };
  if (ran.code === 0 && cases.some(item => !item.skipped)) return { verdict: "passes", output: ran.output };
  return unrunnable("no-testcase", ran.output);
};

type ScannedMatch = { file?: unknown; text?: unknown; range?: { byteOffset?: { start?: unknown; end?: unknown }; start?: { line?: unknown }; end?: { line?: unknown } } } | null;

const matchOf = (entry: ScannedMatch, functions: boolean): Match | null => {
  const start = entry?.range?.start?.line;
  const end = entry?.range?.end?.line;
  if (typeof entry?.file !== "string" || typeof entry.text !== "string" || typeof start !== "number" || typeof end !== "number") return null;
  const match = { file: entry.file, text: entry.text, line: start + 1, end_line: end + 1 };
  if (!functions) return match;
  const bytes = entry.range?.byteOffset;
  if (typeof bytes?.start !== "number" || typeof bytes.end !== "number") return null;
  return { ...match, byteOffset: { start: bytes.start, end: bytes.end } };
};

const matchesOf = (stdout: string, functions: boolean): Match[] | null => {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed)) return null;
    const matches = parsed.map(entry => matchOf(entry, functions));
    return matches.every((match) => match !== null) ? (matches as Match[]) : null;
  } catch {
    return null;
  }
};

const startsWithShebang = (path: string): boolean => {
  const head = Buffer.alloc(2);
  const fd = openSync(path, "r");
  try {
    return readSync(fd, head, 0, 2, 0) === 2 && head.toString("latin1") === "#!";
  } finally {
    closeSync(fd);
  }
};

const bundledAstGrep = join(dirname(realpathSync(import.meta.filename)), "..", "..", "..", "node_modules", "@ast-grep", "cli", "ast-grep");

export const astGrepCommand = (bundled = bundledAstGrep): string[] => {
  if (process.env.LAUNCH_AST_GREP) return [process.env.LAUNCH_AST_GREP];
  if (!existsSync(bundled)) return ["ast-grep"];
  if (!startsWithShebang(bundled)) return [bundled];
  try {
    const native = createRequire(bundled)("./postinstall.js").resolveBinaryPath();
    if (native && existsSync(native)) return [native];
  } catch {}
  return [process.execPath, bundled];
};

const judgeAstGrep = async (work: string, root: string, rule: string, paths: string[] = []): Promise<Judgment> => {
  const yml = join(work, "rule.yml");
  writeFileSync(yml, rule);
  const only = paths.length === 0 ? [] : ["--", ...paths];
  const ran = await runGroup([...astGrepCommand(), "scan", "--rule", yml, "--json=compact", ...only], root, proofTimeoutMs(), true);
  if ("error" in ran) return unrunnable("no-ast-grep", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const matches = ran.code === 0 ? matchesOf(ran.stdout, paths.length > 0) : null;
  if (matches === null) return unrunnable("rule", ran.output);
  return { verdict: matches.length > 0 ? "fails" : "passes", output: ran.output, matches };
};

const judgeInTree = async (repo: string, tree: string, judge: (work: string, root: string) => Promise<Judgment>): Promise<Judgment> => {
  let work: string;
  try {
    work = createTempDir("launch-proof-", process.env.LAUNCH_PROOF_DIR || undefined);
  } catch (error) {
    return unrunnable("expand", tailOf((error as Error).message));
  }
  try {
    const failed = expandTree(repo, tree, work);
    if (failed !== null) return unrunnable("expand", failed);
    return await judge(work, join(work, "tree"));
  } catch (error) {
    return unrunnable("error", tailOf((error as Error).message));
  } finally {
    try {
      removeTempDir(work);
    } catch {
    }
  }
};

export const runProof = async (repo: string, tree: string, proof: Proof): Promise<Judgment> => {
  if (proof.kind === "test" && !isProofPath(proof.path)) return unrunnable("path", "");
  return judgeInTree(repo, tree, (work, root) =>
    proof.kind === "test" ? judgeTest(work, root, proof.path, proof.content) : judgeAstGrep(work, root, proof.rule),
  );
};

export const scanTree = (repo: string, tree: string, rule: string, paths: string[]): Promise<Judgment> =>
  judgeInTree(repo, tree, (work, root) => judgeAstGrep(work, root, rule, paths));

export const introducedMatches = (base: Match[], current: Match[]): Match[] => {
  const keyOf = ({ file, text }: Match) => JSON.stringify([file, text]);
  const remaining = Map.groupBy(base, keyOf);
  return current.filter(match => remaining.get(keyOf(match))?.pop() === undefined);
};
