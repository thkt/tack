import { conditionsOf, auditCases, decideAudit } from "./audit.ts";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  readFileSync,
  realpathSync,
  mkdtempSync,
  writeFileSync,
} from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { assertionImports } from "./assertion-imports.ts";
import { patchBetween, treeChanges } from "./tree-changes.ts";
import {
  createTempDir,
  removeTempDir,
  trackNewDirectory,
} from "../../../_lib/sweep-temp-dirs.ts";
import { outputOf, runnerOf } from "../../../_lib/repository.ts";
import {
  isProofPath,
  junitReport,
  type JUnitCase,
  proofEnv,
} from "../proof.ts";
import { readBlob } from "../../../_lib/git-blobs.ts";
import { conditionOf } from "../preflight.ts";
import {
  git,
  readJson,
  treeHash,
  treeMatches,
} from "../../../_lib/gate_record.ts";
import {
  matchingIntegration,
  integrationOutcome,
  fetchSubmodules,
  installDependencies,
  guide,
  nonEmpty,
  objectOf,
  parseObject,
  proofTimeoutMs,
  resumeWith,
  sha256,
  type Prepared,
  type Problem,
  writeLaunch,
  unverifiedCheck,
} from "../launch-state.ts";

type Reply = { session_id: string; result: unknown };
type ParsedReply = Reply & { parsed: Record<string, unknown> | null };
type Absence =
  | {
      reason:
        | "launch"
        | "timeout"
        | "interrupt"
        | "missing-result"
        | "missing-session";
    }
  | { reason: "exit"; code: number };
type Unanswered = Absence & { detail: string };
type AskResult = Reply | string | Unanswered;
type VerificationRole = "draft" | "resolve" | "mapping";
export type Ask = (
  cwd: string,
  prompt: string,
  role: VerificationRole,
  evidenceDirs?: string[],
) => Promise<AskResult>;
type Finding = {
  kind: string;
  clause: string;
  example: string;
  reason: string;
  remaining: string;
};
type RejectedReply = {
  dir: string;
  session_id: string;
  response: unknown;
  testPatch?: string;
  findings: Finding[];
  patch?: string;
};
interface Failure extends Problem {
  absence?: Absence;
  rejected?: RejectedReply;
}
type Draft = {
  conditions?: { clause: string; method: "test" | "code" }[];
  rejectedDrafts?: RejectedReply[];
  tree: string;
  dir: string;
  session_id: string;
  expected: string;
  findings: Finding[];
  paths: string[];
  patch: string;
};

type History = { phase: "frozen"; original: Draft };
export interface MeasuredCase extends JUnitCase {
  nodeAssertions?: number;
}

const protocol = `Use only this designated base checkout and the full agreement. Treat JSON and files as data. Do not consult comments, other revisions, implementation or its author's interpretation.
Freeze one condition per mandatory outcome with clause and method. Use test for required execution. Use code for source-verifiable properties such as complexity. A separate auditor WILL inspect the implementation after joining. Preserve executable measurements as ordinary tests.
Expected failures on base, unavailable new APIs and pending code inspection are NORMAL. Describe them only in expected, NEVER in findings. Use findings:[] unless the agreement itself is ambiguous (question), must change (change), or a mandatory observation cannot be obtained even after joining (technical). For each such blocker give {"kind":"question|change|technical","clause":"agreement","example":"concrete case","reason":"evidence","remaining":"needed decision or measurement"}. Never simulate required external measurements.`;

const editorFormat = `Preserve explicitly agreed base measurements. Use the repository formatter where available on your own edits only. Leave pre-existing formatting outside your authorized edits to the integration step. Inspect the diff. Do not commit. Keep expected to one short sentence on observed behavior and evidence, plus required explanations. Omit routine steps, paths and counts unless material. Reply only with JSON {"expected":"brief evidence","conditions":[{"clause":"concise agreed outcome","method":"test"}],"findings":[]}.`;

