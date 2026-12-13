/// <reference types="node" />
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { treeHash } from "../../_lib/gate_record.ts";
import { isCaptureMedia } from "../harness/scripts/shared/media.ts";
import { endGroup } from "./claude-child.ts";
import { implementedAt, isPositiveInteger, listOf, notDoneOf, objectOf, type Prepared, type Problem, type Result, runQuiet, guide, stopped, type WorktreeCall, writeLaunch } from "./launch-state.ts";

const showChanges = guide("ask", "撮影中に変わった worktree または撮影スクリプトの差分を示し、判断を待つ。");
const retryCapture = guide("run", "detail と、あれば last_capture.log_tail を読む。担当 AI が撮影スクリプトと tack の Chromium を確認し、原因解消後に run。");
const ADAPTER = join(import.meta.dirname, "../harness/scripts/capture/capture.ts");
const CAPTURE_TIMEOUT_MS = 570_000;
export const CAPTURE_KILL_DELAY_MS = 2_000;
const LONGEST_TIMER_MS = 2_147_483_647;

type CaptureState =
  | { decision: "reused"; passed: Record<string, unknown>; media: ReturnType<typeof verifiedCapture> }
  | { decision: "not_required" }
  | { decision: "execute"; script: string; digest: string | null; failed: Record<string, unknown> | null; invalid?: string };

const sha256 = (data: Buffer) => createHash("sha256").update(data).digest("hex");

const captureFiles = (output: string, data?: Map<string, Buffer>) => {
  if (!lstatSync(output).isDirectory()) throw Error("Invalid capture directory");
  const names = readdirSync(output).sort();
  if (!names.length) throw Error("Capture succeeded without required media");
  return names.map((name) => {
    const file = join(output, name);
    if (!lstatSync(file).isFile()) throw Error(`Invalid capture output: ${name}`);
    const bytes = readFileSync(file);
    if (!isCaptureMedia(name, bytes)) throw Error(`Invalid capture media: ${name}`);
    data?.set(`capture-media/${name}`, bytes);
    return { name, size: bytes.length, sha256: sha256(bytes) };
  });
};

const verifiedCapture = (dir: string, record: Record<string, unknown>) => {
  const output = record.output;
  if (typeof output !== "string" || !output.startsWith(dir + "/media-") || !/^media-[a-zA-Z0-9]+$/.test(output.slice(dir.length + 1))) {
    throw Error("Unexpected capture directory");
  }
  const data = new Map<string, Buffer>();
  const files = captureFiles(output, data);
  if (JSON.stringify(record.files) !== JSON.stringify(files)) throw Error("Captured files changed. Capture and review again.");
  return { output, data, names: files.map(file => file.name) };
};

interface Shot {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  text: string;
}

let captureGroup: number | null = null;

const captureTimeoutMs = (): number => {
  const text = process.env.LAUNCH_CAPTURE_TIMEOUT_MS ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= LONGEST_TIMER_MS ? value : CAPTURE_TIMEOUT_MS;
};

const adapterOf = (): string => {
  const chosen = process.env.LAUNCH_CAPTURE_ADAPTER ?? "";
  return chosen === "" ? ADAPTER : chosen;
};

export const filesOf = (worktree: string, treeish: string): string[] | null => {
  const listed = runQuiet("git", ["ls-tree", "-r", "--name-only", "-z", treeish], worktree);
  return listed.status === 0 ? listed.stdout.split("\0").filter((path) => path !== "") : null;
};

const scriptDigest = (path: string) => {
  try {
    return lstatSync(path).isFile() ? sha256(readFileSync(path)) : null;
  } catch {
    return null;
  }
};

export const captureStateOf = ({ gate, stored, launch }: Prepared, tree: string): CaptureState => {
  const last = objectOf(listOf(stored, "captures").at(-1));
  const script = join(gate.dir, "capture.ts");
  const digest = scriptDigest(script);
  if (!launch.capture_required && !lstatSync(script, { throwIfNoEntry: false })) {
    if (last?.outcome === "passed" && last.installed === tree) return { decision: "not_required" };
    if (!last) {
      const diff = runQuiet("git", ["diff", "--no-renames", "--name-only", "-z", launch.base, tree, "--"], gate.root);
      const screen = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less)$/;
      if (diff.status === 0 && !diff.stdout.split("\0").some(path => screen.test(path))) return { decision: "not_required" };
    }
  }
  const same = last?.tree === tree && last.script_digest === digest && last.issue_digest === launch.issue_digest;
  if (same && digest && last.outcome === "passed") {
    try {
      return { decision: "reused", passed: last, media: verifiedCapture(gate.dir, last) };
    } catch (error) {
      return { decision: "execute", script, digest, failed: null, invalid: String(error) };
    }
  }
  const failed = same && last.outcome === "failed" && isPositiveInteger(last.n) ? last : null;
  return { decision: "execute", script, digest, failed };
};

const nextCaptureNumber = (captures: unknown[]): number =>
  Math.max(0, ...captures.map((entry) => objectOf(entry)?.n).filter(isPositiveInteger)) + 1;

