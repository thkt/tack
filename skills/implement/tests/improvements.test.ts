import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { approved, candidates, trialProblem } from "../scripts/improvements.ts";
import { prepareFollowUp } from "../scripts/follow-up.ts";
import { nextOf } from "../scripts/rounds.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import { assertStopped, decideFinding, NEGATIVE_INPUT, QUOTED, rewriteLaunch, assertSucceeded, CLEAN, fakeClaude, fakeReviewer, FINDING, git, launchFile, proofImplemented, repair, reviewOut, runLaunch, SESSION_REPLY, shaped, useLaunchFixture, worktreeOf } from "./_launch-fixture.ts";
import { emptyProof } from "./_panel.ts";

useLaunchFixture();

const finding = { ...FINDING, quote: "", proof: emptyProof };
const vote = { missing: [], improvement: { kind: "design", basis: "redundant type annotation", preserve: "double returns a number" } };
const assessment = { keep: true, behavior: "same numeric result", reduction: "one fewer annotation", gaps: [], performance: false };
const output = { findings: [], verified: "checked inferred type", assessment };

function scenario(others: Record<string, unknown>[] = []) {
  const f = proofImplemented();
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [finding, ...others]) } });
  writeFileSync(join(f.logs, "assessment.json"), JSON.stringify({ initial: { self: vote, independent: vote } }));
  reviewOut(f);
  return f;
}

for (const separate of [false, true]) for (const keep of [false, true]) test("isolated amended repair, both votes required, no repeat: " + keep + "/" + separate, () => {
  const f = scenario();
  const root = worktreeOf(f);
  const next = () => nextOf(root, preparedAt(root));
  assert.deepEqual(next(), { kind: "call", action: "repair" });
  const original = readFileSync(join(root, "calc.ts"), "utf8");
  const before = git(root, "rev-parse", "HEAD^{tree}");
  const improved = original.replace("): number", ")");
  fakeClaude(f, `case "$*" in
    *--fork-session*) echo '${JSON.stringify({ session_id: "mine", structured_output: output })}' ;;
    *--json-schema*) echo '${JSON.stringify({ session_id: "other", structured_output: { ...output, assessment: { ...assessment, keep } } })}' ;;
    *) printf '%s' '${improved}' > calc.ts
       git commit -qam trial --amend
       ${SESSION_REPLY} ;;
  esac`);
  const reviewed = JSON.parse(launchFile(f));
  const keys = candidates(reviewed, reviewed.reviews[0]).map(t => t.key).join(",");
  assertSucceeded(repair(f, {}, separate ? { TACK_SEPARATE: keys } : {}));
  const stored = JSON.parse(launchFile(f));
  const entry = stored.repairs[0];
  assert.equal(entry.trial.before, before);
  assert.equal(entry.trial.decision, keep ? separate ? "separate" : "keep" : "skip", JSON.stringify(entry.trial));
  assert.equal(readFileSync(join(root, "calc.ts"), "utf8"), keep && !separate ? improved : original);
  assert.deepEqual(next(), { kind: "call", action: "review" });
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self", [finding]) } });
  reviewOut(f);
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  const prepare = () => prepareFollowUp(root, {
    kind: "design", repository: stored.repository, source: stored.issue, trigger: "numeric input", impact: "redundant annotation",
    scope: "calc.ts", evidence: "same result", benefit: "independent rollback", round: entry.review_round,
    base: git(root, "rev-parse", "HEAD"), tree: entry.trial.after,
  });
  if (separate && keep) assert.equal(prepare().permission, "issue+draft");
  else assert.throws(prepare);
  assert.equal(trialProblem(stored), null);
  entry.trial.decision = "tampered";
  assert.equal(trialProblem(stored)?.reason, "review-inconsistent");
});

test("performance needs distinct results under the same conditions", () => {
  assert.equal(approved(output, true), false);
  const measured = { ...assessment, conditions: "same machine and input", before: "10ms", after: "5ms" };
  assert.equal(approved({ ...output, assessment: measured }, true), true);
  assert.equal(approved({ ...output, assessment: { ...measured, gaps: ["compatibility"] } }, false), false);
});

test("no optional work for pending, waived, missing evidence or out of scope", () => {
  const stored = JSON.parse(launchFile(scenario()));
  const current = stored.reviews[0];
  assert.equal(candidates(stored, current).length, 1);
  assert.deepEqual(candidates(stored, { ...current, verdict: "rejected", pending: [{ key: "p" }] }), []);
  const evidence = current.evidence[0];
  evidence.inherited = { key: "old", round: 1 };
  assert.deepEqual(candidates(stored, current), []);
  delete evidence.inherited;
  const stage = current.panel.stages[0];
  stage.votes.independent[0].missing = ["trigger"];
  assert.deepEqual(candidates(stored, current), []);
  stage.votes.independent[0].missing = [];
  stage.cases[0].finding.location = "calc.ts:900";
  assert.deepEqual(candidates(stored, current), []);
});

test("pending plus optional waits for the human and refreshes before repair", () => {
  const f = scenario([{ ...finding, ...NEGATIVE_INPUT }]);
  assertStopped(repair(f), "review-pending");
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(JSON.parse(launchFile(f)).repairs, undefined);
  assertSucceeded(decideFinding(f, "1-self-2", "waive", "negative input is excluded"));
  const root = worktreeOf(f);
  assert.deepEqual(nextOf(root, preparedAt(root)), { kind: "call", action: "review" });
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
});

test("mandatory work precedes the trial, unrelated changes cannot resolve it", () => {
  const f = scenario([{ ...FINDING, ...QUOTED, problem: "missing docs" }]);
  const root = worktreeOf(f);
  fakeClaude(f, "echo mandatory > b.ts\n" + SESSION_REPLY);
  assertSucceeded(repair(f));
  assert.deepEqual(JSON.parse(launchFile(f)).repairs[0].targets, ["1-self-2"]);
  const before = git(root, "rev-parse", "HEAD^{tree}");
  const fixed = [{ key: "1-self-2", state: "fixed", reason: "documented" }];
  const reviewer = (name: string, findings: object[]) => ({ reply: { session_id: name, structured_output: { findings, verified: "checked", previous: fixed } } });
  fakeReviewer(f, { self: reviewer("self", [finding]), independent: reviewer("other", []) });
  reviewOut(f);
  fakeClaude(f, "echo unrelated > b.ts\n" + SESSION_REPLY);
  assertSucceeded(repair(f));
  const trial = JSON.parse(launchFile(f)).repairs[1].trial;
  assert.equal(trial.before, before);
  assert.equal(trial.decision, "skip");
  assert.equal(readFileSync(join(root, "b.ts"), "utf8"), "mandatory\n");
});

test("a concurrent edit stops transfer and resume uses the sealed decision", () => {
  const f = scenario();
  const root = worktreeOf(f);
  const other = join(root, "b.ts");
  const original = readFileSync(other, "utf8");
  fakeClaude(f, `echo concurrent > "${other}"\necho unrelated > b.ts\n` + SESSION_REPLY);
  assertStopped(repair(f), "review-stale");
  assert.equal(readFileSync(other, "utf8"), "concurrent\n");
  const pending = JSON.parse(launchFile(f));
  assert.equal(pending.trial.decision, "skip");
  fakeClaude(f, "exit 9");
  writeFileSync(other, original);
  assertSucceeded(repair(f));
  assert.deepEqual(JSON.parse(launchFile(f)).repairs[0].trial, pending.trial);
  rewriteLaunch(f, current => ({ ...current, trial: pending.trial, trial_seal: "bad" }));
  assertStopped(runLaunch(f), "review-inconsistent");
});
