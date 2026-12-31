import * as repository from "../skills/_lib/repository.ts";
import { verifiedAgreement } from "../skills/implement/tests/fixtures/agreement.ts";
import { runFiles } from "../skills/implement/scripts/pool.ts";
import {
  progressStep,
  totalsAfter,
} from "../skills/implement/scripts/usage.ts";
import { dispatch, charge } from "./tla/rules.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../skills/_lib/gate.ts";
import {
  createTempDir,
  removeTempDir,
} from "../skills/_lib/sweep-temp-dirs.ts";
import * as capture from "../skills/implement/scripts/capture/capture.ts";
import * as verificationModule from "../skills/implement/scripts/verification/independent.ts";
import * as commit from "../skills/implement/scripts/launch/commit.ts";
import * as issue from "../skills/implement/scripts/launch/issue.ts";
import { recordUsage, usageOf } from "../skills/implement/scripts/usage.ts";
import { decision, increment, separate, timeoutRetry } from "./tla/rules.ts";

// The CLI writes counterexamples beside the model. Run a copy and keep the trace in the log.
const dir = createTempDir("tack-tla-");
try {
  const models = join(dir, "tla");
  cpSync(join(import.meta.dirname, "tla"), models, { recursive: true });
  const files = readdirSync(models)
    .filter((name) => name.endsWith(".tla.ts"))
    .sort();
  assert.ok(files.length > 0);
  for (const model of files) {
    const path = join(models, model);
    execFileSync("tla", [path], {
      cwd: dir,
      stdio: "inherit",
      timeout: 120_000,
    });
  }
  for (let first = 0; first <= 2; first++)
    for (let second = 0; second <= 2; second++) {
      const root = join(dir, `usage-${first}-${second}`);
      mkdirSync(root);
      for (const output_tokens of [first, second])
        for (const session_id of ["a", "b"]) {
          recordUsage(root, { action: "review", round: 1 }, "codex", {
            session_id,
            output_tokens,
            duration_ms: 1,
            cost_usd: null,
          });
        }
      assert.equal(
        usageOf(root).review_output_tokens,
        2 * (first + increment(first, second)),
      );
    }
} finally {
  removeTempDir(dir);
}

let committed = false;
let agreed = false;
let command = false;
await mock.module("../skills/_lib/gate.ts", () => ({
  ...gate,
  treeHash: () => "tree",
}));
await mock.module(
  "../skills/implement/scripts/verification/independent.ts",
  () => ({
    ...verificationModule,
    passedIntegration: () => true,
  }),
);
await mock.module("../skills/implement/scripts/launch/commit.ts", () => ({
  ...commit,
  worktreeStateOf: () =>
    committed
      ? { done: true, tree: "tree", head: "head" }
      : { done: false, dirty: true, unreadable: false },
}));
await mock.module("../skills/implement/scripts/launch/issue.ts", () => ({
  ...issue,
  agreedTextOf: () =>
    agreed
      ? { title: "title", body: "body" }
      : { reason: "requirements-changed" },
}));
await mock.module("../skills/_lib/repository.ts", () => ({
  ...repository,
  checkDetailsOf: () => ({ command: command ? ["check"] : null }),
}));
await mock.module("../skills/implement/scripts/capture/capture.ts", () => ({
  ...capture,
  captureStateOf: () => ({ decision: "not_required" }),
}));
const { separateReviewer } =
  await import("../skills/implement/scripts/review/history.ts");
const { nextOf } =
  await import("../skills/implement/scripts/launch/workflow.ts");

for (const id of [undefined, "", "worker", "self", "independent"]) {
  assert.equal(
    separateReviewer(id, "worker", "self"),
    separate(!!id, id === "worker", id === "self"),
  );
}

const { panelContext } =
  await import("../skills/implement/scripts/review/records.ts");
