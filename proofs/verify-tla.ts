import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
// @ts-expect-error Bun provides the test module at runtime.
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../skills/_lib/gate_record.ts";
import { createTempDir, removeTempDir } from "../skills/_lib/sweep-temp-dirs.ts";
import * as capture from "../skills/implement/scripts/capture.ts";
import * as checks from "../skills/implement/scripts/check.ts";
import * as state from "../skills/implement/scripts/launch-state.ts";
import { joinedOutcome } from "../skills/implement/scripts/integration.ts";
import { reviewRoute } from "../skills/implement/scripts/decisions.ts";
import { recordUsage, usageOf } from "../skills/implement/scripts/usage.ts";
import { verificationDecision } from "../skills/implement/scripts/verification.ts";
import { decision, stepStop, canJoin, canAccept, canReuse, increment, separate } from "./tla/rules.ts";

// The CLI writes counterexamples beside the model. Run a copy and keep the trace in the log.
const dir = createTempDir("tack-tla-");
try {
  const models = join(dir, "tla");
  cpSync(join(import.meta.dirname, "tla"), models, { recursive: true });
  const files = readdirSync(models).filter(name => name.endsWith(".tla.ts")).sort();
  assert.ok(files.length > 0);
  for (const model of files) {
    const path = join(models, model);
    execFileSync("tla", [path], { cwd: dir, stdio: "inherit", timeout: 120_000 });
  }
  // Exercise the real capture reader before the isolated nextOf mocks below.
  const output = join(dir, "media-test");
  mkdirSync(output);
  const bytes = Buffer.from("89504e470d0a1a0a0000000000", "hex");
  writeFileSync(join(output, "shot.png"), bytes);
  writeFileSync(join(dir, "capture.ts"), "script");
  const launch = { issue: 1, branch: "b", base: "base", base_branch: "main", repository: "a/b", issue_digest: "d", capture_required: true };
  for (let mask = 0; mask < 16; mask++) {
    const [a, b, c, d] = [1, 2, 4, 8].map(bit => (mask & bit) !== 0);
    for (const confirmed of [false, true]) {
      for (const defect of [false, true]) {
        assert.equal(joinedOutcome(a, b, c, d, confirmed, defect) === "review", canJoin(a, b, c, d, confirmed, defect));
      }
    }
    for (const changed of [false, true]) {
      assert.equal(reviewRoute(a, b, c, changed, d) === "accept", canAccept(a, b, c, d));
    }
    if (c) assert.notEqual(verificationDecision(a, b, c, d), "reconsider");
    const shot = {
      n: 1, output, outcome: "passed", exit_code: 0, tree: a ? "tree" : "old",
      script_digest: b ? state.sha256("script") : "old", issue_digest: c ? "d" : "old",
      files: [{ name: "shot.png", size: bytes.length, sha256: d ? state.sha256(bytes) : "old" }],
    };
    const plan = capture.captureStateOf({ gate: { root: dir, dir }, launchPath: "", launch, stored: { captures: [shot] } }, "tree");
    assert.equal(plan.decision === "reused", canReuse(a, b, c, d), `capture mask=${mask}`);
  }
  for (let first = 0; first <= 2; first++) for (let second = 0; second <= 2; second++) {
    const root = join(dir, `usage-${first}-${second}`);
    mkdirSync(root);
    for (const output_tokens of [first, second]) for (const session_id of ["a", "b"]) {
      recordUsage(root, { action: "review", round: 1 }, "codex", { session_id, output_tokens, duration_ms: 1, cost_usd: null });
    }
    assert.equal(usageOf(root).review_output_tokens, 2 * (first + increment(first, second)));
  }
} finally {
  removeTempDir(dir);
}

let agreed = false;
let command = false;
mock.module("../skills/_lib/gate_record.ts", () => ({ ...gate, treeHash: () => "tree" }));
mock.module("../skills/implement/scripts/launch-state.ts", () => ({
  ...state, worktreeStateOf: () => ({ done: true, tree: "tree", head: "head" }),
  agreedIssueOf: () => agreed ? { found: { title: "title", body: "body" } } : { reason: "requirements-changed" },
}));
mock.module("../skills/implement/scripts/check.ts", () => ({ ...checks, checkCommandOf: () => command ? ["check"] : null }));
mock.module("../skills/implement/scripts/capture.ts", () => ({ ...capture, captureStateOf: () => ({ decision: "not_required" }) }));
const { boundedNext, nextOf, separateReviewer } = await import("../skills/implement/scripts/rounds.ts");

for (const id of [undefined, "", "worker", "self", "independent"]) {
  assert.equal(separateReviewer(id, "worker", "self"), separate(!!id, id === "worker", id === "self"));
}

for (let count = 0; count <= 20; count++) {
  for (const action of ["review", "repair"] as const) {
    const steps = Array.from({ length: count }, () => ({ action: "review" }));
    const next = boundedNext({ kind: "call", action }, steps, ".");
    const reason = stepStop(count, count > 0 && action === "review");
    if (reason === null) assert.deepEqual(next, { kind: "call", action });
    else assert.equal(next.kind === "stop" && next.reason, reason, JSON.stringify({ count, action }));
  }
}

for (let mask = 0; mask < 128; mask++) {
  const bit = (n: number) => (mask & (1 << n)) !== 0;
  const failed = bit(0), running = bit(1), retried = bit(2), required = bit(5), current = bit(6);
  command = bit(3);
  agreed = bit(4);
  const launch = { issue: 1, branch: "b", base: "base", base_branch: "main", repository: "a/b", issue_digest: "d", check_required: required };
  const stored = {
    implement: { session_id: "s", at: "now", issue_digest: "d" },
    checks: [{ outcome: failed ? "failed" : "passed", action: retried ? "continue" : "implement", tree: current ? "tree" : "old", exit_code: failed ? 1 : 0 }],
    reviews: [{ round: 1, self: { previous: [], session_id: "self" }, independent: { previous: [], session_id: "independent" }, required: [], verdict: "accepted", tree: "tree", issue_digest: "d" }],
  };
  const prepared = { gate: { root: ".", dir: "." }, launchPath: "launch.json", launch, stored };
  const next = nextOf(".", prepared, running);
  assert.equal(next.kind === "call" ? next.action : next.kind, decision(failed, running, retried, command, agreed, required, current),
    JSON.stringify({ failed, running, retried, command, agreed, required, current }));
  if (next.kind === "done") {
    for (const id of ["s", "self"]) {
      stored.reviews[0].independent.session_id = id;
      assert.deepEqual(nextOf(".", prepared, running), { kind: "call", action: "review" });
    }
  }
}
console.log("boundedNext and nextOf agree with the TLA-ts models (42 + 128 cases)");
