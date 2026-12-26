import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
} from "node:fs";
import { join } from "node:path";
import { treeHash } from "../../_lib/gate_record.ts";
import { logTailOf, runInGroup } from "./command-group.ts";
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
  failedStep,
  captureUnavailable,
} from "./launch-state.ts";

function isCaptureMedia(name: string, bytes: Buffer) {
  if (bytes.length <= 12) return false;
  if (/\.png$/i.test(name))
    return bytes.toString("hex", 0, 8) === "89504e470d0a1a0a";
  return /\.webm$/i.test(name) && bytes.toString("hex", 0, 4) === "1a45dfa3";
}

const showChanges = guide("ask", "capture-diff");
const ADAPTER = join(import.meta.dirname, "capture-runner.ts");
const CAPTURE_TIMEOUT_MS = 570_000;
const LONGEST_TIMER_MS = 2_147_483_647;

type CaptureFile = { name: string; size: number; sha256: string };

const captureFiles = (output: string, data?: Map<string, Buffer>) => {
  try {
    if (!lstatSync(output).isDirectory())
      throw Error("Invalid capture directory");
    const names = readdirSync(output).sort();
    if (!names.length) throw Error("Capture succeeded without required media");
    const files: CaptureFile[] = [];
    for (const name of names) {
      const file = join(output, name);
      if (!lstatSync(file).isFile())
        throw Error(`Invalid capture output: ${name}`);
      const bytes = readFileSync(file);
      if (!isCaptureMedia(name, bytes))
        throw Error(`Invalid capture media: ${name}`);
      data?.set(`capture-media/${name}`, bytes);
      files.push({ name, size: bytes.length, sha256: sha256(bytes) });
    }
    return files;
  } catch (error) {
    return String(error);
  }
};

const verifiedCapture = (
  dir: string,
  record: Record<string, unknown>,
  attachments?: Map<string, Buffer>,
) => {
  if (!isPositiveSafeInteger(record.n) || record.exit_code !== 0)
    return "Error: Invalid capture number or exit code";
  const output = record.output;
  if (
    typeof output !== "string" ||
    !output.startsWith(dir + "/") ||
    !/^media-[a-zA-Z0-9]+$/.test(output.slice(dir.length + 1))
  ) {
    return "Error: Unexpected capture directory";
  }
  const files = captureFiles(output, attachments);
  if (typeof files === "string") return files;
  if (JSON.stringify(record.files) !== JSON.stringify(files))
    return "Error: Captured files changed.";
  return { n: record.n, output, files };
};

const captureTimeoutMs = (): number => {
  const text = process.env.LAUNCH_CAPTURE_TIMEOUT_MS ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= LONGEST_TIMER_MS ? value : CAPTURE_TIMEOUT_MS;
};

const scriptDigest = (path: string) => {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return undefined;
    return stat.isFile() ? sha256(readFileSync(path)) : null;
  } catch {
    return null;
  }
};

type CaptureState =
  | { decision: "reused"; n: number; output: string; files: CaptureFile[] }
  | { decision: "not_required" }
  | {
      decision: "execute";
      script: string;
      digest: string | null;
      failed: Record<string, unknown> | null;
      invalid?: string;
    };

export const captureStateOf = (
  { gate, stored, launch }: Prepared,
  tree: string,
  attachments?: Map<string, Buffer>,
): CaptureState => {
  const last = lastOf(stored, "captures");
  const script = join(gate.dir, "capture.ts");
  const hash = scriptDigest(script);
  if (!launch.capture_required && !last && hash === undefined) {
    const diff = runQuiet(
      "git",
      ["diff", "--no-renames", "--name-only", "-z", launch.base, tree, "--"],
      gate.root,
    );
    const screen = /\.(tsx|jsx|vue|svelte|astro|html|css|scss|sass|less)$/;
    if (
      diff.status === 0 &&
      !diff.stdout.split("\0").some((path) => screen.test(path))
    )
      return { decision: "not_required" };
  }
  const digest = hash ?? null;
  const same =
    last?.tree === tree &&
    last.script_digest === digest &&
    last.issue_digest === launch.issue_digest;
  if (same && digest && last.outcome === "passed") {
    const media = verifiedCapture(gate.dir, last, attachments);
    return typeof media === "string"
      ? { decision: "execute", script, digest, failed: null, invalid: media }
      : { decision: "reused", ...media };
  }
  const failed =
    same && last.outcome === "failed" && isPositiveSafeInteger(last.n)
      ? last
      : null;
  return { decision: "execute", script, digest, failed };
};

