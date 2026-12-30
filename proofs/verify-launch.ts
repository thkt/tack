import * as repository from "../skills/_lib/repository.ts";
import { verifiedAgreement } from "../skills/implement/tests/fixtures/agreement.ts";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createTempDir,
  removeTempDir,
} from "../skills/_lib/sweep-temp-dirs.ts";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile, execFileSync } from "node:child_process";
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import { canJoin, canReuse } from "./tla/rules.ts";
import * as fc from "fast-check";
import { hold } from "../skills/implement/scripts/launch/lock.ts";
import * as gate from "../skills/_lib/gate.ts";
import * as verificationModule from "../skills/implement/scripts/verification/independent.ts";
import * as state from "../skills/implement/scripts/launch/state.ts";
import * as commitsModule from "../skills/implement/scripts/launch/commit.ts";
import * as issue from "../skills/implement/scripts/launch/issue.ts";
import * as checks from "../skills/implement/scripts/check.ts";
import * as capture from "../skills/implement/scripts/capture/capture.ts";

const launchModels = [
  "verification",
  "convergence",
  "budget",
  "session",
  "check",
  "usage",
  "resume",
  "capture",
  "stack",
  "restrictions",
  "ci",
  "pull",
];
const models = [
  "boundaries",
  "holders",
  ...launchModels,
  "review",
  "relations",
];
const leanOnly = process.argv.length === 3 && process.argv[2] === "--lean";
const args = leanOnly ? [] : process.argv.slice(2);
if (args.length === 1 && args[0] === "--list") {
  console.log(models.join("\n"));
  process.exit(0);
}
for (const name of args)
  assert.ok(
    models.includes(name),
    `Unknown model ${name}. Choose from ${models.join(", ")}`,
  );
