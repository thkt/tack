/// <reference types="node" />
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { treeHash } from "../../_lib/gate_record.ts";
import { logTailOf, runInGroup, type CommandResult } from "./command-group.ts";
import {
  implementedAt,
  isPositiveSafeInteger,
  lastOf,
  listOf,
  notDoneOf,
  worktreeStateOf,
  objectOf,
  type Prepared,
  type Problem,
  type Result,
  runQuiet,
  guide,
  resumeWith,
  stopped,
  type WorktreeCall,
  sha256,
  writeLaunch,
} from "./launch-state.ts";

const MEDIA_FILE = /\.(png|jpe?g|webp|mp4|webm)$/i;

const PNG = Uint8Array.fromHex("89504e470d0a1a0a");
const JPEG = Uint8Array.fromHex("ffd8ff");
const WEBM = Uint8Array.fromHex("1a45dfa3");

function isCaptureMedia(name: string, bytes: Buffer): boolean {
  if (bytes.length <= 12) return false;
  switch (MEDIA_FILE.exec(name)?.[1].toLowerCase()) {
    case "png":
      return bytes.subarray(0, PNG.length).equals(PNG);
    case "jpg":
    case "jpeg":
      return bytes.subarray(0, JPEG.length).equals(JPEG);
    case "webp":
      return (
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP"
      );
    case "mp4":
      return bytes.toString("ascii", 4, 8) === "ftyp";
    case "webm":
      return bytes.subarray(0, WEBM.length).equals(WEBM);
    default:
      return false;
  }
}

const showChanges = guide(
  "ask",
  "撮影中に変わった worktree または撮影スクリプトの差分を示し、判断を待つ。",
);
const retryCapture = (worktree: string) =>
  resumeWith(
    worktree,
    "detail と、あれば last_capture.log_tail を読む。担当 AI が撮影スクリプトと tack の Chromium を確認し、原因解消後に再開する。",
  );
const ADAPTER = join(import.meta.dirname, "capture-runner.ts");
const CAPTURE_TIMEOUT_MS = 570_000;
const LONGEST_TIMER_MS = 2_147_483_647;

type CaptureState =
  | {
      decision: "reused";
      passed: Record<string, unknown>;
      media: ReturnType<typeof verifiedCapture>;
    }
  | { decision: "not_required" }
  | {
      decision: "execute";
      script: string;
      digest: string | null;
      failed: Record<string, unknown> | null;
      invalid?: string;
    };

const captureFiles = (output: string, data?: Map<string, Buffer>) => {
  if (!lstatSync(output).isDirectory())
    throw Error("Invalid capture directory");
  const names = readdirSync(output).sort();
  if (!names.length) throw Error("Capture succeeded without required media");
  return names.map((name) => {
    const file = join(output, name);
    if (!lstatSync(file).isFile())
      throw Error(`Invalid capture output: ${name}`);
    const bytes = readFileSync(file);
    if (!isCaptureMedia(name, bytes))
      throw Error(`Invalid capture media: ${name}`);
    data?.set(`capture-media/${name}`, bytes);
    return { name, size: bytes.length, sha256: sha256(bytes) };
  });
};

const verifiedCapture = (dir: string, record: Record<string, unknown>) => {
  if (!isPositiveSafeInteger(record.n) || record.exit_code !== 0)
    throw Error("Invalid capture number or exit code");
  const output = record.output;
  if (
    typeof output !== "string" ||
    !output.startsWith(dir + "/media-") ||
    !/^media-[a-zA-Z0-9]+$/.test(output.slice(dir.length + 1))
  ) {
    throw Error("Unexpected capture directory");
  }
  const data = new Map<string, Buffer>();
  const files = captureFiles(output, data);
  if (JSON.stringify(record.files) !== JSON.stringify(files))
    throw Error("Captured files changed. Capture and review again.");
  return { output, data, names: files.map((file) => file.name) };
};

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

const withoutScreen = new Set<string>();

const changesNoScreen = (root: string, base: string, tree: string) => {
  const key = [root, base, tree].join("\n");
  if (withoutScreen.has(key)) return true;
  const diff = runQuiet(
    "git",
    ["diff", "--no-renames", "--name-only", "-z", base, tree, "--"],
    root,
  );
  const screen = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less)$/;
  if (
    diff.status !== 0 ||
    diff.stdout.split("\0").some((path) => screen.test(path))
  )
    return false;
  withoutScreen.add(key);
  return true;
};

export const captureStateOf = (
  { gate, stored, launch }: Prepared,
  tree: string,
): CaptureState => {
  const last = lastOf(stored, "captures");
  const script = join(gate.dir, "capture.ts");
  const digest = scriptDigest(script);
  if (
    !launch.capture_required &&
    !last &&
    !lstatSync(script, { throwIfNoEntry: false })
  ) {
    if (changesNoScreen(gate.root, launch.base, tree))
      return { decision: "not_required" };
  }
  const same =
    last?.tree === tree &&
    last.script_digest === digest &&
    last.issue_digest === launch.issue_digest;
  if (same && digest && last.outcome === "passed") {
    try {
      return {
        decision: "reused",
        passed: last,
        media: verifiedCapture(gate.dir, last),
      };
    } catch (error) {
      return {
        decision: "execute",
        script,
        digest,
        failed: null,
        invalid: String(error),
      };
    }
  }
  const failed =
    same && last.outcome === "failed" && isPositiveSafeInteger(last.n)
      ? last
      : null;
  return { decision: "execute", script, digest, failed };
};

