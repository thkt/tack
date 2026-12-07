/// <reference types="node" />
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPTURE_KILL_DELAY_MS } from "./capture.ts";
import { endGroup } from "./claude-child.ts";

export type Proof = { kind: "test"; path: string; content: string } | { kind: "ast-grep"; rule: string };

export interface Match {
  file: string;
  text: string;
  line: number;
  end_line: number;
}

export type UnrunnableReason = "expand" | "path" | "not-bun" | "install" | "timeout" | "no-testcase" | "no-ast-grep" | "rule" | "error";

export type Judgment =
  | { verdict: "fails" | "passes"; output: string; matches?: Match[] }
  | { verdict: "unrunnable"; reason: UnrunnableReason; output: string };

const OUTPUT_TAIL = 2_000;
const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_INSTALL_TIMEOUT_MS = 300_000;
const STRIPPED_CHILD_ENV = ["BUN_OPTIONS", "REIN_RECORD_DIR", "REIN_RECORD_TOP", "REIN_RECORD_TEST"];
const STRIPPED_GIT_ENV = ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY"];

interface Ran {
  code: number | null;
  timedOut: boolean;
  output: string;
  stdout: string;
}

const tailOf = (text: string): string => text.slice(-OUTPUT_TAIL);

const envWithout = (names: string[], extra: Record<string, string> = {}): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of names) delete env[name];
  return { ...env, ...extra };
};

const msFromEnv = (name: string, fallback: number): number => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

const runningGroups = new Set<number>();
const proofDirs = new Set<string>();

export const endProofs = (): void => {
  for (const pid of runningGroups) endGroup(pid, "SIGKILL");
  for (const dir of proofDirs) rmSync(dir, { recursive: true, force: true });
  proofDirs.clear();
};

const runGroup = (argv: string[], cwd: string, timeoutMs: number, keepStdout = false): Promise<Ran | { error: string }> =>
  new Promise((done) => {
    const [file, ...args] = argv;
    const child = spawn(file, args, { cwd, env: envWithout(STRIPPED_CHILD_ENV), stdio: ["ignore", "pipe", "pipe"], detached: true });
    let output = "";
    let stdout = "";
    let timedOut = false;
    let settled = false;
    const timers: NodeJS.Timeout[] = [];
    const finish = (result: Ran | { error: string }) => {
      if (settled) return;
      settled = true;
      if (child.pid !== undefined) runningGroups.delete(child.pid);
      for (const timer of timers) clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      done(result);
    };
    const ran = (code: number | null) => finish({ code, timedOut, output, stdout });
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (keepStdout) stdout += chunk;
      output = tailOf(output + chunk);
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      output = tailOf(output + chunk);
    });
    let started = false;
    child.on("error", (error) => {
      if (!started) finish({ error: error.message });
    });
    child.once("spawn", () => {
      started = true;
      const pid = child.pid as number;
      runningGroups.add(pid);
      timers.push(
        setTimeout(() => {
          timedOut = true;
          endGroup(pid, "SIGTERM");
          timers.push(
            setTimeout(() => {
              endGroup(pid, "SIGKILL");
              timers.push(setTimeout(() => ran(null), CAPTURE_KILL_DELAY_MS));
            }, CAPTURE_KILL_DELAY_MS),
          );
        }, timeoutMs),
      );
    });
    let open = 2;
    let exited: { code: number | null } | null = null;
    const drained = () => {
      open -= 1;
      if (open === 0 && exited !== null) ran(exited.code);
    };
    child.stdout.once("close", drained);
    child.stderr.once("close", drained);
    child.once("exit", (code) => {
      exited = { code };
      endGroup(child.pid as number, "SIGKILL");
      if (open === 0) ran(code);
      else timers.push(setTimeout(() => ran(code), CAPTURE_KILL_DELAY_MS));
    });
  });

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