const reviewedSide = (session_id: string) => ({
  previous: [],
  findings: [],
  treatments: [],
  session_id,
});
for (let mask = 0; mask < 512; mask++) {
  const bit = (n: number) => (mask & (1 << n)) !== 0;
  const failed = bit(0),
    running = bit(1),
    retried = bit(2),
    required = bit(5),
    current = bit(6),
    isolated = bit(7);
  committed = bit(8);
  command = bit(3);
  agreed = bit(4);
  const launch = {
    issue: 1,
    branch: "b",
    base: "base",
    base_branch: "main",
    repository: "a/b",
    issue_digest: "d",
    check_required: required,
  };
  const stored = {
    ...verifiedAgreement(launch.base, launch.issue_digest),
    integration: { tree: "tree" },
    implement: { session_id: "s", at: "now", issue_digest: "d" },
    checks: [
      {
        isolated,
        outcome: failed ? "failed" : "passed",
        action: retried ? "continue" : "implement",
        tree: current ? "tree" : "old",
        exit_code: failed ? 1 : 0,
      },
    ],
    reviews: [
      {
        round: 1,
        independent: reviewedSide("independent"),
        required: [],
        rechecks: [],
        verdict: "accepted",
        tree: "tree",
        issue_digest: "d",
      },
    ],
  };
  const seal = () =>
    Object.assign(stored.reviews[0], {
      empty_seal: panelContext(".", stored, stored.reviews[0]),
    });
  seal();
  const prepared = {
    gate: { root: ".", dir: "." },
    launchPath: "launch.json",
    launch,
    stored,
  };
  const next = nextOf(".", prepared, running ? "run" : "inspect");
  assert.equal(
    next.kind === "call" ? next.action : next.kind,
    decision(
      failed,
      running,
      command,
      agreed,
      required,
      current,
      isolated,
      committed,
    ),
    JSON.stringify({
      failed,
      running,
      retried,
      command,
      agreed,
      required,
      current,
      isolated,
      committed,
    }),
  );
  if (failed && running) {
    Object.assign(stored.checks[0], { timed_out: true });
    assert.equal(nextOf(".", prepared, "run").kind, "stop");
    assert.equal(
      nextOf(".", prepared, { retryTree: "tree" }).kind,
      timeoutRetry(current, command, agreed),
    );
  }
  if (next.kind !== "done") continue;
  const expectNewReview = (id: string) => {
    stored.reviews[0].independent.session_id = id;
    seal();
    assert.deepEqual(nextOf(".", prepared, running ? "run" : "inspect"), {
      kind: "call",
      action: "review",
    });
  };
  expectNewReview(stored.implement.session_id);
  Object.assign(stored.reviews[0], { self: reviewedSide("self") });
  expectNewReview("self");
}
console.log(
  "nextOf agrees with the TLA-ts resume model (512 cases and 128 timeout pairs)",
);

for (let mask = 0; mask < 8; mask++) {
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
  const started: number[] = [];
  const done = runFiles(["a", "b", "c"], 2, async (path, index) => {
    started.push(index);
    await gates[index].promise;
    return mask & (1 << index) ? "blocked" : { path };
  });
  let next = 0,
    stopped = false;
  for (let finished = 0; finished < 3; finished++) {
    while (dispatch(stopped, next, next - finished)) next++;
    assert.deepEqual(
      started,
      Array.from({ length: next }, (_, i) => i),
    );
    if (finished === next) break;
    gates[finished].resolve();
    stopped ||= !!(mask & (1 << finished));
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal((await done) === "blocked", stopped);
}
for (const reused of [false, true])
  for (let calls = 0; calls <= 2; calls++) {
    const reported = calls + Number(reused);
    const measured = { cost_usd: calls };
    const step = progressStep(
      "claude",
      "implement",
      { ok: true, cost_usd: reported },
      measured,
    );
    assert.equal(
      totalsAfter({}, step).total_cost_usd,
      charge(reused, reported, calls),
    );
  }