export const nextCaptureNumber = (stored: Record<string, unknown>): number => {
  const numbers = [
    ...listOf(stored, "captures").map((c) => objectOf(c)?.n),
    ...listOf(stored, "reviews").map((r) => objectOf(r)?.capture),
  ].filter(isPositiveSafeInteger);
  const highest = numbers.reduce((a, b) => Math.max(a, b), 0);
  if (highest < Number.MAX_SAFE_INTEGER) return highest + 1;
  const used = new Set(numbers);
  let n = 1;
  while (used.has(n)) n++;
  return n;
};

const shotOutcomeOf = (
  worktree: string,
  shot: CommandResult,
  tree: string,
  after: string | null,
  timeoutMs: number,
): { outcome: string; stop: Problem | null } => {
  if (shot.timedOut) {
    return {
      outcome: "timed_out",
      stop: {
        reason: "capture-timeout",
        next: retryCapture(worktree),
        detail: `The capture did not end within ${timeoutMs} ms.`,
      },
    };
  }
  if (shot.code === 78) {
    const detail =
      "The capture command reported that the capture cannot run here (exit 78).";
    return {
      outcome: "unavailable",
      stop: {
        reason: "capture-unavailable",
        next: retryCapture(worktree),
        detail,
      },
    };
  }
  if (after !== tree) {
    const detail = `The working tree was ${tree} before the capture and ${after} after it. A capture does not write into the checkout.`;
    return {
      outcome: "source_changed",
      stop: { reason: "source-changed", next: showChanges, detail },
    };
  }
  if (shot.code !== 0) {
    return {
      outcome: "failed",
      stop: {
        reason: "capture-failed",
        next: resumeWith(
          worktree,
          "last_capture.log_tail を確認する。スクリプトの誤りは担当 AI が直して再開する。実装の修正が進まなければ人に示す。",
        ),
        detail: `The capture command exited ${shot.code ?? shot.signal}.`,
      },
    };
  }
  return { outcome: "passed", stop: null };
};

export const capture = async ({ worktree }: WorktreeCall): Promise<Result> => {
  const stop = stopped.bind(null, "capture");

  const prepared = implementedAt(worktree);
  if ("reason" in prepared) return stop(prepared);
  const { gate, launchPath, stored, launch } = prepared;
  const notDone = notDoneOf(
    worktree,
    worktreeStateOf(worktree, stored, launch),
  );
  if (notDone !== null) return stop(notDone);
  const tree = treeHash(gate.root);
  if (tree === null)
    return stop({
      reason: "capture-unavailable",
      next: retryCapture(worktree),
      detail: `The working tree of ${worktree} has no tree id.`,
    });

  const state = captureStateOf(prepared, tree);
  const { decision } = state;
  const result = { action: "capture", ok: true, decision, tree };
  if (decision === "not_required") return result;
  if (decision === "reused") return { ...result, n: state.passed.n };
  const { script, digest } = state;
  if (!digest)
    return stop({
      reason: "capture-unavailable",
      next: resumeWith(
        worktree,
        "担当 AI が指定パスに撮影スクリプトを書いてから再開する。",
      ),
      detail: `Cannot read the harness script ${script} as a regular file.`,
    });
  const adapter = process.env.LAUNCH_CAPTURE_ADAPTER || ADAPTER;
  if (!statSync(adapter, { throwIfNoEntry: false })?.isFile())
    return stop({
      reason: "capture-unavailable",
      next: retryCapture(worktree),
      detail: `Missing adapter: ${adapter}`,
    });
  const captures = listOf(stored, "captures");
  const n = nextCaptureNumber(stored);
  const output = mkdtempSync(join(gate.dir, "media-"));
  const timeoutMs = captureTimeoutMs();
  const shot = await runInGroup(
    [process.execPath, adapter, script, output],
    worktree,
    timeoutMs,
  );
  if ("error" in shot)
    return stop({
      reason: "capture-unavailable",
      next: retryCapture(worktree),
      detail: shot.error,
    });
  const exitCode = shot.timedOut ? null : shot.code;
  const record = (outcome: string, extra: Record<string, unknown> = {}) => {
    const entry = {
      n,
      tree,
      output,
      script_digest: digest,
      issue_digest: launch.issue_digest,
      outcome,
      exit_code: exitCode,
      ...extra,
      at: new Date().toISOString(),
    };
    writeLaunch(launchPath, { ...stored, captures: [...captures, entry] });
  };
  const stopAfterStart = (outcome: string, problem: Problem) => {
    const log_tail = logTailOf(shot.output);
    record(outcome, { log_tail });
    return stop(problem, { tree, n, output, exit_code: exitCode, log_tail });
  };

  const shotResult = shotOutcomeOf(
    worktree,
    shot,
    tree,
    treeHash(gate.root),
    timeoutMs,
  );
  if (shotResult.stop !== null)
    return stopAfterStart(shotResult.outcome, shotResult.stop);
  if (digest !== scriptDigest(script))
    return stopAfterStart("source_changed", {
      reason: "source-changed",
      next: showChanges,
      detail: "Capture script changed during capture.",
    });
  let files;
  try {
    files = captureFiles(output);
  } catch (error) {
    return stopAfterStart("invalid_media", {
      reason: "invalid-capture",
      next: resumeWith(
        worktree,
        "媒体の形式・内容を確認し、原因解消後に撮り直して再レビューする。",
      ),
      detail: String(error),
    });
  }
  record("passed", { files, log_tail: "" });
  return { ...result, n, output, files };
};