export const isProofPath = (path: string): boolean => {
  const parts = path.split("/");
  const name = parts[parts.length - 1];
  return (
    !path.startsWith("/") &&
    !path.includes("\0") &&
    parts.every((part) => part !== "" && part !== "..") &&
    (name.includes(".test.") || name.includes(".spec."))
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

const testcasesOf = (xml: string): string[] =>
  [...xml.matchAll(/<testcase(?:\s+[\w:-]+="[^"]*")*\s*(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((found) => found[1] ?? "");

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
    mkdirSync(join(root, ...path.split("/").slice(0, -1)), { recursive: true });
    writeFileSync(join(root, path), content);
  } catch (error) {
    return unrunnable("path", tailOf((error as Error).message));
  }
  const xml = join(work, "junit.xml");
  const ran = await runGroup(["bun", "test", `./${path}`, "--reporter=junit", `--reporter-outfile=${xml}`], root, msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", DEFAULT_TIMEOUT_MS));
  if ("error" in ran) return unrunnable("no-testcase", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const cases = testcasesOf(existsSync(xml) ? readFileSync(xml, "utf8") : "");
  if (cases.some((body) => /<failure[\s/>]/.test(body))) return { verdict: "fails", output: ran.output };
  if (ran.code === 0 && cases.some((body) => !/<skipped[\s/>]/.test(body))) return { verdict: "passes", output: ran.output };
  return unrunnable("no-testcase", ran.output);
};

type ScannedMatch = { file?: unknown; text?: unknown; range?: { start?: { line?: unknown }; end?: { line?: unknown } } } | null;

const matchOf = (entry: ScannedMatch): Match | null => {
  const start = entry?.range?.start?.line;
  const end = entry?.range?.end?.line;
  if (typeof entry?.file !== "string" || typeof entry.text !== "string" || typeof start !== "number" || typeof end !== "number") return null;
  return { file: entry.file, text: entry.text, line: start + 1, end_line: end + 1 };
};

const matchesOf = (stdout: string): Match[] | null => {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (!Array.isArray(parsed)) return null;
    const matches = parsed.map(matchOf);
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

const astGrepCommand = (): string[] => {
  if (process.env.LAUNCH_AST_GREP) return [process.env.LAUNCH_AST_GREP];
  const bundled = join(dirname(realpathSync(fileURLToPath(import.meta.url))), "..", "..", "..", "node_modules", "@ast-grep", "cli", "ast-grep");
  if (!existsSync(bundled)) return ["ast-grep"];
  return startsWithShebang(bundled) ? [process.execPath, bundled] : [bundled];
};

const judgeAstGrep = async (work: string, root: string, rule: string, paths: string[] = []): Promise<Judgment> => {
  const yml = join(work, "rule.yml");
  writeFileSync(yml, rule);
  const only = paths.length === 0 ? [] : ["--", ...paths];
  const ran = await runGroup([...astGrepCommand(), "scan", "--rule", yml, "--json=compact", ...only], root, msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", DEFAULT_TIMEOUT_MS), true);
  if ("error" in ran) return unrunnable("no-ast-grep", tailOf(ran.error));
  if (ran.timedOut) return unrunnable("timeout", ran.output);
  const matches = ran.code === 0 ? matchesOf(ran.stdout) : null;
  if (matches === null) return unrunnable("rule", ran.output);
  return { verdict: matches.length > 0 ? "fails" : "passes", output: ran.output, matches };
};

const judgeInTree = async (repo: string, tree: string, judge: (work: string, root: string) => Promise<Judgment>): Promise<Judgment> => {
  let work: string;
  try {
    work = mkdtempSync(join(process.env.LAUNCH_PROOF_DIR || tmpdir(), "launch-proof-"));
  } catch (error) {
    return unrunnable("expand", tailOf((error as Error).message));
  }
  proofDirs.add(work);
  try {
    const failed = expandTree(repo, tree, work);
    if (failed !== null) return unrunnable("expand", failed);
    return await judge(work, join(work, "tree"));
  } catch (error) {
    return unrunnable("error", tailOf((error as Error).message));
  } finally {
    try {
      rmSync(work, { recursive: true, force: true });
    } catch {
    }
    proofDirs.delete(work);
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
  const remaining = new Map<string, number>();
  const keyOf = ({ file, text }: Match) => JSON.stringify([file, text]);
  for (const match of base) remaining.set(keyOf(match), (remaining.get(keyOf(match)) ?? 0) + 1);
  return current.filter((match) => {
    const left = remaining.get(keyOf(match)) ?? 0;
    if (left === 0) return true;
    remaining.set(keyOf(match), left - 1);
    return false;
  });
};