const enabled = (name: string) => !args.length || args.includes(name);
if (!leanOnly && enabled("relations")) {
  const workers = 4;
  const execute = promisify(execFile);
  const counts = await Promise.all(
    Array.from({ length: workers }, async (_, shard) => {
      const result = await execute(process.execPath, [
        "proofs/relations.ts",
        String(shard),
        String(workers),
      ]);
      return Number(result.stdout);
    }),
  );
  const total = counts.reduce((a, b) => a + b, 0);
  assert.equal(total, 345600);
  console.log(
    "relations:",
    total,
    "transitions agree with independent dependency traversal, live and replayed",
  );
}
const lean = "+leanprover/lean4:v4.37.1";
if (enabled("boundaries") || enabled("holders")) {
  execFileSync("lean", [lean, "proofs/Boundaries.lean"], { stdio: "inherit" });
}
const selected = launchModels.filter(enabled);
const tables = new Map<string, string[]>();
if (selected.length) {
  const output = execFileSync(
    "lean",
    [lean, "--run", "proofs/Launch.lean", ...selected],
    { encoding: "utf8" },
  );
  for (const section of output.trim().split(/\n(?=\[)/)) {
    const [header, ...rows] = section.split("\n");
    assert.ok(!tables.has(header), `Duplicate table ${header}`);
    tables.set(header, rows);
  }
}
const table = (name: string, size: number) => {
  const rows = tables.get(`[${name}]`);
  assert.ok(rows, `Missing table ${name}`);
  assert.equal(rows.length, size, name);
  tables.delete(`[${name}]`);
  return rows;
};

if (enabled("verification")) {
  assert.deepEqual(
    Array.from({ length: 32 }, (_, mask) =>
      String(
        checks.passedCheckFor(
          {
            isolated: !!(mask & 16),
            joined: !!(mask & 1),
            outcome: mask & 2 ? "passed" : "failed",
            exit_code: mask & 4 ? 0 : 1,
            tree: mask & 8 ? "current" : "other",
          },
          "current",
        ),
      ),
    ),
    table("projectCheck", 32),
  );
  const { auditOutcome } =
    await import("../skills/implement/scripts/verification/audit.ts");
  assert.deepEqual(
    Array.from({ length: 16 }, (_, mask) =>
      auditOutcome(!!(mask & 1), !!(mask & 2), !!(mask & 4), !!(mask & 8)),
    ),
    table("audit", 16),
  );
  for (let mask = 0; mask < 64; mask++) {
    const inputs = [
      !!(mask & 1),
      !!(mask & 2),
      !!(mask & 4),
      !!(mask & 8),
      !!(mask & 16),
      !!(mask & 32),
    ] as const;
    const [fresh, covered, executed, passed, confirmed, defect] = inputs;
    const outcome = auditOutcome(
      !fresh || !covered || !executed,
      defect,
      !confirmed,
      !passed,
    );
    assert.equal(
      outcome === "review",
      canJoin(...inputs),
      `TLA-ts joined mask=${mask}`,
    );
  }
  const { missingReply, matchingWork, joinDecision, rejectedTestPaths } =
    await import("../skills/implement/scripts/verification/independent.ts");
  assert.deepEqual(
    Array.from(
      { length: 4 },
      (_, mask) => missingReply(!!(mask & 1), !!(mask & 2)) ?? "received",
    ),
    table("missingReply", 4),
  );
  assert.deepEqual(
    Array.from({ length: 16 }, (_, mask) =>
      String(
        matchingWork(!!(mask & 1), !!(mask & 2), !!(mask & 4), !!(mask & 8)),
      ),
    ),
    table("matchingWork", 16),
  );
  const decisions = Array.from({ length: 16 }, (_, mask) =>
    rejectedTestPaths(mask & 2 ? ["case.test.ts"] : ["case.test.ts", "code.ts"])
      ? "reject"
      : joinDecision(!!(mask & 1), !!(mask & 4), !!(mask & 8)),
  );
  assert.deepEqual(decisions, table("verification", 16));
  console.log(
    "verification: 16 handoff, 4 replies, 16 audit, 64 execution, 32 project check and 16 join decisions agree with Lean",
  );
}

const launch = {
  issue: 1,
  branch: "b",
  base: "base",
  base_branch: "main",
  repository: "a/b",
  issue_digest: "d",
};
if (enabled("check")) {
  const { nextOf } = await import("../skills/implement/scripts/workflow.ts");
  const blocked = (
    checks: unknown,
    check_required: boolean,
    running: boolean,
  ) => {
    const next = nextOf(
      ".",
      {
        gate: { root: ".", dir: "." },
        launchPath: "launch.json",
        launch: { ...launch, check_required },
        stored: { checks },
      },
      running ? "run" : "inspect",
    );
    if (next.kind === "stop") assert.equal(next.reason, "check-unverified");
    else assert.deepEqual(next, { kind: "call", action: "implement" });
    return next.kind === "stop";
  };
  const rows = table("check", 216);
  const trees = ["", "a", "b"];
  for (const target of trees)
    for (const tree of trees) {
      for (const outcome of ["passed", "failed", "unknown"])
        for (const exit_code of [undefined, 0, 1, -1])
          for (const isolated of [false, true]) {
            const last = { tree, outcome, exit_code, isolated };
            const expected = rows.shift();
            for (const prior of [
              [],
              [
                {
                  tree: target,
                  outcome: "passed",
                  exit_code: 0,
                  isolated: true,
                },
              ],
              [{ outcome: "failed" }],
            ]) {
              const stored = { checks: [...prior, last] };
              const failure = checks.failedCheckOf(stored);
              const passed = checks.passedCheckFor(
                state.lastOf(stored, "checks"),
                target,
              );
              for (const required of [false, true])
                for (const running of [false, true]) {
                  const stop = blocked(stored.checks, required, running);
                  assert.equal(
                    `${!!failure} ${passed} ${stop}`,
                    expected,
                    JSON.stringify({ target, stored, required, running }),
                  );
                }
              if (failure) assert.equal(failure, last);
            }
          }
    }
  assert.equal(rows.length, 0);
  for (const value of [null, {}, "failed", [null], [{}], [{ outcome: 1 }]])
    assert.ok(blocked(value, false, true));
  for (const value of [undefined, []]) assert.ok(!blocked(value, false, true));
  console.log("check: 648 histories × 4 modes agree with Lean");
}
const properties = [
  "convergence",
  "budget",
  "review",
  "session",
  "check",
  "usage",
  "capture",
].filter(enabled);
if (properties.length) {
  const filter = args.length ? ["-t", `^(${properties.join("|")}) / `] : [];
  execFileSync(
    process.execPath,
    [
      "test",
      "--timeout",
      "60000",
      ...filter,
      "./skills/implement/tests/launch/invariants.test.ts",
    ],
    {
      stdio: "inherit",
      env: {
        ...process.env,
        TACK_PROOFS: "1",
        TACK_REVIEW_ORDER: enabled("convergence")
          ? table("review-order", 781).join(",")
          : undefined,
        TACK_CONVERGENCE: enabled("convergence")
          ? table("convergence", 4096).join(",")
          : undefined,
        TACK_BUDGET: enabled("budget")
          ? table("budget", 968).join(",")
          : undefined,
        TACK_PHASES: enabled("session")
          ? table("session", 4).join(",")
          : undefined,
        TACK_USAGE: enabled("usage") ? table("usage", 64).join(",") : undefined,
      },
    },
  );
}

const primary = 2 ** 16;
const execute = {
  decision: "execute",
  script: "capture.ts",
  digest: null,
} as const;
const shot = { output: "media", script: "capture.ts", files: [] };
const plans = [
  { decision: "not_required" },
  { decision: "reused", n: 1, ...shot },
  { decision: "reused", n: 2, ...shot },
  execute,
  { ...execute, invalid: "damaged" },
  execute,
  { decision: "not_required" },
] satisfies ReturnType<typeof capture.captureStateOf>[];
let mask = 0;
const bit = (i: number) => (mask & (1 << i)) !== 0;
const dir = createTempDir("launch-evidence-", tmpdir());
try {
  if (enabled("holders")) {
    const pids = fc.uniqueArray(
      fc.integer({ min: 2, max: 99999 }).filter((pid) => pid !== process.pid),
      { minLength: 2, maxLength: 12 },
    );
    await fc.assert(
      fc.property(pids, (ids) => {
        const root = mkdtempSync(join(dir, "order-"));
        const records = join(root, "launch-holders");
        mkdirSync(records);
        for (const id of ids)
          writeFileSync(join(records, `${id}.json`), "invalid");
        const stop = hold(root, "review", root);
        assert.ok("reason" in stop && stop.reason === "holder-unreadable");
        assert.equal(
          stop.holder?.file,
          join(records, `${Math.min(...ids)}.json`),
        );
      }),
      { seed: 42, numRuns: 100 },
    );
    console.log("hold: 100 unreadable record sets agree with numeric priority");
  }
  if (enabled("capture")) {
    const reuse = table("reuse", 512);
    const output = join(dir, "media-test");
    const name = "test.png";
    const bytes = Buffer.from("89504e470d0a1a0a0000000000", "hex");
    const sha = (data: Buffer | string) =>
      createHash("sha256").update(data).digest("hex");
    const review = join(output, "review");
    mkdirSync(review, { recursive: true });
    writeFileSync(join(review, name), bytes);
    writeFileSync(join(dir, "capture.ts"), "script");
    for (mask = 0; mask < reuse.length; mask++) {
      const shot = {
        tree: bit(2) ? "tree" : "old",
        script_digest: bit(3) ? sha("script") : "old",
        issue_digest: bit(4) ? "d" : "old",
        outcome: bit(5) ? "passed" : "failed",
        n: bit(6) ? 1 : undefined,
        exit_code: bit(7) ? 0 : 1,
        output,
        files: [
          { name, size: bytes.length, sha256: bit(8) ? sha(bytes) : "old" },
        ],
      };
      const stored = { captures: bit(1) ? [shot] : [] };
      const prepared = {
        gate: { root: dir, dir },
        launchPath: "",
        launch: { ...launch, capture_required: bit(0) },
        stored,
      };
      const plan = capture.captureStateOf(prepared, "tree");
      assert.equal(
        plan.decision === "not_required",
        !bit(0),
        `required mask=${mask}`,
      );
      assert.equal(
        capture.failedCaptureOf(prepared, "tree") !== null,
        bit(0) && bit(1) && bit(2) && bit(3) && bit(4) && !bit(5) && bit(6),
        `recovery mask=${mask}`,
      );
      const reused = plan.decision === "reused";
      assert.equal(String(reused), reuse[mask], `reuse mask=${mask}`);
      if (bit(0) && bit(1) && bit(5) && bit(6) && bit(7)) {
        assert.equal(
          reused,
          canReuse(bit(2), bit(3), bit(4), bit(8)),
          `TLA-ts reuse mask=${mask}`,
        );
      }
    }
    console.log(
      `captureStateOf: ${reuse.length} reuse decisions agree with Lean`,
    );
  }
  if (enabled("stack") || enabled("restrictions")) {
    const cwd = join(dir, "history");
    mkdirSync(cwd);
    for (const key of Object.keys(process.env))
      if (key.startsWith("GIT_")) delete process.env[key];
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    const git = (...args: string[]) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=proof",
          "-c",
          "user.email=proof@example.invalid",
          ...args,
        ],
        { cwd, encoding: "utf8" },
      ).trim();
    git("init", "-q");
    if (enabled("restrictions")) {
      const restrictions = table("restrictions", 64);
      const gateDir = git(
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "agent-gate",
      );
      mkdirSync(gateDir);
      const values = [undefined, false, true, "true"];
      for (const no_publish of values)
        for (const check_required of values)
          for (const capture_required of values) {
            const record = {
              ...launch,
              issue_digest: "a".repeat(64),
              no_publish,
              check_required,
              capture_required,
            };
            writeFileSync(join(gateDir, "launch.json"), JSON.stringify(record));
            const parsed = state.preparedAt(cwd)?.launch;
            const actual = parsed
              ? [
                  parsed.no_publish,
                  parsed.check_required,
                  parsed.capture_required,
                ]
                  .map((v) => (v ? "1" : "0"))
                  .join("")
              : "invalid";
            assert.equal(actual, restrictions.shift(), JSON.stringify(record));
          }
      assert.equal(restrictions.length, 0);
      console.log("preparedAt: 64 restriction combinations agree with Lean");
    }
    if (enabled("stack")) {
      const heads = table("stack", 14);
      const tree = git("write-tree");
      const commits: string[] = [];
      for (const parents of [[], [0], [1], [0], [1, 3], [2], [3, 1]]) {
        commits.push(
          git(
            "commit-tree",
            tree,
            ...parents.flatMap((i) => ["-p", commits[i]]),
            "-m",
            String(commits.length),
          ),
        );
      }
      const actual = [];
      for (const publication of [undefined, { commit: commits[1] }]) {
        for (const commit of commits) {
          git("update-ref", "HEAD", commit);
          const result = commitsModule.worktreeStateOf(
            cwd,
            { publication },
            { ...launch, base: commits[0] },
          );
          if (result.done) assert.equal(result.head, commit);
          else assert.equal(result.unreadable, false);
          actual.push(
            result.done
              ? "done"
              : result.restackOnto
                ? `restack ${commits.indexOf(result.restackOnto)}`
                : "uncommitted",
          );
        }
      }
      assert.deepEqual(actual, heads);
      console.log(
        `worktreeStateOf: ${heads.length} Git commit decisions agree with Lean`,
      );
    }
  }
} finally {
  removeTempDir(dir);
}

