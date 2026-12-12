/// <reference types="node" />
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  astGrepProof, assertStopped, bodyText, committed, expectedBody, fakePublishGh, type Fixture, ghCallsOf, headOf,
  launchPathOf, launchRecord, onOrigin, outputOf, publicationsOf, publish, published, rewriteLaunch,
  sha256, useLaunchFixture, worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const proof = astGrepProof("console.log(3)");
const finding = { quote: "", location: "z.ts:7", condition: "on load", problem: "private log", action: "remove", proof };
const failing = { verdict: "fails", output: "", matches: [{ file: "z.ts", line: 7, end_line: 7, text: "console.log(3)" }] };
const treated = { treatment: "preexisting", quote_valid: false, current: failing, base: failing };
const fingerprint = sha256(JSON.stringify([proof.kind, proof.rule])).slice(0, 40);

const withFinding = (f: Fixture) => rewriteLaunch(f, (stored) => {
  const reviews = (stored.reviews as Record<string, unknown>[]).map((round) => ({
    ...round,
    independent: { ...(round.independent as Record<string, unknown>), findings: [finding], treatments: [treated] },
  }));
  return { ...stored, reviews };
});

const noFiling = (f: Fixture) => {
  for (const call of ["search", "issue-list", "issue-create"] as const) assert.deepEqual(ghCallsOf(f, call), [], call);
  assert.equal(existsSync(join(dirname(launchPathOf(f)), "issue-body.md")), false);
};

for (const action of [publish, published]) {
  test(`${action.name} and retries keep PR results without filing a legacy finding`, () => {
    const f = committed();
    withFinding(f);
    fakePublishGh(f);
    if (action === published) onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = action(f);
      noFiling(f);
      const out = outputOf(result);
      assert.ok(!("filed" in out));
      if (attempt && action === publish) assertStopped(result, "already-published");
      else assert.deepEqual([out.ok, out.number, out.commit], [true, 9, headOf(f)]);
    }
    assert.equal(publicationsOf(f).length, action === publish ? 1 : 2);
    assert.ok(!("filed" in launchRecord(worktreeOf(f))));
  });
}

test("publication and already-published preserve all legacy states and never recover pending", () => {
  const f = committed();
  withFinding(f);
  const filed = ["pending", "created", "existing", "fixed", "unrunnable", "failed"].map((state, index) => ({
    state, at: "2026-12-12T00:00:00Z", fingerprint: index ? sha256(state).slice(0, 40) : fingerprint,
    ...(state === "created" || state === "existing" ? { url: "https://github.com/owner/repo/issues/101" } : {}),
  }));
  rewriteLaunch(f, (stored) => ({ ...stored, filed }));
  const before = launchRecord(worktreeOf(f));
  fakePublishGh(f);
  assert.equal(publish(f).status, 0);
  assertStopped(publish(f), "already-published");
  assert.equal(published(f).status, 0);
  noFiling(f);
  const after = launchRecord(worktreeOf(f));
  assert.deepEqual(after.filed, filed);
  assert.deepEqual(after.reviews, before.reviews);
  assert.equal(publicationsOf(f).length, 2);
});

test("published leaves an interrupted legacy PR with its optional finding untouched", () => {
  const f = committed();
  withFinding(f);
  fakePublishGh(f);
  const body = expectedBody({
    commit: headOf(f),
    findings: ["- concern / preexisting: on load Problem: private log Suggested action: remove"],
  });
  onOrigin(f, headOf(f), { number: 9, body });
  assert.match(String(assertStopped(published(f), "pr-mismatch").detail), /body/);
  assert.deepEqual(ghCallsOf(f, "edit"), []);
  assert.deepEqual(ghCallsOf(f, "create"), []);
  assert.equal(launchRecord(worktreeOf(f)).publications, undefined);
  noFiling(f);
});