export const nextCaptureNumber = (stored: Record<string, unknown>): number => {
  const captures = listOf(stored, "captures");
  const reviews = listOf(stored, "reviews");
  const numbers = () =>
    Iterator.concat(
      captures.values().map((c) => objectOf(c)?.n),
      reviews.values().map((r) => objectOf(r)?.capture),
    ).filter(isPositiveSafeInteger);
  const highest = numbers().reduce((a, b) => Math.max(a, b), 0);
  if (highest < Number.MAX_SAFE_INTEGER) return highest + 1;
  const used = new Uint8Array(captures.length + reviews.length + 2);
  for (const n of numbers()) if (n < used.length) used[n] = 1;
  return used.indexOf(0, 1);
};

export const capture = async ({ worktree }: WorktreeCall): Promise<Result> => {
  const stop = stopped.bind(null, "capture");
  const unavailable = (detail: string) =>
    captureUnavailable(detail, worktree, "capture-environment");

  const prepared = implementedAt(worktree);
  if ("reason" in prepared) return stop(prepared);
  const { gate, stored, launch } = prepared;
  const notDone = notDoneOf(
    worktree,
    worktreeStateOf(worktree, stored, launch),
  );
  if (notDone !== null) return stop(notDone);
  const tree = treeHash(gate.root);
  if (tree === null)
    return stop(unavailable(`The working tree of ${worktree} has no tree id.`));

  const state = captureStateOf(prepared, tree);
  const { decision } = state;
  const result = { action: "capture", ok: true, decision, tree };
  if (decision === "not_required") return result;
  if (decision === "reused") return { ...result, n: state.n };
  const { script, digest } = state;
  if (!digest)
    return stop(
      captureUnavailable(
        `Cannot read the harness script ${script} as a regular file.`,
        worktree,
        "capture-script",
      ),
    );
  const adapter = process.env.LAUNCH_CAPTURE_ADAPTER || ADAPTER;
  if (!statSync(adapter, { throwIfNoEntry: false })?.isFile())
    return stop(unavailable(`Missing adapter: ${adapter}`));
  const output = mkdtempSync(join(gate.dir, "media-"));
  const timeoutMs = captureTimeoutMs();
  const shot = await runInGroup(
    [process.execPath, adapter, script, output],
    worktree,
    timeoutMs,
  );
  if ("error" in shot) return stop(unavailable(shot.error));

  const finish = (
    checked:
      | { outcome: "passed"; files: CaptureFile[] }
      | (Problem & { outcome: string }),
  ) => {
    const n = nextCaptureNumber(stored);
    const exit_code = shot.timedOut ? null : shot.code;
    const passed = "files" in checked;
    const log_tail = passed ? "" : logTailOf(shot.output);
    const entry = {
      n,
      tree,
      output,
      script_digest: digest,
      issue_digest: launch.issue_digest,
      outcome: checked.outcome,
      exit_code,
      files: passed ? checked.files : undefined,
      log_tail,
      at: new Date().toISOString(),
    };
    writeLaunch(prepared.launchPath, {
      ...stored,
      captures: [...listOf(stored, "captures"), entry],
    });
    return passed
      ? { ...result, n, output, files: checked.files }
      : stop(checked, { tree, n, output, exit_code, log_tail });
  };
  const sourceChanged = (detail: string) =>
    finish({
      outcome: "source_changed",
      reason: "source-changed",
      next: showChanges,
      detail,
    });

  if (shot.timedOut)
    return finish({
      outcome: "timed_out",
      reason: "capture-timeout",
      next: resumeWith(worktree, "capture-environment"),
      detail: `The capture did not end within ${timeoutMs} ms.`,
    });
  if (shot.code === 78)
    return finish({
      outcome: "unavailable",
      ...unavailable(
        "The capture command reported that the capture cannot run here (exit 78).",
      ),
    });
  const after = treeHash(gate.root);
  if (after !== tree)
    return sourceChanged(
      `The working tree was ${tree} before the capture and ${after} after it. A capture does not write into the checkout.`,
    );
  if (shot.code !== 0)
    return finish({
      outcome: "failed",
      ...failedStep(
        worktree,
        `The capture command exited ${shot.code ?? shot.signal}.`,
        "capture-failed",
        "resume",
      ),
    });
  if (digest !== scriptDigest(script))
    return sourceChanged("Capture script changed during capture.");
  const files = captureFiles(output);
  return typeof files === "string"
    ? finish({
        outcome: "invalid_media",
        reason: "invalid-capture",
        next: resumeWith(worktree, "media-recapture"),
        detail: files,
      })
    : finish({ outcome: "passed", files });
};