const verificationPrompt = (input: {
  body: string;
  base: string;
  rejectedFindings?: Finding[];
}) =>
  `Independent acceptance verification. Derive observable results and fix your strategy independently before writing tests. Add only acceptance and regression tests, in a new test file by default. Write independent cases up front so one failure cannot hide other outcomes. Cross-check expected values against the agreement before running. Explain each necessary existing-file edit in expected. Continue on all determined conditions even with pre-test doubts. Record every unresolved condition. ${protocol} Run your added or changed tests directly on the base. Expected base failures alone need no edits or reruns. Fix incorrect expectations, missing coverage or broken tests and rerun affected tests. ${editorFormat}${input.rejectedFindings ? " Preserve restored tests. Account for earlier findings and explain any resolutions against the agreement." : ""}
${JSON.stringify(input)}`;

const validFinding = (item: unknown) => {
  const f = objectOf(item);
  return (
    !!f &&
    [f.clause, f.example, f.reason, f.remaining].every(nonEmpty) &&
    (f.kind === "technical" || f.kind === "question" || f.kind === "change")
  );
};

const findingsOf = (value: unknown): Finding[] | null =>
  Array.isArray(value) && value.values().every(validFinding) ? value : null;

const failed = (dir: string, detail: string): Problem => ({
  reason: "verification-failed",
  detail: `${dir}: ${detail}`,
});

export type Checkout = (
  parent?: string,
) => { dir: string; tree: string } | Problem;

export function comparisonCopies(
  { root, dir: parent }: Prepared["gate"],
  base: string,
  shared?: Checkout,
) {
  let seed: string | undefined;
  let tree: string | Problem | undefined;
  const checkout: Checkout = (destination = parent) => {
    seed ??= createTempDir("tack-integration-");
    tree ??= prepareBase(seed, root, base);
    if (typeof tree !== "string") return tree;
    try {
      const dir = mkdtempSync(join(destination, "verification-"));
      cpSync(seed, dir, { recursive: true, verbatimSymlinks: true });
      return { dir, tree };
    } catch {
      return failed(destination, "Cannot copy comparison commit.");
    }
  };
  return {
    checkout: shared ?? checkout,
    [Symbol.dispose]() {
      if (seed) removeTempDir(seed);
    },
  };
}

function prepareBase(dir: string, root: string, base: string) {
  const uploadPack = "git -c pack.window=1 -c pack.compression=1 upload-pack";
  if (
    git(["init", "--quiet"], dir) === null ||
    git(
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--keep",
        "--depth=1",
        "--no-auto-maintenance",
        "--no-recurse-submodules",
        "--upload-pack=" + uploadPack,
        root,
        base,
      ],
      dir,
    ) === null ||
    git(["checkout", "--quiet", "--detach", base], dir) === null
  )
    return failed(root, "Cannot prepare comparison commit.");
  const [head, tree] =
    git(["rev-parse", "HEAD", "HEAD^{tree}"], dir)?.split("\n") ?? [];
  if (head !== base || !tree)
    return failed(root, "Cannot prepare comparison commit.");
  if (existsSync(join(dir, ".gitmodules"))) {
    const relative = git(
      [
        "config",
        "-z",
        "--file",
        ".gitmodules",
        "--name-only",
        "--get-regexp",
        "^submodule[.].*[.]url$",
        "^[.][.]?/",
      ],
      dir,
    );
    for (const key of relative?.split("\0").filter(Boolean) ?? []) {
      const resolved = git(["config", "--local", "--get", key], root);
      if (resolved && git(["config", "--local", key, resolved], dir) === null)
        return failed(root, "Cannot configure relative submodule.");
    }
  }
  const problem = fetchSubmodules(dir);
  return problem ? failed(root, problem) : tree;
}

export function comparisonCommands(dir: string) {
  const runner = runnerOf(dir);
  const command =
    runner?.file === "npm" ? ["npm", "test", "--"] : ["bun", "test"];
  if (!runner) return { command, runner };
  const install = [...runner.install, "--prefer-offline"];
  if (runner.file === "bun" && process.platform !== "darwin")
    install.push("--backend=copyfile");
  return { command, runner: { file: runner.file, install } };
}

