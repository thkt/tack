/// <reference types="node" />
import { spawn } from "node:child_process";
import { copyFileSync, lstatSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { designReport, screenName, startDesign, type Scene } from "./design-plan.ts";
import { git, readJson, treeHash } from "../../_lib/gate_record.ts";
import { isCaptureMedia } from "./media.ts";
import { endGroup } from "./claude-child.ts";
import { designGuide, agreedIssueOf, holding, implementedAt, isPositiveSafeInteger, lastOf, listOf, notDoneOf, worktreeStateOf, objectOf, type Launch, type Prepared, type Problem, type Result, runQuiet, guide, resumeWith, stopped, type WorktreeCall, sha256, writeLaunch } from "./launch-state.ts";

const retryCapture = (worktree: string) => resumeWith(worktree, "撮影できない原因を解消してから再開する。");
const ADAPTER = join(import.meta.dirname, "capture-runner.ts");
const CAPTURE_TIMEOUT_MS = 570_000;
const KILL_DELAY_MS = 2_000;
const LONGEST_TIMER_MS = 2_147_483_647;

type CaptureState =
  | { decision: "reused"; passed: Record<string, unknown>; media: ReturnType<typeof verifiedCapture> }
  | { decision: "not_required" }
  | { decision: "execute"; script: string; digest: string | null; failed: Record<string, unknown> | null; invalid?: string };

export const captureScript = (dir: string, launch: Launch) => join(dir, launch.design ? "design-capture.ts" : "capture.ts");

const screenExtensions = new Set([".tsx", ".jsx", ".vue", ".svelte", ".astro", ".html", ".css", ".scss", ".sass", ".less"]);

function screenChanged({ gate, launch }: Prepared, tree: string) {
  const diff = runQuiet("git", ["diff", "--no-renames", "--name-only", "-z", launch.base, tree, "--"], gate.root);
  return diff.status === 0 ? diff.stdout.split("\0").some(path => screenExtensions.has(extname(path))) : undefined;
}

const captureFiles = (output: string, data?: Map<string, Buffer>, design?: Scene[]) => {
  if (!lstatSync(output).isDirectory()) throw Error("Invalid capture directory");
  const names = readdirSync(output).sort();
  if (design) {
    const allowed = design.filter(scene => scene.publish).map(screenName).sort();
    if (JSON.stringify(names) !== JSON.stringify(allowed)) throw Error("Unexpected design attachments");
  } else if (!names.length) throw Error("Capture succeeded without required media");
  return names.map((name) => {
    const file = join(output, name);
    if (!lstatSync(file).isFile()) throw Error(`Invalid capture output: ${name}`);
    const bytes = readFileSync(file);
    if (!isCaptureMedia(name, bytes)) throw Error(`Invalid capture media: ${name}`);
    data?.set(`capture-media/${name}`, bytes);
    return { name, size: bytes.length, sha256: sha256(bytes) };
  });
};

const verifiedCapture = (dir: string, record: Record<string, unknown>, design?: Scene[]) => {
  if (!isPositiveSafeInteger(record.n) || record.exit_code !== 0) throw Error("Invalid capture number or exit code");
  const output = record.output;
  if (typeof output !== "string" || !output.startsWith(dir + "/media-") || !/^media-[a-zA-Z0-9]+$/.test(output.slice(dir.length + 1))) {
    throw Error("Unexpected capture directory");
  }
  const data = new Map<string, Buffer>();
  const files = captureFiles(output, data, design);
  if (JSON.stringify(record.files) !== JSON.stringify(files)) throw Error("Captured files changed. Capture and review again.");
  return { output, data, names: files.map(file => file.name) };
};

interface Shot {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  output: string;
  stdout: string;
}

const runningGroups = new Set<number>();

const captureTimeoutMs = (): number => {
  const text = process.env.LAUNCH_CAPTURE_TIMEOUT_MS ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= LONGEST_TIMER_MS ? value : CAPTURE_TIMEOUT_MS;
};

const scriptDigest = (path: string) => {
  try {
    return lstatSync(path).isFile() ? sha256(readFileSync(path)) : null;
  } catch {
    return null;
  }
};

export const designFixes = (stored: Record<string, unknown>) => {
  const count = stored.design_fixes ?? 0;
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : 3;
};

export const captureStateOf = (prepared: Prepared, tree: string): CaptureState => {
  const { gate, stored, launch } = prepared;
  const last = lastOf(stored, "captures");
  const script = captureScript(gate.dir, launch);
  const digest = scriptDigest(script);
  if (!launch.design && !launch.capture_required && (!last || last.design) &&
      !lstatSync(script, { throwIfNoEntry: false }) && screenChanged(prepared, tree) === false) {
    return { decision: "not_required" };
  }
  const same = last?.tree === tree && last.script_digest === digest && last.issue_digest === launch.issue_digest;
  if (same && digest && launch.design && (last.outcome === "passed" || last.outcome === "exceeded")) {
    const retry = { decision: "execute", script, digest, failed: null } as const;
    try {
      const media = verifiedCapture(gate.dir, last, launch.design);
      const report = designReport(gate.dir, media.output, launch.design);
      if (report.digest !== last.design_digest) return retry;
      if (report.exceeded.length) {
        if (last.outcome !== "exceeded" || last.fixes !== designFixes(stored)) return retry;
        return { ...retry, failed: { ...last, differences: report.exceeded } };
      }
      return last.outcome === "passed" ? { decision: "reused", passed: last, media } : retry;
    } catch {
      return retry;
    }
  }
  if (same && digest && last.outcome === "passed") {
    try {
      return { decision: "reused", passed: last, media: verifiedCapture(gate.dir, last) };
    } catch (error) {
      return { decision: "execute", script, digest, failed: null, invalid: String(error) };
    }
  }
  const failed = !launch.design && same && last.outcome === "failed" && isPositiveSafeInteger(last.n) ? last : null;
  return { decision: "execute", script, digest, failed };
};

export const nextCaptureNumber = (stored: Record<string, unknown>): number => {
  const numbers = [...listOf(stored, "captures").map(c => objectOf(c)?.n), ...listOf(stored, "reviews").map(r => objectOf(r)?.capture)].filter(isPositiveSafeInteger);
  const highest = numbers.reduce((a, b) => Math.max(a, b), 0);
  if (highest < Number.MAX_SAFE_INTEGER) return highest + 1;
  const used = new Set(numbers);
  let n = 1;
  while (used.has(n)) n++;
  return n;
};

export const runInGroup = (
  [file, ...args]: string[], cwd: string, timeoutMs: number,
  { env, tail, keepStdout }: { env?: NodeJS.ProcessEnv; tail?: number; keepStdout?: boolean } = {},
): Promise<Shot | { error: string }> =>
  new Promise((done) => {
    const child = spawn(file, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    const pid = child.pid;
    let output = "";
    let stdout = "";
    let timedOut = false;
    const collect = (chunk: string) => {
      output += chunk;
      if (tail) output = output.slice(-tail);
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    if (keepStdout) child.stdout.on("data", chunk => { stdout += chunk; });
    child.on("error", error => {
      if (!pid) done({ error: error.message });
    });
    if (!pid) return;
    try {
      holding?.started(pid, true);
    } catch (error) {
      endGroup(pid, "SIGKILL");
      return done({ error: String(error) });
    }
    runningGroups.add(pid);
    const finish = (code: number | null, signal: NodeJS.Signals | null) => {
      if (!runningGroups.delete(pid)) return;
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      holding?.ended();
      done({ code, signal, timedOut, output, stdout });
    };
    let timer = setTimeout(() => {
      timedOut = true;
      endGroup(pid, "SIGTERM");
      timer = setTimeout(() => {
        endGroup(pid, "SIGKILL");
        timer = setTimeout(() => finish(null, null), KILL_DELAY_MS);
      }, KILL_DELAY_MS);
    }, timeoutMs);
    child.once("exit", (code, signal) => {
      if (!runningGroups.has(pid)) return;
      clearTimeout(timer);
      endGroup(pid, "SIGKILL");
      timer = setTimeout(() => finish(code, signal), KILL_DELAY_MS);
    });
    child.once("close", finish);
  });

export const logTailOf = (text: string): string => text.replace(/\n+$/, "").split("\n").slice(-80).join("\n").slice(-6000);

const shotOutcomeOf = (worktree: string, shot: Shot, tree: string, after: string | null, scriptChanged: boolean, timeoutMs: number): { outcome: string; stop: Problem | null } => {
  if (shot.timedOut) {
    return { outcome: "timed_out", stop: { reason: "capture-timeout", next: retryCapture(worktree), detail: `The capture did not end within ${timeoutMs} ms.` } };
  }
  if (shot.code === 78) {
    const detail = "The capture command reported that the capture cannot run here (exit 78).";
    const cause = process.env.LAUNCH_CAPTURE_ADAPTER ? "adapter-unavailable" : "browser-unavailable";
    return { outcome: "unavailable", stop: { reason: "capture-unavailable", diagnostic: { cause }, next: retryCapture(worktree), detail } };
  }
  if (after !== tree || scriptChanged) {
    const files = after && git(["diff", "--no-renames", "--name-only", "-z", tree, after, "--"], worktree);
    const diagnostic = { changed_files: files?.split("\0").filter(Boolean) ?? null, script_changed: scriptChanged };
    const detail = after === tree ? "Capture script changed during capture." : `The working tree was ${tree} before the capture and ${after} after it. A capture does not write into the checkout.`;
    return { outcome: "source_changed", stop: { reason: "source-changed", diagnostic, next: guide("ask", "撮影中の差分を示し、判断を待つ。"), detail } };
  }
  if (shot.code !== 0) {
    return { outcome: "failed", stop: { reason: "capture-failed", next: resumeWith(worktree, "last_capture.log_tail を確認する。スクリプトの誤りは担当 AI が直して再開する。実装の修正が進まなければ人に示す。"), detail: `The capture command exited ${shot.code ?? shot.signal}.` } };
  }
  return { outcome: "passed", stop: null };
};

export const capture = async ({ worktree }: WorktreeCall): Promise<Result> => {
  const stop = stopped.bind(null, "capture");

  const prepared = implementedAt(worktree);
  if ("reason" in prepared) return stop(prepared);
  const { gate, launchPath, stored, launch } = prepared;
  const notDone = notDoneOf(worktree, worktreeStateOf(worktree, stored, launch));
  if (notDone !== null) return stop(notDone);
  const tree = treeHash(gate.root);
  if (tree === null) return stop({ reason: "capture-unavailable", diagnostic: { cause: "tree-unreadable" }, next: retryCapture(worktree), detail: `The working tree of ${worktree} has no tree id.` });

  const state = captureStateOf(prepared, tree);
  const { decision } = state;
  const result = { action: "capture", ok: true, decision, tree };
  if (decision === "not_required") return result;
  if (decision === "reused") return { ...result, n: state.passed.n };
  const { script, digest } = state;
  if (launch.design) {
    if (!screenChanged(prepared, tree)) {
      return stop({ reason: "design-no-screen", detail: "No GUI change could be confirmed for the agreed design.",
        next: guide("scoping", designGuide) });
    }
    const agreed = agreedIssueOf(launch, worktree);
    if ("reason" in agreed) return stop(agreed);
  }
  if (!digest) return stop({ reason: "capture-unavailable", diagnostic: { cause: "script-unreadable", script }, next: retryCapture(worktree), detail: `Cannot read the harness script ${script} as a regular file.` });
  const adapter = process.env.LAUNCH_CAPTURE_ADAPTER || ADAPTER;
  if (!statSync(adapter, { throwIfNoEntry: false })?.isFile()) return stop({ reason: "capture-unavailable", diagnostic: { cause: "adapter-missing", adapter }, next: retryCapture(worktree), detail: `Missing adapter: ${adapter}` });
  const captures = listOf(stored, "captures");
  const n = nextCaptureNumber(stored);
  const output = mkdtempSync(join(gate.dir, "media-"));
  const timeoutMs = captureTimeoutMs();
  const args = [process.execPath, adapter, script, output];
  const unavailable = (error: unknown) => ({
    reason: "design-unavailable", detail: String(error),
    next: resumeWith(worktree, designGuide),
  });
  if (launch.design) {
    try {
      args.push(startDesign(gate.dir, output, launch.design));
    } catch (error) {
      return stop(unavailable(error));
    }
  }
  const shot = await runInGroup(args, worktree, timeoutMs);
  if ("error" in shot) return stop({ reason: "capture-unavailable", diagnostic: { cause: "start" }, next: retryCapture(worktree), detail: shot.error });
  const exitCode = shot.timedOut ? null : shot.code;
  const record = (outcome: string, extra: Record<string, unknown> = {}) => {
    const entry = { n, tree, output, ...(launch.design && { design: true }), script_digest: digest, issue_digest: launch.issue_digest, outcome, exit_code: exitCode, ...extra, at: new Date().toISOString() };
    writeLaunch(launchPath, { ...stored, captures: [...captures, entry] });
  };
  const stopAfterStart = (outcome: string, problem: Problem) => {
    const log_tail = launch.design ? "" : logTailOf(shot.output);
    record(outcome, { log_tail });
    return stop(problem, { tree, n, output, exit_code: exitCode, log_tail });
  };

  const shotResult = shotOutcomeOf(worktree, shot, tree, treeHash(gate.root), digest !== scriptDigest(script), timeoutMs);
  if (launch.design && shotResult.stop?.reason === "capture-failed") {
    const failure = readJson(join(output + "-design", "failure.json"));
    return stopAfterStart("unavailable", unavailable(failure ? JSON.stringify(failure) : shotResult.stop.detail));
  }
  if (shotResult.stop !== null) return stopAfterStart(shotResult.outcome, shotResult.stop);
  if (launch.design) {
    try {
      const report = designReport(gate.dir, output, launch.design);
      for (const scene of launch.design.filter(scene => scene.publish)) {
        const name = screenName(scene);
        copyFileSync(join(output + "-design", name), join(output, name));
      }
      const files = captureFiles(output, undefined, launch.design);
      const fixes = designFixes(stored);
      const exceeded = report.exceeded.length > 0;
      record(exceeded ? "exceeded" : "passed", { files, design_digest: report.digest, fixes });
      if (exceeded) return stop({ reason: "design-exceeded", detail: JSON.stringify(report.exceeded), next: resumeWith(worktree) }, { n });
      return { ...result, n, output, files };
    } catch (error) {
      return stopAfterStart("unavailable", unavailable(error));
    }
  }
  let files;
  try {
    files = captureFiles(output);
  } catch (error) {
    return stopAfterStart("invalid_media", { reason: "invalid-capture", next: resumeWith(worktree, "媒体の形式・内容を確認し、原因解消後に撮り直して再レビューする。"), detail: String(error) });
  }
  record("passed", { files, log_tail: "" });
  return { ...result, n, output, files };
};

export const endCommands = () => {
  for (const pid of runningGroups) endGroup(pid, "SIGKILL");
};