if (enabled("resume") || enabled("capture")) {
  const resume = enabled("resume") ? table("resume", primary) : [];
  const route = enabled("capture") ? table("route", plans.length * 128) : [];
  const mediaCase = () => mask >= primary;
  const reviewedMedia = () => mediaCase() && mask >= primary + 128;
  await mock.module("../skills/_lib/gate.ts", () => ({
    ...gate,
    treeHash: () => "tree",
  }));
  const joined = verificationModule.passedIntegration;
  const agreed = verifiedAgreement(launch.base, launch.issue_digest);
  await mock.module(
    "../skills/implement/scripts/verification/independent.ts",
    () => ({
      ...verificationModule,
      passedIntegration: (
        stored: Record<string, unknown>,
        session: unknown,
        tree: string | null,
      ) =>
        stored.verification === agreed.verification ||
        joined(stored, session, tree),
    }),
  );
  await mock.module("../skills/implement/scripts/launch/commit.ts", () => ({
    ...commitsModule,
    worktreeStateOf: () => ({
      done: !mediaCase() || bit(4),
      unreadable: bit(5),
      head: "head",
    }),
  }));
  await mock.module("../skills/implement/scripts/launch/issue.ts", () => ({
    ...issue,
    agreedIssueOf: () =>
      mediaCase() || bit(11)
        ? { found: { title: "title", body: "body" } }
        : { reason: "requirements-changed" },
  }));
  await mock.module("../skills/_lib/repository.ts", () => ({
    ...repository,
    checkDetailsOf: () => ({
      command: !mediaCase() && bit(6) ? ["check"] : null,
    }),
  }));
  await mock.module("../skills/implement/scripts/capture/capture.ts", () => ({
    ...capture,
    captureStateOf: ({ stored }: state.Prepared) =>
      plans[
        mediaCase()
          ? (mask - primary) >> 7
          : stored.verification !== agreed.verification || bit(10)
            ? 0
            : 3
      ],
  }));
  const { nextOf } = await import("../skills/implement/scripts/workflow.ts");
  const verify = (stored: Record<string, unknown>, running: boolean) => {
    const next = nextOf(
      ".",
      {
        gate: { root: ".", dir: "." },
        launchPath: "launch.json",
        launch: { ...launch, check_required: !mediaCase() && bit(12) },
        stored: { ...agreed, ...stored },
      },
      running ? "run" : "inspect",
    );
    const result =
      next.kind === "call"
        ? next.action
        : mediaCase() && next.kind === "stop"
          ? next.reason
          : next.kind;
    assert.equal(
      result,
      mediaCase() ? route[mask - primary] : resume[mask],
      `mask=${mask}`,
    );
  };
  const joins = enabled("resume") ? table("resumeJoin", 1024) : [];
  const archive = createTempDir("launch-join-");
  try {
    mkdirSync(join(archive, ".git"));
    for (mask = 0; mask < joins.length; mask++) {
      const history = bit(4)
        ? agreed.verification.history
        : { original: agreed.verification.history.original };
      const seal = state.sha256(
        JSON.stringify([launch.base, launch.issue_digest, "body", history]),
      );
      const stored = {
        ...launch,
        agreement_generation: 2,
        implement: {
          session_id: "s",
          at: "now",
          issue_digest: bit(0) ? "d" : "old",
          agreement_generation: 2,
        },
        pending_implementation: bit(7)
          ? { session_id: "s", result: "done" }
          : undefined,
        verification: {
          base: launch.base,
          issue_digest: "d",
          body: "body",
          history,
          seal,
        },
        pending_turn: {
          base: "base",
          issue_digest: bit(1) ? "d" : "old",
          agreement_generation: 2,
          implemented: "s",
          reply: { session_id: "s" },
          round: { action: bit(2) ? "repair" : "continue" },
        },
        integration:
          bit(3) || bit(5)
            ? {
                session: "s",
                base: launch.base,
                dir: archive,
                passed: !bit(3),
                outcome: bit(3) ? "repair" : "review",
                tree: bit(8) ? "tree" : "old",
                seal: bit(9) ? seal : "old",
                generation: bit(6) ? 2 : 0,
                comparison: "auditor",
                defects: bit(3) ? ["defect"] : undefined,
                files: [
                  {
                    path: "file.test.ts",
                    code: 0,
                    cases: [{ name: "example", failed: false, skipped: false }],
                  },
                ],
                conditions: [
                  {
                    id: 0,
                    verdict: "test",
                    caseIds: [0],
                    evidence: "measured",
                  },
                ],
                required: ["file.test.ts"],
                conditionCount: 1,
                changes: [],
                changeCount: 0,
                failures: [],
                evidence: bit(5) ? "checked" : undefined,
              }
            : undefined,
      };
      if (stored.integration)
        writeFileSync(
          join(archive, ".git", "integration.json"),
          JSON.stringify(stored.integration),
        );
      const next = nextOf(
        ".",
        {
          gate: { root: ".", dir: "." },
          launchPath: "launch.json",
          launch,
          stored,
        },
        "inspect",
      );
      assert.equal(
        next.kind === "call" && next.action,
        joins[mask],
        `resumeJoin mask=${mask}`,
      );
    }
  } finally {
    removeTempDir(archive);
  }
  if (enabled("resume")) {
    execFileSync(
      process.execPath,
      [
        "test",
        "-t",
        "^resume after interrupted audit reuses the frozen draft$",
        "./skills/implement/tests/verification/parallel/failures.test.ts",
      ],
      { stdio: "inherit" },
    );
  }
  const { appendReview, tracked, restoreReviews } =
    await import("../skills/implement/scripts/review/decisions.ts");
  const { savedReviews } =
    await import("../skills/implement/tests/review/fixtures/replay.ts");
  const { finding, initialPanel, required } =
    await import("../skills/implement/tests/review/fixtures/evidence.ts");
  const { emptyProof } =
    await import("../skills/implement/tests/review/fixtures/panel.ts");
  const key = "1-self-1";
  const cache = new Map<string, Record<string, unknown>>();
  function history(
    open: boolean,
    current: boolean,
    stalled: boolean,
    agreement_generation?: number,
    issue_digest = "d",
  ) {
    const verdict = mediaCase()
      ? open
        ? "rejected"
        : "accepted"
      : bit(14)
        ? bit(0)
          ? null
          : undefined
        : bit(0)
          ? "accepted"
          : "rejected";
    return cache.getOrInsertComputed(
      [
        open,
        current,
        stalled,
        agreement_generation,
        issue_digest,
        reviewedMedia(),
        String(verdict),
      ].join("/"),
      () => {
        const reviews: Record<string, unknown>[] = [];
        const check = {
          current: null,
          base: null,
          treatment: "quoted" as const,
          quote_valid: true,
        };
        const report = {
          key,
          side: "self" as const,
          origin: "new" as const,
          finding: { ...finding, proof: emptyProof },
          check,
        };
        for (let round = 1; round <= (stalled ? 3 : 1); round++) {
          const previous =
            open && round > 1
              ? [{ key, state: "open", reason: "unresolved" }]
              : [];
          const independent = { findings: [], treatments: [], previous };
          const source = {
            round,
            tree: current ? "tree" : "old",
            issue_digest,
            agreement_generation,
            ...(reviewedMedia() ? { capture: 1 } : {}),
            independent,
            self:
              open && round === 1
                ? { findings: [report.finding], treatments: [check], previous }
                : independent,
          };
          const panel = open
            ? initialPanel(
                [
                  round === 1
                    ? report
                    : { ...tracked(reviews.at(-1)!, issue_digest)[0], check },
                ],
                [required],
              )
            : undefined;
          const { saved, problem } = appendReview(
            ".",
            { ...agreed, reviews },
            source,
            panel,
          );
          assert.equal(problem, null);
          reviews.push(saved);
        }
        const stored = savedReviews({ reviews });
        restoreReviews(stored);
        stored.reviews.at(-1).verdict = verdict;
        return stored;
      },
    );
  }
  for (mask = 0; mask < resume.length; mask++) {
    const implement = {
      session_id: "s",
      at: bit(1) ? "now" : undefined,
      issue_digest: bit(2) ? "d" : "old",
    };
    const check = {
      isolated: true,
      timed_out: bit(15),
      outcome: bit(3) ? "failed" : "passed",
      action: bit(5) ? "continue" : "implement",
      tree: bit(13) ? "tree" : "old",
      exit_code: bit(3) ? 1 : 0,
    };
    const reviews = history(bit(8), bit(7), bit(9));
    const repairs =
      bit(9) && bit(8)
        ? [1, 2].map((review_round) => ({ review_round, targets: [key] }))
        : [];
    verify({ implement, checks: [check], ...reviews, repairs }, bit(4));
    verify(
      {
        agreement_generation: 2,
        implement: {
          ...implement,
          issue_digest: "d",
          agreement_generation: bit(2) ? 2 : 0,
        },
        checks: [check],
        ...history(bit(8), bit(7), bit(9), 2),
        repairs,
      },
      bit(4),
    );
  }
  for (mask = primary; mask < primary + route.length; mask++) {
    const stored = {
      implement: { session_id: "s", at: "now", issue_digest: "d" },
      ...history(bit(2), bit(0), false, undefined, bit(1) ? "d" : "old"),
      repairs: bit(2) ? [{ review_round: 1, targets: [key] }] : [],
      continues: [{ done: false, tree: bit(6) ? "tree" : "old" }],
    };
    verify(stored, bit(3));
    verify(
      {
        ...stored,
        agreement_generation: 2,
        implement: { ...stored.implement, agreement_generation: 2 },
        ...history(bit(2), bit(0), false, bit(1) ? 2 : 0),
      },
      bit(3),
    );
  }
  console.log(
    `nextOf: ${2 * (resume.length + route.length) + joins.length} transitions agree with Lean`,
  );
}
if (enabled("ci")) {
  const { checksOf } =
    await import("../skills/implement/scripts/publish/checks.ts");
  const ci = table("ci", 432);
  const buckets = ["pass", "pending", "fail", "cancel", "skipping", "unknown"];
  for (const a of buckets)
    for (const b of buckets)
      for (const c of buckets) {
        const stdout = JSON.stringify(
          [a, b, c].map((bucket) => ({ name: bucket, bucket })),
        );
        for (const status of [1, 0]) {
          const result = checksOf({ stdout, stderr: "", status });
          assert.equal(
            Array.isArray(result) ? "pass" : result.reason,
            ci.shift(),
            `${stdout} exit ${status}`,
          );
        }
      }
  assert.equal(ci.length, 0);
  console.log("checksOf: 432 CI results agree with Lean");
}
if (enabled("pull")) {
  const { pullDifferences } =
    await import("../skills/implement/scripts/publish/pulls.ts");
  const observations = table("pull", 16);
  for (mask = 0; mask < 16; mask++) {
    const pull = {
      number: bit(0) ? 9 : 10,
      html_url: bit(1) ? "https://github.com/owner/repo/pull/9" : "other",
      state: bit(2) ? "open" : "closed",
      base: { repo: { full_name: bit(3) ? "owner/repo" : "other/repo" } },
    };
    assert.equal(
      String(!pullDifferences(pull, "owner/repo", 9).length),
      observations[mask],
      JSON.stringify(pull),
    );
  }
  console.log("pullDifferences: 16 PR observations agree with Lean");
}
assert.deepEqual([...tables.keys()], []);
