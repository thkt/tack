import { treeHash } from "../../../../_lib/gate.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  stepPlan,
  ISSUE_REPLY,
  fakeGh,
  type Fixture,
  assertStopped,
  decideFinding,
  NEGATIVE_INPUT,
  QUOTED,
  rewriteLaunch,
  assertSucceeded,
  CLEAN,
  fakeClaude,
  fakeReviewer,
  FINDING,
  git,
  proofImplemented,
  repair,
  reviewOut,
  runLaunch,
  SESSION_REPLY,
  shaped,
  useLaunchFixture,
  worktreeOf,
  storedLaunch,
} from "../../fixtures/launcher.ts";
import { emptyProof } from "../fixtures/panel.ts";

useLaunchFixture();

const finding = { ...FINDING, quote_id: 0, proof: emptyProof };
function scenario(others: Record<string, unknown>[] = []) {
  const f = proofImplemented();
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self", [finding, ...others]) },
  });
  const vote = { missing: [] };
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({ initial: { self: vote, independent: vote } }),
  );
  reviewOut(f);
  return f;
}

test("pending plus optional waits for the human and refreshes before repair", () => {
  const f = scenario([{ ...finding, ...NEGATIVE_INPUT }]);
  assertStopped(repair(f), "review-pending");
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(storedLaunch(f).repairs, undefined);
  assertSucceeded(
    decideFinding(f, "1-self-2", "waive", "negative input is excluded"),
  );
  assert.deepEqual(stepPlan(f), {
    kind: "call",
    action: "review",
  });
  fakeReviewer(f, CLEAN);
  reviewOut(f);
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
});

test("mandatory work finishes without a second optional repair", () => {
  const f = scenario([{ ...FINDING, ...QUOTED, problem: "missing docs" }]);
  const root = worktreeOf(f);
  fakeClaude(f, "echo mandatory > b.ts\n" + SESSION_REPLY);
  assertSucceeded(repair(f));
  assert.deepEqual(storedLaunch(f).repairs[0].targets, ["1-self-2"]);
  const before = treeHash(root);
  const fixed = [{ key: "1-self-2", state: "fixed", reason: "documented" }];
  const reviewer = (name: string, findings: object[]) => ({
    reply: {
      session_id: name,
      structured_output: { findings, verified: "checked", previous: fixed },
    },
  });
  fakeReviewer(f, {
    self: reviewer("self", [finding]),
    independent: reviewer("other", []),
  });
  reviewOut(f);
  assertStopped(repair(f), "nothing-to-repair");
  assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
  assert.equal(storedLaunch(f).repairs.length, 1);
  checkIssueState(f);
  assert.equal(git(root, "rev-parse", "HEAD^{tree}"), before);
  assert.equal(readFileSync(join(root, "b.ts"), "utf8"), "mandatory\n");
});

function checkIssueState(f: Fixture) {
  const root = worktreeOf(f);
  const publication = {
    number: 71,
    url: "https://github.com/owner/repo/pull/71",
    commit: git(root, "rev-parse", "HEAD"),
    tree: git(root, "rev-parse", "HEAD^{tree}"),
    base_branch: "main",
  };
  rewriteLaunch(f, (stored) => ({ ...stored, publication }));
  const ordinary = (state: string) => {
    fakeGh(f, { ...ISSUE_REPLY, state });
    const next = stepPlan(f);
    return next.reason ?? next.kind;
  };
  assert.equal(ordinary("OPEN"), "done");
  assert.equal(ordinary("CLOSED"), "requirements-changed");
  assert.equal(ordinary("OPEN"), "done");
}