export const runInGroup = (argv: string[], cwd: string, timeoutMs: number | null): Promise<Shot | { error: string }> =>
  new Promise((done) => {
    const [file, ...args] = argv;
    const child = spawn(file, args, { cwd, stdio: ["ignore", "pipe", "pipe"], detached: true });
    if (typeof child.pid === "number") captureGroup = child.pid;
    let text = "";
    const collect = (chunk: string) => {
      text += chunk;
    };
    child.stdout.setEncoding("utf8").on("data", collect);
    child.stderr.setEncoding("utf8").on("data", collect);
    let started = false;
    child.on("error", (error) => {
      if (started) return;
      captureGroup = null;
      done({ error: error.message });
    });
    child.once("spawn", () => {
      started = true;
      const pid = child.pid as number;
      let timedOut = false;
      let killed: Promise<void> = Promise.resolve();
      const timer = timeoutMs === null ? undefined : setTimeout(() => {
        timedOut = true;
        endGroup(pid, "SIGTERM");
        killed = new Promise((wake) =>
          setTimeout(() => {
            endGroup(pid, "SIGKILL");
            wake();
          }, CAPTURE_KILL_DELAY_MS),
        );
      }, timeoutMs);
      child.once("close", async (code, signal) => {
        clearTimeout(timer);
        await killed;
        captureGroup = null;
        done({ code, signal, timedOut, text });
      });
    });
  });

export const logTailOf = (text: string): string => text.replace(/\n+$/, "").split("\n").slice(-80).join("\n").slice(-6000);

const shotOutcomeOf = (shot: Shot, tree: string, after: string | null, timeoutMs: number): { outcome: string; stop: Problem | null } => {
  if (shot.timedOut) {
    return { outcome: "timed_out", stop: { reason: "capture-timeout", next: retryCapture, detail: `The capture did not end within ${timeoutMs} ms.` } };
  }
  if (shot.code === 78) {
    const detail = "The capture command reported that the capture cannot run here (exit 78).";
    return { outcome: "unavailable", stop: { reason: "capture-unavailable", next: retryCapture, detail } };
  }
  if (after !== tree) {
    const detail = `The working tree was ${tree} before the capture and ${after} after it. A capture does not write into the checkout.`;
    return { outcome: "source_changed", stop: { reason: "source-changed", next: showChanges, detail } };
  }
  if (shot.code !== 0) {
    return { outcome: "failed", stop: { reason: "capture-failed", next: guide("run", "last_capture.log_tail を確認する。スクリプトの誤りは担当 AI が直して run。実装の修正が進まなければ人に示す。"), detail: `The capture command exited ${shot.code ?? shot.signal}.` } };
  }
  return { outcome: "passed", stop: null };
};

export const capture = async ({ worktree }: WorktreeCall): Promise<Result> => {
  const stop = stopped.bind(null, "capture");

  const prepared = implementedAt(worktree);
  if ("reason" in prepared) return stop(prepared);
  const { gate, launchPath, stored, launch } = prepared;
  const notDone = notDoneOf(worktree, stored, launch);
  if (notDone !== null) return stop(notDone);
  const tree = treeHash(gate.root);
  if (tree === null) return stop({ reason: "capture-unavailable", next: retryCapture, detail: `The working tree of ${worktree} has no tree id.` });

  const state = captureStateOf(prepared, tree);
  const { decision } = state;
  const result = { action: "capture", ok: true, decision, tree };
  if (decision === "not_required") return result;
  if (decision === "reused") return { ...result, n: state.passed.n };
  const { script, digest } = state;
  if (!digest) return stop({ reason: "capture-unavailable", next: guide("run", "担当 AI が Phase 2 手順 1 に従い指定パスに撮影スクリプトを書いてから run。"), detail: `Cannot read the harness script ${script} as a regular file.` });
  const adapter = adapterOf();
  if (!statSync(adapter, { throwIfNoEntry: false })?.isFile()) return stop({ reason: "capture-unavailable", next: retryCapture, detail: `Missing adapter: ${adapter}` });
  const captures = listOf(stored, "captures");
  const n = nextCaptureNumber(captures);
  const output = mkdtempSync(join(gate.dir, "media-"));
  const timeoutMs = captureTimeoutMs();
  const shot = await runInGroup([process.execPath, adapter, script, output], worktree, timeoutMs);
  if ("error" in shot) return stop({ reason: "capture-unavailable", next: retryCapture, detail: shot.error });
  const exitCode = shot.timedOut ? null : shot.code;
  const record = (outcome: string, extra: Record<string, unknown> = {}) => {
    const entry = { n, tree, output, script_digest: digest, issue_digest: launch.issue_digest, outcome, exit_code: exitCode, ...extra, at: new Date().toISOString() };
    writeLaunch(launchPath, { ...stored, captures: [...captures, entry] });
  };
  const stopAfterStart = (outcome: string, problem: Problem) => {
    const entry = { log_tail: logTailOf(shot.text) };
    record(outcome, entry);
    return stop(problem, { tree, n, output, exit_code: exitCode, log_tail: entry.log_tail });
  };

  const shotResult = shotOutcomeOf(shot, tree, treeHash(gate.root), timeoutMs);
  if (shotResult.stop !== null) return stopAfterStart(shotResult.outcome, shotResult.stop);
  if (digest !== scriptDigest(script)) return stopAfterStart("source_changed", { reason: "source-changed", next: showChanges, detail: "Capture script changed during capture." });
  let files;
  try {
    files = captureFiles(output);
  } catch (error) {
    return stopAfterStart("invalid_media", { reason: "invalid-capture", next: guide("run", "媒体の形式・内容を確認し、原因解消後に撮り直して再レビューする。"), detail: String(error) });
  }
  record("passed", { files, log_tail: "" });
  return { ...result, n, output, files };
};

export const endCapture = () => {
  if (captureGroup !== null) endGroup(captureGroup, "SIGTERM");
};
