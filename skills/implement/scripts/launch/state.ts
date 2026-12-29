import { JSONL, SHA256 } from "bun";
import { type SpawnSyncReturns } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  parseObject,
  nonEmpty,
  objectOf,
  oneLine,
} from "../../../_lib/repository.ts";
import {
  type GateLocation,
  gateLocation,
  LAUNCH_FILE,
  readJson,
} from "../../../_lib/gate.ts";
import { guide, type Problem, resumeWith } from "./recovery.ts";
import { type Provider, countsTokens, isProvider } from "../child/provider.ts";

export function logRows(text: string) {
  const lines = text.split("\n").filter(Boolean);
  const { done, values } = JSONL.parseChunk(text);
  return done && values.length === lines.length
    ? values.map(objectOf)
    : lines.map(parseObject);
}

const DIGEST = /^[0-9a-f]{64}$/;

export const SIDES = ["self", "independent"] as const;

export type Side = (typeof SIDES)[number];

export const validScripts = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  new Set(value).size === value.length &&
  value.every(
    (name) => typeof name === "string" && /^[a-zA-Z0-9][\w:.-]*$/.test(name),
  );

export interface Restrictions {
  required_scripts?: string[];
  capture_required?: boolean;
  no_publish?: boolean;
  check_required?: boolean;
}

export interface Launch extends Restrictions {
  issue: number;
  repository: string;
  branch: string;
  base: string;
  base_branch: string;
  issue_digest: string;
}

export const STDERR_LIMIT = 500;

export const stderrOf = (run: SpawnSyncReturns<string>): string =>
  oneLine(`${run.stderr ?? ""} ${run.error?.message ?? ""}`).slice(
    0,
    STDERR_LIMIT,
  );

export const msFromEnv = (name: string, fallback: number): number => {
  const text = process.env[name] ?? "";
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  return value >= 1 && value <= 2_147_483_647 ? value : fallback;
};

export const proofTimeoutMs = (): number =>
  msFromEnv("LAUNCH_PROOF_TIMEOUT_MS", 120_000);

export const isDigest = (value: unknown): value is string =>
  typeof value === "string" && DIGEST.test(value);

export const listOf = (
  stored: Record<string, unknown>,
  name: string,
): unknown[] => (Array.isArray(stored[name]) ? stored[name] : []);

export const lastOf = (stored: Record<string, unknown>, name: string) =>
  objectOf(listOf(stored, name).at(-1));