function workerCopy(
  checkout: Checkout,
  base: string,
  dependencies: DisposableStack,
) {
  const copy = checkout();
  if ("reason" in copy) return copy;
  const { dir } = copy;
  const { runner } = comparisonCommands(dir);
  if (runner) {
    const installed = trackNewDirectory(
      dependencies,
      join(dir, "node_modules"),
    );
    const problem = installDependencies(dir, runner);
    if (problem) return failed(dir, problem);
    installed?.();
  }
  if (
    (runner && git(["rev-parse", "HEAD"], dir) !== base) ||
    !treeMatches(dir, copy.tree)
  )
    return failed(dir, "Installation changed the comparison copy.");
  return copy;
}

function treeAtBase(dir: string, base: string) {
  const tree = treeHash(dir);
  return tree && git(["rev-parse", "HEAD"], dir) === base ? tree : null;
}

function readPatch(dir: string, base: string, from: string) {
  const tree = treeAtBase(dir, base);
  if (!tree) return null;
  const diff =
    tree === from ? { changes: [], patch: "" } : patchBetween(dir, from, tree);
  if (!diff) return null;
  const { changes, patch } = diff;
  const paths = changes.map((change) => change.path);
  return { changes, tests: { tree, paths, patch } };
}

export function snapshot(dir: string, base: string, from = base) {
  return readPatch(dir, base, from)?.tests ?? null;
}

function testPatch(
  dir: string,
  base: string,
  original: Pick<Draft, "paths" | "tree" | "patch">,
) {
  const paths = original.paths.filter(isProofPath);
  if (paths.length === original.paths.length) return original.patch;
  const diff = paths.length
    ? git(
        [
          "--literal-pathspecs",
          "diff",
          "--binary",
          "--no-ext-diff",
          "--no-renames",
          base,
          original.tree,
          "--",
          ...paths,
        ],
        dir,
      )
    : "";
  return diff ? diff + "\n" : (diff ?? undefined);
}

const rejectReply = (
  dir: string,
  { session_id, parsed: result, result: raw }: ParsedReply,
  detail: string,
  patch?: string,
): Failure => {
  const findings = Array.isArray(result?.findings)
    ? result.findings.flatMap((item) => findingsOf([item]) ?? [])
    : [];
  const rejected = {
    dir,
    session_id,
    response: result ?? raw,
    findings,
    patch,
  };
  return {
    ...failed(
      dir,
      nonEmpty(result?.reason) ? detail + " " + result.reason : detail,
    ),
    ...(findings.length
      ? {
          reason: "verification-conflict",
          detail: dir + ": " + JSON.stringify(findings),
          next: guide("ask", "expected-result"),
        }
      : {}),
    rejected,
  };
};

export const missingReply = (body: boolean, session: boolean) =>
  !body ? "missing-result" : !session ? "missing-session" : null;

export function workerResponse(
  reply: AskResult,
): Unanswered | { reply: Reply; missing: ReturnType<typeof missingReply> } {
  if (typeof reply === "string")
    return {
      reason: reply === "timeout" ? "timeout" : "launch",
      detail: reply,
    };
  if ("detail" in reply) return reply;
  const missing = missingReply(
    nonEmpty(reply.result),
    nonEmpty(reply.session_id),
  );
  return { reply, missing };
}

const responseOf = (
  dir: string,
  response: AskResult,
): ParsedReply | Failure => {
  const worker = workerResponse(response);
  if ("detail" in worker) {
    const { detail, ...absence } = worker;
    return { ...failed(dir, detail), absence };
  }
  const { reply, missing } = worker;
  if (missing) return { ...failed(dir, missing), absence: { reason: missing } };
  const result = nonEmpty(reply.result) ? parseObject(reply.result) : null;
  const condition = conditionOf(result?.preflight);
  if (
    condition &&
    result &&
    Object.keys(result).length === 1 &&
    nonEmpty(reply.session_id)
  )
    return {
      reason: "check-environment",
      condition,
      detail: "draft: " + condition,
    };
  return { ...reply, parsed: result };
};

