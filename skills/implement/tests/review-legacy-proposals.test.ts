import assert from "node:assert/strict";
import test from "node:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  effective,
  project,
  sealPanel,
  type Panel,
} from "../scripts/decisions.ts";
import { recordProblem } from "../scripts/review-history.ts";
import type { Assessment } from "../scripts/evidence.ts";
import {
  CLEAN,
  FINDING,
  ISSUE_REPLY,
  NEGATIVE_INPUT,
  QUOTED,
  fakeGh,
  fakeReviewer,
  lastReview,
  launchFile,
  outputOf,
  proofImplemented,
  reviewOut,
  rewriteLaunch,
  run,
  shaped,
  testProof,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const good = testProof(
  "negative.test.ts",
  'test("case", () => expect(double(-1)).toBe(-2));',
);
const other = { ...good, path: "other.test.ts" };
const bad = { ...good, path: "wrong.ts" };
const fault = { path: "calc.ts", before: "n * 2", after: "n * 3" };
const second = { ...fault, after: "n * 4" };
const empty = { path: "", before: "", after: "" };
const proposal = (correction: typeof good) => ({
  correction,
  valid: false,
  priority: "pending",
  support: "none",
  missing: ["expected result"],
  question: "Is this covered?",
});

const valid = [{ correction: other }, { correction: good }];
const invalid = [{ correction: bad }, { correction: good }];
const agreed = [{ correction: good }, { correction: good }];
const withdrawn = { correction: QUOTED.proof, fault: empty };

for (const { name, first, exchange, pending } of [
  { name: "discarded invalid correction", first: invalid, exchange: agreed },
  {
    name: "unresolved invalid correction",
    first: invalid,
    exchange: invalid,
    pending: { pending_corrections: [bad, good] },
  },
  {
    name: "fault on reconsideration",
    first: valid,
    exchange: [{ ...withdrawn, fault }, withdrawn],
    pending: { pending_corrections: [other, good], pending_faults: [fault] },
  },
  {
    name: "withdrawn faults",
    first: [
      { ...withdrawn, fault },
      { ...withdrawn, fault: second },
    ],
    exchange: [withdrawn, withdrawn],
    pending: { pending_faults: [fault, second] },
  },
  { name: "valid corrections", first: valid, exchange: agreed },
])
  test("resume b004716 review with " + name, () => {
    const repair = !pending;
    const f = proofImplemented();
    const root = worktreeOf(f);
    fakeReviewer(f, {
      ...CLEAN,
      self: {
        reply: shaped("self", [{ ...FINDING, ...NEGATIVE_INPUT, ...QUOTED }]),
      },
    });
    const initial = { self: proposal(other), independent: proposal(good) };
    const reconsider = repair
      ? { self: proposal(good), independent: proposal(good) }
      : initial;
    writeFileSync(
      join(f.logs, "assessment.json"),
      JSON.stringify({ initial, reconsider }),
    );
    reviewOut(f);
    const { panel_seal: _, ...record } = lastReview(f);
    const [start, reconsidered] = (record.panel as Panel).stages;
    Object.assign(start.votes.self[0], first[0]);
    Object.assign(start.votes.independent[0], first[1]);
    const { self, independent } = reconsidered.votes;
    Object.assign(self[0], exchange[0]);
    Object.assign(independent[0], exchange[1]);
    if (pending) {
      const [entry] = record.evidence as Assessment[];
      entry.confirmed = [self[0], independent[0]];
      delete entry.pending_corrections;
      delete entry.needs_correction;
      if (pending.pending_corrections) entry.needs_correction = true;
      Object.assign(entry, pending);
    }
    const submit = () => project(record.panel as Panel, [], record);
    if (first === valid && exchange === agreed) assert.doesNotThrow(submit);
    else assert.throws(submit, /invalid correction|fault requires a proof/);
    rewriteLaunch(f, (stored) => ({
      ...stored,
      reviews: [{ ...record, panel_seal: sealPanel(root, stored, record) }],
    }));
    const saved = lastReview(f);
    const stored = JSON.parse(launchFile(f));
    const reject = (review: object) =>
      assert.equal(
        recordProblem(root, { ...stored, reviews: [review] })?.reason,
        "review-inconsistent",
      );
    reject({ ...saved, at: "altered" });
    const inconsistent = { ...record, verdict: "accepted" };
    reject({
      ...inconsistent,
      panel_seal: sealPanel(root, stored, inconsistent),
    });
    start.votes.self[0].token = "stale";
    reject({ ...record, panel_seal: sealPanel(root, stored, record) });
    fakeGh(f, ISSUE_REPLY);
    const result = run(f, ["resume", root]);
    assert.equal(
      outputOf(result).reason,
      repair ? "child-failed" : "review-pending",
    );
    if (repair) assert.match(result.stderr, /"action":"repair"/);
    assert.deepEqual(lastReview(f), saved);
    const active = effective(saved);
    assert.deepEqual(
      active.repairable.map((item) => item.proof),
      repair ? [good] : [],
    );
    assert.equal(active.pending.length, repair ? 0 : 1);
  });
