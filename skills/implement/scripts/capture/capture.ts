import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { readJson, treeHash } from "../../../_lib/gate_record.ts";
import { logTailOf, runInGroup } from "../command-group.ts";
import {
  implementedAt,
  isPositiveSafeInteger,
  lastOf,
  msFromEnv,
  listOf,
  notDoneOf,
  worktreeStateOf,
  objectOf,
  type Prepared,
  type Problem,
  type Result,
  guide,
  resumeWith,
  stopped,
  type WorktreeCall,
  sha256,
  writeLaunch,
  captureUnavailable,
} from "../launch-state.ts";

const ADAPTER = join(import.meta.dirname, "runner.ts");
const MEDIA_PREFIX = "media-";
const CAPTURE_TIMEOUT_MS = 570_000;

type CaptureFile = { name: string; size: number; sha256: string };

export const MEDIA_DIR = "capture-media";
export const mediaPath = (name: string) => `${MEDIA_DIR}/${name}`;

function readFiles(review: string, names: string[], attach: boolean) {
  const attachments = attach ? new Map<string, Buffer>() : undefined;
  const files: CaptureFile[] = [];
  for (const name of names) {
    const file = join(review, name);
    if (!lstatSync(file).isFile())
      return `Error: Invalid capture output: ${name}`;
    const bytes = readFileSync(file);
    if (!bytes.length) return `Error: Empty capture file: ${name}`;
    files.push({ name, size: bytes.length, sha256: sha256(bytes) });
    attachments?.set(mediaPath(name), bytes);
  }
  return { output: review, files, attachments };
}

const reviewPath = (output: string) => join(output, "review");

function readReview(output: string, purpose: "capture" | "review" | "publish") {
  const review = reviewPath(output);
  try {
    if (!lstatSync(output).isDirectory())
      return "Error: Invalid capture directory";
    if (!lstatSync(review).isDirectory())
      return "Error: Invalid review directory";
    const names = readdirSync(review).sort();
    const problem = purpose === "capture" ? reportProblem(review, names) : null;
    return problem ?? readFiles(review, names, purpose === "publish");
  } catch (error) {
    if (error instanceof Error && "syscall" in error) return String(error);
    throw error;
  }
}

function reportProblem(review: string, names: string[]) {
  const path = review + ".json";
  const reported =
    lstatSync(path, { throwIfNoEntry: false })?.isFile() && readJson(path);
  if (!Array.isArray(reported) || !reported.length)
    return "Error: Capture succeeded without required media";
  if (!reported.every((name) => typeof name === "string"))
    return "Error: Invalid capture name";
  if (!isDeepStrictEqual(reported.toSorted(), names))
    return "Error: Capture report does not match review files.";
  return null;
}

function uniqueLatestNumber(
  stored: Prepared["stored"],
  n: unknown,
): n is number {
  const shots = listOf(stored, "captures");
  return (
    shots.length > 0 &&
    isPositiveSafeInteger(n) &&
    shots.findIndex((shot) => objectOf(shot)?.n === n) === shots.length - 1
  );
}

const verifiedCapture = (
  { gate: { dir }, stored }: Prepared,
  record: Record<string, unknown>,
  purpose: "review" | "publish",
) => {
  if (!uniqueLatestNumber(stored, record.n) || record.exit_code !== 0)
    return "Error: Invalid capture number or exit code";
  const output = record.output;
  const name = typeof output === "string" ? basename(output) : "";
  if (
    !name.startsWith(MEDIA_PREFIX) ||
    name === MEDIA_PREFIX ||
    output !== join(dir, name)
  ) {
    return "Error: Unexpected capture directory";
  }
  const media = readReview(output, purpose);
  if (typeof media === "string") return media;
  if (!media.files.length || !isDeepStrictEqual(record.files, media.files))
    return "Error: Captured files changed.";
  return { n: record.n, ...media };
};

const scriptDigest = (path: string) => {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) return undefined;
    return stat.isFile() && stat.size ? sha256(readFileSync(path)) : null;
  } catch (error) {
    if (error instanceof Error && "syscall" in error) return null;
    throw error;
  }
};

export interface ReviewCapture {
  output: string;
  files: CaptureFile[];
}

export interface ReusedCapture extends ReviewCapture {
  decision: "reused";
  n: number;
  attachments?: Map<string, Buffer>;
}

type CaptureState =
  | ReusedCapture
  | { decision: "not_required" }
  | {
      decision: "execute";
      script: string;
      digest: string | null;
      invalid?: string;
    };

export function captureScriptOf({ gate, stored }: Prepared) {
  const generation = stored.agreement_generation;
  return join(
    gate.dir,
    typeof generation === "number" && generation > 0
      ? `capture-${generation}.ts`
      : "capture.ts",
  );
}