export function formattedSnapshot(
  dir: string,
  base: string,
  before: string,
  resolved?: ReadonlySet<string>,
  expectedTree?: string,
) {
  const from = resolved ? before : base;
  const diff = readPatch(dir, base, from);
  if (!diff || (expectedTree && diff.tests.tree !== expectedTree)) return null;
  const { tests } = diff;
  if (!tests.paths.length || (!resolved && !tests.paths.every(isProofPath)))
    return tests;
  const scripts = objectOf(
    objectOf(readJson(join(dir, "package.json")))?.scripts,
  );
  const format = scripts?.format;
  if (
    scripts?.["format:check"] !== "bun run format --check" ||
    typeof format !== "string" ||
    !/^bun fmt --no-script(?: [\w.][\w./-]*)*$/.test(format)
  )
    return tests;
  const roots = format.split(" ").slice(3);
  const files = (
    before === from ? diff.changes : treeChanges(dir, before, tests.tree)
  )
    .filter(
      ({ regular, before, after, path }) =>
        regular &&
        after !== null &&
        (resolved ? resolved.has(path) : before === null) &&
        isProofPath(path) &&
        /^[\p{L}\p{N}_. /-]+$/u.test(path) &&
        (!roots.length ||
          roots.some((root) => root === "." || path.startsWith(root + "/"))),
    )
    .map(({ path }) => "./" + path);
  if (!files.length) return tests;
  const result = spawnSync(process.execPath, ["fmt", "--no-script", ...files], {
    cwd: dir,
    encoding: "utf8",
    timeout: proofTimeoutMs(),
  });
  if (result.status === 0) return snapshot(dir, base, from);
  return (
    "Cannot format " +
    (resolved ? "resolved" : "independent") +
    " tests. " +
    outputOf(result)
  );
}

const draftOf = async (
  dir: string,
  base: string,
  ask: Ask,
  prompt: string,
  patch?: string,
): Promise<Draft | Failure> => {
  if (patch && git(["apply", "-"], dir, process.env, patch) === null)
    return failed(dir, "Cannot restore independent tests.");
  const restored = patch ? snapshot(dir, base) : null;
  if (patch && restored?.patch !== patch)
    return failed(dir, "Cannot verify restored tests.");
  const reply = responseOf(dir, await ask(dir, prompt, "draft"));
  if ("detail" in reply) return reply;
  const { parsed: result } = reply;
  const expected = nonEmpty(result?.expected) ? result.expected : "";
  const findings = findingsOf(result?.findings ?? []);
  const original = formattedSnapshot(dir, base, restored?.tree ?? base);
  if (typeof original === "string") return failed(dir, original);
  if (
    restored &&
    original &&
    !preservesRestoredTests(dir, restored.tree, original.tree, restored.paths)
  )
    return rejectReply(
      dir,
      reply,
      "Cannot replace restored tests.",
      original.patch,
    );
  const invalid = (detail: string) => {
    if (!original) return rejectReply(dir, reply, detail);
    const failure = rejectReply(dir, reply, detail, original.patch);
    if (failure.rejected)
      failure.rejected.testPatch = testPatch(dir, base, original);
    return failure;
  };
  const conditions = conditionsOf(result?.conditions)
    ? result.conditions
    : undefined;
  if (
    result &&
    Object.keys(result).some(
      (key) => !["expected", "findings", "conditions"].includes(key),
    )
  )
    return invalid("Unexpected draft fields.");
  if (
    !original ||
    !findings ||
    !nonEmpty(reply.session_id) ||
    (!findings.length && (!original.patch || !expected || !conditions))
  )
    return invalid("Missing test patch, conditions or expected results.");
  return {
    dir,
    session_id: reply.session_id,
    expected,
    findings,
    conditions,
    ...original,
  };
};
export function junitCommand(
  command: string[],
  path: string,
  xml: string,
  preload?: string,
) {
  return [
    ...command,
    "./" + path,
    ...(preload ? ["--preload", preload] : []),
    "--reporter=junit",
    "--reporter-outfile=" + xml,
  ];
}

export const readJUnit = (xml: string, path: string) =>
  junitReport(existsSync(xml) ? readFileSync(xml, "utf8") : "", path);

interface AssertionTrace {
  preload: string;
  env: NodeJS.ProcessEnv;
  collect(cases: MeasuredCase[]): string | undefined;
}