export const placeJson = (
  path: string,
  value: unknown,
  spaces?: number,
  mode?: number,
): string => {
  const text = `${JSON.stringify(value, null, spaces)}\n`;
  const temp = `${path}.${crypto.randomUUID()}.tmp`;
  const fd = openSync(temp, "wx", mode);
  try {
    try {
      writeFileSync(fd, text);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, path);
    return text;
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
};

export const projectedReviews = Symbol("projected reviews");
export const reviewFields = [
  "verdict",
  "required",
  "rechecks",
  "dependency_links",
  "evidence",
  "pending",
];

export function launchStorage(value: unknown) {
  const stored = objectOf(value);
  if (
    !stored ||
    !(projectedReviews in stored) ||
    !stored[projectedReviews] ||
    !Array.isArray(stored.reviews)
  )
    return value;
  const reviews = stored.reviews.map((value: unknown) => {
    const record = objectOf(value);
    if (!record || !("required" in record)) return value;
    const source = { ...record };
    for (const field of reviewFields) delete source[field];
    return source;
  });
  return { ...stored, reviews };
}

export const writeLaunch = (path: string, value: unknown): string => {
  const target = lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()
    ? realpathSync(path)
    : path;
  const prior = statSync(target, { throwIfNoEntry: false });
  if (prior) accessSync(target, constants.W_OK);
  return placeJson(
    target,
    launchStorage(value),
    2,
    prior && prior.mode & 0o777,
  );
};

export const gateAt = (worktree: string): GateLocation | null =>
  existsSync(worktree) ? gateLocation(worktree) : null;

export const sha256 = (data: string | Buffer) => SHA256.hash(data, "hex");

export const confirmation = (...values: unknown[]) =>
  sha256(JSON.stringify(values));
export const agreementKey = ({ launch, stored }: Prepared) =>
  confirmation(
    launch.issue_digest,
    stored.agreement_generation,
    listOf(stored, "agreement_changes").length,
  );

export function integrationOutcome(receipt: Record<string, unknown>) {
  if (receipt.outcome === "repair" && receipt.passed === false) return "repair";
  if (
    receipt.outcome === "review" &&
    receipt.passed === true &&
    !receipt.staticFailure &&
    nonEmpty(receipt.evidence)
  )
    return "review";
  return null;
}

export function matchingIntegration(
  stored: Record<string, unknown>,
  session: unknown,
  checkpoint?: Record<string, unknown>,
) {
  const saved = checkpoint ?? objectOf(stored.integration);
  if (!saved || !nonEmpty(saved.dir)) return null;
  let text;
  try {
    text = readFileSync(join(saved.dir, ".git", "integration.json"), "utf8");
  } catch {
    return null;
  }
  const receipt = parseObject(text);
  const verification = objectOf(stored.verification);
  if (
    !receipt ||
    receipt.dir !== saved.dir ||
    receipt.tree !== saved.tree ||
    receipt.generation !== stored.agreement_generation ||
    receipt.seal !== verification?.seal ||
    receipt.base !== verification?.base ||
    receipt.session !== session ||
    !nonEmpty(receipt.tree) ||
    !nonEmpty(receipt.base)
  )
    return null;
  const intact = checkpoint
    ? sha256(text) === checkpoint.digest
    : JSON.stringify(receipt) === JSON.stringify(saved);
  return intact ? receipt : null;
}

export const appliedImplementation = (stored: Record<string, unknown>) => {
  const work = objectOf(stored.implement);
  const joined = matchingIntegration(stored, work?.session_id);
  if (joined) return { tree: joined.tree, base: joined.base };
  const tree = stored.delivered_implementation ?? work?.partial;
  return tree
    ? { tree, base: work?.base ?? objectOf(stored.verification)?.base }
    : {
        tree: stored.previous_implementation,
        base: stored.previous_implementation_base,
      };
};

const launchOf = (value: unknown): Launch | null => {
  const fields = objectOf(value);
  if (!fields) return null;
  const { issue, repository, branch, base, base_branch, issue_digest } = fields;
  if (
    !Number.isInteger(issue) ||
    !nonEmpty(repository) ||
    !nonEmpty(branch) ||
    !nonEmpty(base) ||
    !nonEmpty(base_branch)
  )
    return null;
  if (!isDigest(issue_digest)) return null;
  const { phase, session } = implementStateOf(fields);
  if (!isProvider(fields.provider)) {
    if (fields.provider !== undefined || session !== null) return null;
  } else if (
    phase === "finished" &&
    countsTokens(fields.provider) &&
    !objectOf(objectOf(fields.thread_usage)?.[session])
  )
    return null;
  const check = lastOf(fields, "checks");
  if (check?.outcome === "failed" && !nonEmpty(check.action)) return null;
  const restrictions: Restrictions = {};
  if (fields.required_scripts !== undefined) {
    if (!validScripts(fields.required_scripts)) return null;
    restrictions.required_scripts = fields.required_scripts;
  }
  for (const key of [
    "no_publish",
    "check_required",
    "capture_required",
  ] as const) {
    if (fields[key] !== undefined && typeof fields[key] !== "boolean")
      return null;
    if (fields[key]) restrictions[key] = true;
  }
  return {
    ...restrictions,
    issue: issue as number,
    repository,
    branch,
    base,
    base_branch,
    issue_digest,
  };
};

export interface WorktreeCall {
  runId?: string;
  restrictions?: Restrictions;
  worktree: string;
  model?: string;
  effort?: string;
  fresh?: boolean;
  resumePartial?: string;
  provider?: Provider;
}

export interface ChildCall extends WorktreeCall {
  provider: Provider;
}

export interface Prepared {
  gate: GateLocation;
  launchPath: string;
  stored: Record<string, unknown>;
  launch: Launch;
}

export type ResumedRound =
  | { action: "repair"; reviewRound: unknown; targets: unknown[] }
  | { action: "reread" }
  | { action: "continue" };

export type SavedWork = Pick<Prepared, "stored" | "launch">;
export const hasPendingImplementation = (stored: Record<string, unknown>) =>
  !!stored.pending_implementation;

export function pendingImplementation({ stored, launch }: SavedWork) {
  const implementation = objectOf(stored.implement);
  const value = stored.pending_implementation;
  const saved = value ? (objectOf(value) ?? {}) : null;
  const matches =
    implementation?.agreement_generation === stored.agreement_generation &&
    implementation?.issue_digest === launch.issue_digest &&
    saved?.session_id === implementation.session_id;
  return { saved, matches };
}

export function pendingWork({ stored, launch }: SavedWork) {
  const implemented = objectOf(stored.implement)?.session_id;
  function read(pending: Record<string, unknown> | null) {
    const round = objectOf(pending?.round);
    const reply = objectOf(pending?.reply);
    if (
      !pending ||
      !round ||
      (round.action !== "reread" &&
        round.action !== "repair" &&
        round.action !== "continue") ||
      !stored.verification ||
      pending.base !== launch.base ||
      pending.issue_digest !== launch.issue_digest ||
      pending.agreement_generation !== stored.agreement_generation ||
      pending.implemented !== implemented ||
      !reply ||
      !nonEmpty(reply.session_id)
    )
      return null;
    return {
      round: round as ResumedRound,
      reply,
      before: nonEmpty(pending.before) ? pending.before : null,
      record: pending,
    };
  }
  const turn = read(objectOf(stored.pending_turn));
  const held = read(objectOf(stored.pending_reread));
  const rereading = turn?.round.action === "reread";
  return {
    turn: rereading ? null : turn,
    reread: rereading ? turn : held?.round.action === "reread" ? held : null,
  };
}

export const preparedAt = (
  worktree: string,
  gate = gateAt(worktree),
): Prepared | null => {
  const launchPath = gate ? join(gate.dir, LAUNCH_FILE) : "";
  const stored = gate ? objectOf(readJson(launchPath)) : null;
  const launch = launchOf(stored);
  return gate && stored && launch ? { gate, launchPath, stored, launch } : null;
};

export const notPrepared = (worktree: string): Problem => ({
  reason: "not-prepared",
  detail: `${worktree} has no launch.json that prepare wrote.`,
  next: guide("verify", "initial-start"),
});

export function implementStateOf(stored: Record<string, unknown>) {
  const record = objectOf(stored.implement);
  const session = record?.session_id;
  if (!nonEmpty(session)) return { phase: "none", session: null } as const;
  const phase =
    typeof record?.at === "string" && !hasPendingImplementation(stored)
      ? "finished"
      : "unfinished";
  return { phase, session } as const;
}

export function finishedSessionOf(stored: Record<string, unknown>) {
  const { phase, session } = implementStateOf(stored);
  return phase === "finished" ? session : null;
}

interface Implemented extends Prepared {
  implemented: string;
}

export const implementedAt = (worktree: string): Implemented | Problem => {
  const prepared = preparedAt(worktree);
  if (prepared === null) return notPrepared(worktree);
  const { phase, session: implemented } = implementStateOf(prepared.stored);
  if (phase !== "finished")
    return {
      reason: "not-implemented",
      next: resumeWith(worktree),
      detail:
        phase === "none"
          ? `launch.json of ${worktree} has no implement.session_id.`
          : `The implementing session of ${worktree} has not finished.`,
    };
  return { ...prepared, implemented };
};

export function errorMessage(error: unknown): string {
  if (Error.isError(error)) return error.message;
  const message = objectOf(error)?.message;
  return typeof message === "string" ? message : String(error);
}

export const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