function captureInput(prepared: Prepared, tree: string) {
  const script = captureScriptOf(prepared);
  const digest = scriptDigest(script);
  const last = lastOf(prepared.stored, "captures");
  const current =
    digest &&
    last?.tree === tree &&
    last.script_digest === digest &&
    last.issue_digest === prepared.launch.issue_digest
      ? last
      : null;
  return { script, digest, last, current };
}

export const failedCaptureOf = (prepared: Prepared, tree: string) => {
  const { current } = captureInput(prepared, tree);
  return current?.outcome === "failed" &&
    uniqueLatestNumber(prepared.stored, current.n)
    ? current
    : null;
};

export const captureStateOf = (
  prepared: Prepared,
  tree: string,
  purpose: "review" | "publish" = "review",
): CaptureState => {
  const { script, digest, last, current } = captureInput(prepared, tree);
  if (digest === undefined && !prepared.launch.capture_required && !last)
    return { decision: "not_required" };
  const execute = {
    decision: "execute",
    script,
    digest: digest ?? null,
  } as const;
  if (current?.outcome !== "passed") return execute;
  const media = verifiedCapture(prepared, current, purpose);
  return typeof media === "string"
    ? { ...execute, invalid: media }
    : { decision: "reused", ...media };
};

export const invalidCapture = (worktree: string, detail: string): Problem => ({
  reason: "invalid-capture",
  next: resumeWith(worktree, "media-recapture"),
  detail,
});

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
  const used = new Set(numbers());
  let n = 1;
  while (used.has(n)) n++;
  return n;
};

type CaptureResult =
  | { outcome: "passed"; files: CaptureFile[] }
  | (Problem & {
      outcome:
        | "failed"
        | "timed_out"
        | "unavailable"
        | "source_changed"
        | "invalid_media";
    });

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
  if (!statSync(ADAPTER, { throwIfNoEntry: false })?.isFile())
    return stop(unavailable(`Missing adapter: ${ADAPTER}`));
  const output = mkdtempSync(join(gate.dir, MEDIA_PREFIX));
  const review = reviewPath(output);
  mkdirSync(review);
  const timeoutMs = msFromEnv("LAUNCH_CAPTURE_TIMEOUT_MS", CAPTURE_TIMEOUT_MS);
  const shot = await runInGroup(
    [process.execPath, ADAPTER, script, review],
    worktree,
    timeoutMs,
  );
  if ("error" in shot) return stop(unavailable(shot.error));

  const sourceChanged = (detail: string): CaptureResult => ({
    outcome: "source_changed",
    reason: "source-changed",
    next: guide("ask", "capture-diff"),
    detail,
  });

  const checkShot = (): CaptureResult => {
    if (shot.timedOut)
      return {
        outcome: "timed_out",
        reason: "capture-timeout",
        next: resumeWith(worktree, "capture-environment"),
        detail: `The capture did not end within ${timeoutMs} ms.`,
      };
    if (shot.code === 78)
      return {
        outcome: "unavailable",
        ...unavailable(
          "The capture command reported that the capture cannot run here (exit 78).",
        ),
      };
    const after = treeHash(gate.root);
    if (after !== tree)
      return sourceChanged(
        `The working tree was ${tree} before the capture and ${after} after it. A capture does not write into the checkout.`,
      );
    if (shot.code !== 0)
      return {
        outcome: "failed",
        reason: "capture-failed",
        detail: `The capture command exited ${shot.code ?? shot.signal}.`,
        next: guide("retry", "capture-retry", ["resume", worktree]),
      };
    if (digest !== scriptDigest(script))
      return sourceChanged("Capture script changed during capture.");
    const media = readReview(output, "capture");
    return typeof media === "string"
      ? { outcome: "invalid_media", ...invalidCapture(worktree, media) }
      : { outcome: "passed", files: media.files };
  };

  const checked = checkShot();
  const n = nextCaptureNumber(stored);
  const passed = checked.outcome === "passed";
  const summary = {
    n,
    tree,
    output,
    exit_code: shot.timedOut ? null : shot.code,
    log_tail: passed ? "" : logTailOf(shot.output),
  };
  const entry = {
    ...summary,
    script_digest: digest,
    issue_digest: launch.issue_digest,
    outcome: checked.outcome,
    files: passed ? checked.files : undefined,
    at: new Date().toISOString(),
  };
  writeLaunch(prepared.launchPath, {
    ...stored,
    captures: [...listOf(stored, "captures"), entry],
  });
  return passed
    ? { ...result, n, output, files: checked.files }
    : stop(checked, summary);
};