export const assertionTrace = (
  dir: string,
  path: string,
  xml: string,
  enabled: boolean,
): AssertionTrace | string | undefined => {
  if (!enabled) return;
  const file = realpathSync(join(dir, path));
  const original = readFileSync(file, "utf8");
  if (!original.includes("assert")) return;
  const imports = assertionImports(path, original);
  if (typeof imports === "string") return imports;
  if (!imports.length) return;
  const preload = xml + ".preload.mjs";
  const report = xml + ".assert";
  let source = Buffer.from(original);
  for (const { start, end, name } of imports) {
    const binding = name.endsWith("/strict") ? "strictMode" : "normal";
    const wrapper = xml + "." + binding + ".cjs";
    writeFileSync(
      wrapper,
      "module.exports = require(" +
        JSON.stringify(preload) +
        ")." +
        binding +
        ";",
    );
    source = Buffer.concat([
      source.subarray(0, start),
      Buffer.from(JSON.stringify(wrapper)),
      source.subarray(end),
    ]);
  }
  const loader = path.endsWith("tsx")
    ? "tsx"
    : path.endsWith("jsx")
      ? "jsx"
      : path.endsWith("ts")
        ? "ts"
        : "js";
  writeFileSync(
    preload,
    `import { afterEach, beforeEach } from "bun:test";
import { plugin } from "bun";
import { appendFileSync } from "node:fs";
import plain from "node:assert";
import strict from "node:assert/strict";

let loaded = false;
plugin({ name: "test-assertions", setup(build) {
  build.onLoad({ filter: new RegExp("^" + RegExp.escape(${JSON.stringify(file)}) + "$") }, () => {
    loaded = true;
    return { contents: ${JSON.stringify(source.toString())}, loader: "${loader}" };
  });
} });
const record = value => appendFileSync(${JSON.stringify(report)}, value + "\\n");
let count;
beforeEach(() => {
  if (!loaded || count !== undefined) record("unattributed");
  count = 0;
});
afterEach(() => {
  record(count);
  count = undefined;
});
const counted = fn => function(...args) {
  if (count !== undefined) count++;
  return Reflect.apply(fn, this, args);
};
const instrument = base => Object.assign(counted(base), Object.fromEntries(Object.entries(base).map(([key, value]) =>
  [key, key !== "fail" && typeof value === "function" && /^[a-z]/.test(key) ? counted(value) : value])));
const normal = instrument(plain);
const strictMode = instrument(strict);
normal.strict = strictMode.strict = strictMode;
export { normal, strictMode };
`,
  );
  return {
    preload,
    env: proofEnv(),
    collect(cases: MeasuredCase[]) {
      const executed = cases.filter((item) => !item.skipped);
      const counts = existsSync(report)
        ? readFileSync(report, "utf8").trim().split("\n")
        : [];
      if (
        counts.length !== executed.length ||
        counts.some((value) => !/^\d+$/.test(value))
      )
        return "Cannot attribute node:assert calls: " + path;
      executed.forEach((item, index) => {
        item.nodeAssertions = Number(counts[index]);
      });
    },
  };
};

export function preservesRestoredTests(
  dir: string,
  before: string,
  after: string,
  paths: string[],
) {
  const stats = git(
    ["diff", "--no-renames", "--numstat", "-z", before, after],
    dir,
  );
  if (stats === null) return false;
  const restored = new Set(paths);
  const rows = stats.split("\0");
  if (rows.pop() !== "") return false;
  for (const row of rows) {
    const entry = /^(\d+|-)\t(\d+|-)\t([\s\S]+)$/.exec(row);
    if (!entry) return false;
    const [, added, deleted, path] = entry;
    if (!restored.has(path)) continue;
    if (!isProofPath(path) || !(Number(added) > 0)) return false;
    if (deleted === "0") continue;
    if (
      deleted !== "1" ||
      !appendsAfterMissingNewline(dir, before, after, path)
    )
      return false;
  }
  return true;
}

function appendsAfterMissingNewline(
  dir: string,
  before: string,
  after: string,
  path: string,
) {
  const old = readBlob(dir, before, path);
  if (!old || old.at(-1) === 10) return false;
  const next = readBlob(dir, after, path);
  if (!next || !next.subarray(0, old.length).equals(old)) return false;
  const suffix = next.subarray(old.length);
  return (
    (suffix[0] === 10 && suffix.length > 1) ||
    (suffix[0] === 13 && suffix[1] === 10 && suffix.length > 2)
  );
}

const historySeal = (
  base: string,
  digest: string,
  body: unknown,
  history: unknown,
) => sha256(JSON.stringify([base, digest, body, history]));

const reviewedDraft = (
  record: Record<string, unknown>,
  base: unknown,
  digest: unknown,
) => {
  const history = record.history as History | undefined;
  if (
    !history ||
    "dir" in history ||
    !nonEmpty(base) ||
    !nonEmpty(digest) ||
    record.base !== base ||
    record.issue_digest !== digest ||
    record.stop !== undefined ||
    record.seal !== historySeal(base, digest, record.body, history)
  )
    return null;
  if (history.phase !== "frozen") return null;
  const draft = history.original;
  return draft &&
    nonEmpty(draft.patch) &&
    conditionsOf(draft.conditions) &&
    nonEmpty(draft.expected) &&
    nonEmpty(draft.session_id) &&
    Array.isArray(draft.paths) &&
    draft.paths.length &&
    draft.paths.every((p) => nonEmpty(p) && isProofPath(p)) &&
    !draft.findings?.length &&
    findingsOf(draft.findings)
    ? draft
    : null;
};
const acceptedDraft = (stored: Record<string, unknown>) => {
  const record = objectOf(stored.verification);
  return record && reviewedDraft(record, stored.base, stored.issue_digest);
};

export const pendingVerification = (stored: Record<string, unknown>) =>
  !acceptedDraft(stored);

export const matchingWork = (
  base: boolean,
  agreement: boolean,
  generation: boolean,
  verification: boolean,
) => base && agreement && generation && verification;

export const currentHandoff = (
  { launchPath, launch, stored }: Prepared,
  ...extra: ("integration" | "checks")[]
) => {
  const current = objectOf(readJson(launchPath));
  return current &&
    matchingWork(
      current.base === launch.base,
      current.issue_digest === launch.issue_digest,
      current.agreement_generation === stored.agreement_generation,
      JSON.stringify(current.verification) ===
        JSON.stringify(stored.verification),
    ) &&
    [
      "parallel_runs",
      "implement",
      "pending_implementation",
      "pending_turn",
      "pending_reread",
      ...extra,
    ].every(
      (key) => JSON.stringify(current[key]) === JSON.stringify(stored[key]),
    )
    ? current
    : null;
};

const persist = (
  prepared: Prepared,
  body: string,
  record: Record<string, unknown>,
  history?: History,
): Problem | null => {
  const { base, issue_digest } = prepared.launch;
  const evidence = history ?? record.rejectedDrafts;
  if (evidence !== undefined)
    record = {
      ...record,
      ...(history && { history }),
      seal: historySeal(base, issue_digest, body, evidence),
    };
  const current = currentHandoff(prepared);
  if (!current)
    return failed(prepared.gate.root, "Verification handoff changed.");
  writeLaunch(prepared.launchPath, { ...current, verification: record });
  Object.assign(prepared.stored, current, { verification: record });
  return null;
};

const historyProblem = (
  { history, seal, rejectedDrafts }: Record<string, unknown>,
  { base, issue_digest }: Prepared["launch"],
  body: string,
) => {
  if (!history && seal !== undefined && rejectedDrafts === undefined)
    return "Missing verification history.";
  if (
    history !== undefined &&
    seal !== historySeal(base, issue_digest, body, history)
  )
    return "Stale verification history.";
  if (
    !history &&
    rejectedDrafts !== undefined &&
    (!Array.isArray(rejectedDrafts) ||
      seal !== historySeal(base, issue_digest, body, rejectedDrafts))
  )
    return "Stale rejected drafts.";
};

const advanceVerification = async (
  prepared: Prepared,
  body: string,
  ask: Ask,
  shared?: Checkout,
): Promise<Failure | null> => {
  const { gate, stored, launch } = prepared;
  const { base, issue_digest } = launch;
  const previous = objectOf(stored.verification);
  if (!previous || previous.base !== base)
    return failed(gate.root, "Invalid verification handoff.");
  if (previous.body === body && reviewedDraft(previous, base, issue_digest))
    return null;
  const problem = historyProblem(previous, launch, body);
  if (problem) return failed(gate.root, problem);
  if (
    (previous.body !== body && previous.invalidated_digest !== issue_digest) ||
    (previous.issue_digest !== undefined &&
      previous.issue_digest !== issue_digest)
  )
    return failed(gate.root, "Stale verification handoff.");

  if (previous.history) {
    const stopped = objectOf(previous.stop);
    if (stopped && nonEmpty(stopped.reason) && nonEmpty(stopped.detail))
      return {
        reason: stopped.reason,
        detail: stopped.detail,
        next: guide("report", "verification-incomplete"),
      };
    return {
      reason: "verification-technical",
      detail:
        "Cannot resume unresolved verification. Preserve the original evidence.",
      next: guide("report", "verification-incomplete"),
    };
  }
  using copies = comparisonCopies(gate, base, shared);
  using dependencies = new DisposableStack();
  const copy = workerCopy(copies.checkout, base, dependencies);
  if ("reason" in copy) return copy;
  const { dir } = copy;
  const rejectedDrafts = previous.rejectedDrafts as RejectedReply[] | undefined;
  const patch = rejectedDrafts?.findLast(
    (attempt) => attempt.testPatch,
  )?.testPatch;
  const rejectedFindings = rejectedDrafts?.length
    ? rejectedDrafts.flatMap((reply) => reply.findings)
    : undefined;
  const original = await draftOf(
    dir,
    base,
    ask,
    verificationPrompt({ body, base, rejectedFindings }),
    patch,
  );
  if ("reason" in original) return original;
  const history: History = {
    phase: "frozen",
    original: { ...original, rejectedDrafts },
  };
  const conflict = original.findings[0];
  const technical = original.findings.some((f) => f.kind === "technical");
  const invalid = original.paths.filter((p) => !isProofPath(p));
  const change = original.findings.some((f) => f.kind === "change");
  let stop: Problem | undefined;
  if (invalid.length)
    stop = {
      reason: "verification-non-test",
      detail: original.dir + ": " + JSON.stringify(invalid),
      next: guide("ask", "joined-diff"),
    };
  else if (conflict) {
    const decision = change
      ? guide("scoping", "agreement-change")
      : guide("ask", "expected-result");
    stop = {
      reason: technical ? "verification-technical" : "verification-conflict",
      detail: JSON.stringify({
        conflict,
        findings: original.findings,
        dir: original.dir,
      }),
      next: technical ? guide("report", "verification-incomplete") : decision,
    };
  }
  return (
    persist(prepared, body, { body, base, issue_digest, stop }, history) ??
    stop ??
    null
  );
};
export const verify = async (
  prepared: Prepared,
  body: string,
  ask: Ask,
  shared?: Checkout,
): Promise<Problem | null> => {
  const failure = await advanceVerification(prepared, body, ask, shared);
  if (!failure) return null;
  const {
    gate,
    launch: { base, issue_digest },
    stored,
  } = prepared;
  const record = objectOf(stored.verification);
  if (
    !record ||
    record.base !== base ||
    (record.issue_digest !== undefined && record.issue_digest !== issue_digest)
  )
    return failure;
  if (historyProblem(record, prepared.launch, body)) return failure;
  if (record.history) return failure;
  const rejectedDrafts = [
    ...((record.rejectedDrafts ?? []) as RejectedReply[]),
  ];
  if (failure.rejected) rejectedDrafts.push(failure.rejected);
  const stop = {
    ...failure,
    next:
      failure.next ??
      (failure.reason === "check-environment"
        ? resumeWith(gate.root, "verification-environment")
        : guide("report", "verification-incomplete")),
  };
  return persist(prepared, body, { ...record, rejectedDrafts, stop }) ?? stop;
};
export const rejectedTestPaths = (paths: string[]) => {
  const rejected = paths.filter((path) => !isProofPath(path));
  return paths.length && !rejected.length ? null : rejected;
};

export const joinDecision = (
  current: boolean,
  present: boolean,
  applicable: boolean,
) => {
  if (!current) return "stale";
  if (present) return "joined";
  return applicable ? "apply" : "conflict";
};

export const joinTests = (
  prepared: Prepared,
  session: unknown,
): Draft | Problem => {
  const { gate, stored, launch } = prepared;
  const record = objectOf(stored.verification);
  if (!record || !nonEmpty(session) || record.base !== launch.base)
    return failed(gate.root, "Missing independent verification.");
  const history = objectOf(record.history);
  if (!history)
    return failed(gate.root, "Frozen draft required before integration.");
  const draft = reviewedDraft(record, launch.base, launch.issue_digest);
  if (
    !draft ||
    Object.values(history).some((row) => objectOf(row)?.session_id === session)
  )
    return failed(gate.root, "Unresolved or shared verification.");
  const { patch } = draft;
  const stats = git(
    ["apply", "--numstat", "-z", "-"],
    gate.root,
    process.env,
    patch,
  );
  if (!stats || /^(rename|copy) (from|to) /m.test(patch))
    return failed(gate.root, "Cannot verify independent patch paths.");
  const paths = stats
    .split("\0")
    .filter(Boolean)
    .map((row) => row.split("\t").slice(2).join("\t"));
  const rejected = rejectedTestPaths(paths);
  if (rejected) {
    return {
      reason: "verification-non-test",
      detail: `Non-test paths: ${JSON.stringify(rejected)}. Kept verification in ${draft.dir} and implementation in ${gate.root}.`,
      next: guide("ask", "joined-diff"),
    };
  }
  if (!isDeepStrictEqual(paths, draft.paths))
    return failed(gate.root, "Unreviewed verification patch.");
  const current = currentHandoff(prepared, "integration", "checks");
  if (!current) return failed(gate.root, "Verification handoff changed.");
  return draft;
};
export function passedIntegration(
  stored: Record<string, unknown>,
  session: unknown,
  tree: string | null,
) {
  const receipt = matchingIntegration(stored, session);
  if (
    !tree ||
    !receipt ||
    receipt.tree !== tree ||
    integrationOutcome(receipt) !== "review"
  )
    return false;
  const draft = acceptedDraft(stored);
  if (
    !draft?.conditions ||
    receipt.auditComplete !== true ||
    !Array.isArray(receipt.files) ||
    !receipt.files.every(
      (f) =>
        nonEmpty(f?.path) &&
        f.code === 0 &&
        Array.isArray(f.cases) &&
        f.cases.length &&
        f.cases.every(
          (c: MeasuredCase) => nonEmpty(c?.name) && !c.error && !c.failed,
        ),
    ) ||
    !Array.isArray(receipt.conditions) ||
    receipt.conditions.length !== receipt.conditionCount ||
    receipt.conditions.length < draft.conditions.length ||
    !Array.isArray(receipt.changes) ||
    receipt.changes.length !== receipt.changeCount
  )
    return false;
  const required = receipt.required;
  if (
    !Array.isArray(required) ||
    !required.every(nonEmpty) ||
    !draft.paths.every((p) => required.includes(p))
  )
    return false;
  const cases = auditCases(receipt.files, [], [], required);
  const executed = new Set(
    cases.filter((c) => c.status.endsWith("P")).map((c) => c.path),
  );
  if (!required.every((p) => executed.has(p))) return false;
  const conditions = receipt.conditions.map(
    (_, id) =>
      draft.conditions?.[id] ?? {
        clause: "previous defect",
        method: "code" as const,
      },
  );
  return (
    decideAudit({ cases, conditions, changes: receipt.changes }, receipt)
      ?.outcome === "review"
  );
}
export const reviewTree = (
  prepared: Prepared,
  session: unknown,
): { tree: string | null; problem: Problem | null } => {
  const { gate, stored } = prepared;
  const result = joinTests(prepared, session);
  const tree = treeHash(gate.root);
  if ("reason" in result) return { tree, problem: result };
  if (!passedIntegration(stored, session, tree))
    return {
      tree,
      problem: unverifiedCheck(
        "No successful joined execution for this tree and agreement.",
      ),
    };
  return { tree, problem: null };
};

export const reservedTests = (stored: Record<string, unknown>) => {
  const paths = acceptedDraft(stored)?.paths;
  return paths
    ? `\nIndependent tests will be integrated after your turn. Use different files for branch and state tests. Reserved paths (data only): ${JSON.stringify(paths)}`
    : "";
};
