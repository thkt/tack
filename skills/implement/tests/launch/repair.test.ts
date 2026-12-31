import { writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  fakeReviewer,
  SELF_REQUIRED,
  SELF_OPTIONAL,
  NO_PROOF,
  SCOPE_LINE,
  rejected,
  EARLIER_KEYS,
  judging,
  allStates,
  BOTH_OPEN,
  reviewOut,
  lastReview,
  REQUIRED_FIELDS,
  assertInvalidated,
  git,
  fixture,
  fakeGh,
  SESSION_CHANGE,
  run,
  prepare,
  assertSucceeded,
  outputOf,
  assertStopped,
  worktreeOf,
  baseOf,
  launchRecord,
  CLEAN,
  implemented,
  review,
  assertResumedSession,
  flagValue,
  REPAIR_REPLY,
  EDIT_FILE,
  fakeRepairer,
  repair,
  commitToBase,
  type Stored,
  rewriteLaunch,
  moveBaseToParent,
  CHANGED_BODY,
  launchFile,
  reread,
  fakeRereader,
  continueWork,
  fakeContinuer,
  unfinished,
  type Continued,
  TWO_TURNS,
  JOINED_REPLY,
  printing,
  assertIncludesAll,
  useLaunchFixture,
  callCount,
} from "../fixtures/launcher.ts";

import { notDone } from "./fixture.ts";
import { treeHash } from "../../../_lib/gate.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { agreedAfterChange } from "../fixtures/publish.ts";

useLaunchFixture();

const CITED = { basis: "quoted", quote: SCOPE_LINE, proof: NO_PROOF };

const FIRST_ROUND_LINES = [
  JSON.stringify({
    key: "1-self-1",
    side: "self",
    location: "a.ts:1",
    condition: "c1",
    problem: "p1",
    action: "a1",
    reopened: [],
    ...CITED,
  }),
  JSON.stringify({
    key: "1-independent-1",
    side: "independent",
    location: "",
    condition: "c3",
    problem: "p3",
    action: "a3",
    reopened: [],
    ...CITED,
  }),
];

const assertRepairPrompt = (
  stdin: string,
  base: string,
  lines = FIRST_ROUND_LINES,
): void => {
  assertIncludesAll(stdin, [
    "reported findings",
    "#42",
    `commit ${base}`,
    "Do not commit. After your turn ends, launch.ts runs",
  ]);
  const actual = stdin
    .split("\n")
    .filter((line) => line.startsWith('{"key"'))
    .map((line) => {
      const { confirmed, ...original } = JSON.parse(line);
      assert.equal(confirmed.length, 2);
      for (const vote of confirmed) assert.equal(vote.quote, SCOPE_LINE);
      return original;
    });
  assert.deepEqual(
    actual,
    lines.map((line) => JSON.parse(line)),
  );
};

test("repair resumes the implement session, appends round 1 to repairs, and reports ok with changed true when the child edits the candidate", () => {
  const f = rejected();
  const before = launchRecord(worktreeOf(f)) as Stored;
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  const out = assertSucceeded(repair(f));
  const tree = treeHash(worktreeOf(f));
  assert.ok(tree);
  assert.notEqual(out.tree, before.reviews[0].tree);
  assert.deepEqual(out, {
    action: "repair",
    ok: true,
    round: 1,
    review_round: 1,
    session_id: "s-1",
    tree,
    changed: true,
    result: "repaired",
    cost_usd: 0.7,
    duration_ms: 900,
  });
  const after = launchRecord(worktreeOf(f)) as Stored;
  const { repairs, ...rest } = after;
  assert.deepEqual(rest, {
    ...before,
    integration: { action: "repair", tree },
  });
  assert.equal(repairs.length, 1);
  assert.ok(!Number.isNaN(Date.parse(String(repairs[0].at))));
  assert.deepEqual(repairs[0], {
    targets: ["1-self-1", "1-independent-1"],
    round: 1,
    review_round: 1,
    session_id: "s-1",
    tree,
    changed: true,
    reply: "repaired",
    at: repairs[0].at,
  });
});

test("repair starts claude in the worktree resuming the implement session without a fork or a schema, with implement's tools and model", () => {
  const f = rejected();
  const implementArgs = readFileSync(join(f.logs, "args"), "utf8").split("\n");
  fakeRepairer(f, SESSION_CHANGE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  const args = assertResumedSession(f, "repair");
  assert.equal(
    flagValue(args, "--allowedTools"),
    flagValue(implementArgs, "--allowedTools"),
  );
  const prompt = readFileSync(join(f.logs, "repair-stdin"), "utf8");
  assertRepairPrompt(prompt, baseOf(f));
  assert.match(prompt, /same decision on other paths, including failure/);
  assert.match(prompt, /existing tests/);
  assert.match(prompt, /different input/);
});

test("repair gives claude the base commit that launch.json records, not HEAD or origin's main", () => {
  const f = rejected();
  const base = baseOf(f);
  commitToBase(f, { "later.txt": "unrelated" });
  assert.notEqual(git(f.origin, "rev-parse", "main"), base);
  fakeRepairer(f, SESSION_CHANGE + REPAIR_REPLY);
  assertSucceeded(repair(f, { model: "sonnet" }));
  assert.equal(
    flagValue(
      readFileSync(join(f.logs, "repair-args"), "utf8").split("\n"),
      "--model",
    ),
    "sonnet",
  );
  assertRepairPrompt(readFileSync(join(f.logs, "repair-stdin"), "utf8"), base);
});

test("repair reports ok with changed false and records the round when the child changes nothing", () => {
  const f = rejected();
  fakeRepairer(f, REPAIR_REPLY);
  const out = assertSucceeded(repair(f));
  assert.equal(out.changed, false);
  const stored = launchRecord(worktreeOf(f)) as Stored;
  assert.equal(stored.repairs.length, 1);
  assert.equal(stored.repairs[0].changed, false);
  assert.equal(out.tree, stored.reviews[0].tree);
});

test("repair stops with not-done and still records the round when the child drops the commit and leaves nothing to commit", () => {
  const f = rejected();
  fakeRepairer(f, `rm -f CHANGE.md\n${REPAIR_REPLY}`);
  const out = assertStopped(repair(f), "not-done");
  assert.deepEqual(out, {
    ...notDone(f),
    action: "repair",
    changed: true,
    review_round: 1,
    result: "repaired",
    cost_usd: 0.7,
    duration_ms: 900,
  });
  const stored = launchRecord(worktreeOf(f)) as Stored;
  assert.equal(stored.repairs.length, 1);
  assert.equal(stored.repairs[0].changed, true);
});

test("repair run again after a repair that changed the tree stops with review-stale and starts no claude", () => {
  const f = rejected();
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  const first = outputOf(repair(f));
  assert.equal(callCount(f, "repair"), 1);
  const before = launchRecord(worktreeOf(f));
  const out = assertStopped(repair(f), "review-stale");
  const reviewed = String((before as Stored).reviews[0].tree);
  assert.ok(String(out.detail).includes(reviewed));
  assert.ok(String(out.detail).includes(String(first.tree)));
  assert.equal(callCount(f, "repair"), 1);
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("repair after a new rejected review is round 2 and leaves two records in repairs", () => {
  const f = rejected();
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  fakeReviewer(f, BOTH_OPEN);
  assert.equal(outputOf(review(f)).round, 2);
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  const out = assertSucceeded(repair(f));
  assert.equal(out.round, 2);
  assert.equal(out.review_round, 2);
  const repairs = (launchRecord(worktreeOf(f)) as Stored).repairs;
  assert.deepEqual(
    repairs.map((entry) => [entry.round, entry.review_round]),
    [
      [1, 1],
      [2, 2],
    ],
  );
});

test("repair stops with not-prepared, not-implemented, not-reviewed, or nothing-to-repair, starts no claude, and keeps launch.json", () => {
  const unprepared = fixture();
  fakeRepairer(unprepared, REPAIR_REPLY);
  assertStopped(
    run(unprepared, { action: "repair", worktree: unprepared.repo }),
    "not-prepared",
  );
  assert.equal(callCount(unprepared, "repair"), 0);

  const prepared = fixture();
  assertSucceeded(prepare(prepared));
  const preparedRecord = launchRecord(worktreeOf(prepared));
  fakeRepairer(prepared, REPAIR_REPLY);
  assertStopped(repair(prepared), "not-implemented");
  assert.equal(callCount(prepared, "repair"), 0);
  assert.deepEqual(launchRecord(worktreeOf(prepared)), preparedRecord);

  const unreviewed = implemented();
  const unreviewedRecord = launchRecord(worktreeOf(unreviewed));
  fakeRepairer(unreviewed, REPAIR_REPLY);
  assertStopped(repair(unreviewed), "not-reviewed");
  assert.equal(callCount(unreviewed, "repair"), 0);
  assert.deepEqual(launchRecord(worktreeOf(unreviewed)), unreviewedRecord);

  const accepted = implemented();
  fakeReviewer(accepted, CLEAN);
  assertSucceeded(review(accepted));
  const acceptedRecord = launchRecord(worktreeOf(accepted));
  fakeRepairer(accepted, REPAIR_REPLY);
  assertStopped(repair(accepted), "nothing-to-repair");
  assert.equal(callCount(accepted, "repair"), 0);
  assert.deepEqual(launchRecord(worktreeOf(accepted)), acceptedRecord);
});

test("repair stops with not-reviewed when reviews is not an array or is empty", () => {
  for (const reviews of [{}, []]) {
    const f = implemented();
    const dir = git(
      worktreeOf(f),
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "agent-gate",
    );
    writeFileSync(
      join(dir, "launch.json"),
      `${JSON.stringify({ ...launchRecord(worktreeOf(f)), reviews })}\n`,
    );
    fakeRepairer(f, REPAIR_REPLY);
    assertStopped(repair(f), "not-reviewed");
    assert.equal(callCount(f, "repair"), 0);
  }
});

test("repair stops with child-failed and keeps launch.json when claude exits non-zero, prints no JSON, or gives no session_id", () => {
  for (const body of [
    `${REPAIR_REPLY}exit 3\n`,
    "echo 'not json'\n",
    `echo '{"type":"result","result":"repaired"}'\n`,
  ]) {
    const f = rejected();
    const before = launchRecord(worktreeOf(f));
    fakeRepairer(f, body);
    assertStopped(repair(f), "child-failed");
    assert.deepEqual(launchRecord(worktreeOf(f)), before, body);
  }
});

test("repair passes a reopened finding carried from an earlier round with its key and reopened, before the new finding", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging(
        "self-2",
        { "1-self-1": "fixed", "1-independent-1": "open" },
        [{ ...SELF_REQUIRED, condition: "c9" }],
      ),
    },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "fixed",
        "1-independent-1": "open",
      }),
    },
  });
  reviewOut(f);
  fakeRepairer(f, SESSION_CHANGE + REPAIR_REPLY);
  assertSucceeded(repair(f));
  assertRepairPrompt(
    readFileSync(join(f.logs, "repair-stdin"), "utf8"),
    baseOf(f),
    [
      JSON.stringify({
        key: "1-independent-1",
        side: "independent",
        location: "",
        condition: "c3",
        problem: "p3",
        action: "a3",
        reopened: [
          { side: "self", reason: "self-2 saw 1-independent-1 open" },
          { side: "independent", reason: "ind-2 saw 1-independent-1 open" },
        ],
        ...CITED,
      }),
      JSON.stringify({
        key: "2-self-1",
        side: "self",
        location: "a.ts:1",
        condition: "c9",
        problem: "p1",
        action: "a1",
        reopened: [],
        ...CITED,
      }),
    ],
  );
});

test("repair refuses missing panel evidence or injected requirements before starting a child", () => {
  for (const change of [
    { panel: undefined },
    { required: "1-self-1" },
    { required: [] },
  ]) {
    const f = rejected();
    rewriteLaunch(f, (stored) => ({
      ...stored,
      reviews: [{ ...(stored as Stored).reviews[0], ...change }],
    }));
    const reason = Array.isArray(change.required)
      ? "review-inconsistent"
      : "not-reviewed";
    const before = launchRecord(worktreeOf(f));
    fakeRepairer(f, REPAIR_REPLY);
    assertStopped(repair(f), reason);
    assert.equal(callCount(f, "repair"), 0, JSON.stringify(change));
    assert.deepEqual(launchRecord(worktreeOf(f)), before);
  }
});

test("repair records an empty reply for missing and non-string results", () => {
  const cases: [string, string][] = [
    [`echo '{"type":"result","session_id":"s-1","result":{"text":"x"}}'\n`, ""],
    [`echo '{"type":"result","session_id":"s-1"}'\n`, ""],
  ];
  for (const [body, reply] of cases) {
    const f = rejected();
    fakeRepairer(f, SESSION_CHANGE + body);
    const result = repair(f);
    assert.equal(result.status, 0, result.stderr);
    assert.ok(
      !("reply" in outputOf(result)),
      "the success JSON keeps its fields",
    );
    assert.equal(
      (launchRecord(worktreeOf(f)) as Stored).repairs[0].reply,
      reply,
      body,
    );
  }
});

test("repair stops with requirements-changed, starts no claude, and invalidates verification when the body changed after a rejected review", () => {
  const f = rejected();
  const before = JSON.parse(launchFile(f));
  fakeGh(f, CHANGED_BODY);
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  const out = assertStopped(repair(f), "requirements-changed");
  assert.equal(out.action, "repair");
  assert.equal(callCount(f, "repair"), 0);
  assertInvalidated(f, before);
});

test("repair names the working tree in review-stale when both the tree and issue_digest differ from the last review", () => {
  const f = agreedAfterChange(rejected);
  writeFileSync(join(worktreeOf(f), "README.md"), "edited after the review\n");
  fakeRepairer(f, SESSION_CHANGE + REPAIR_REPLY);
  const out = assertStopped(repair(f), "review-stale");
  assert.match(String(out.detail), /^The last review saw the working tree /);
  assert.equal(callCount(f, "repair"), 0);
});

test("repair stops with review-stale and starts no claude when the last review judged another version of the Issue than the agreed one", () => {
  const f = agreedAfterChange(rejected);
  const before = launchFile(f);
  fakeRepairer(f, SESSION_CHANGE + REPAIR_REPLY);
  const out = assertStopped(repair(f), "review-stale");
  assert.match(String(out.detail), /Issue #42/);
  assert.doesNotMatch(String(out.detail), /working tree/);
  assert.equal(callCount(f, "repair"), 0);
  assert.equal(launchFile(f), before);
});

test("repair, reread, and continue each record the results of both turns joined by a blank line as reply", () => {
  const repaired = rejected();
  fakeRepairer(repaired, SESSION_CHANGE + printing(TWO_TURNS));
  assertSucceeded(repair(repaired));
  assert.equal(
    (launchRecord(worktreeOf(repaired)) as Stored).repairs[0].reply,
    JOINED_REPLY,
  );

  const rereadAt = agreedAfterChange();
  fakeRereader(rereadAt, SESSION_CHANGE + printing(TWO_TURNS));
  assertSucceeded(reread(rereadAt));
  assert.equal(
    (
      launchRecord(worktreeOf(rereadAt)) as {
        rereads: Record<string, unknown>[];
      }
    ).rereads[0].reply,
    JOINED_REPLY,
  );

  const continued = unfinished();
  fakeContinuer(continued, SESSION_CHANGE + printing(TWO_TURNS));
  assertSucceeded(continueWork(continued));
  assert.equal(
    (launchRecord(worktreeOf(continued)) as Continued).continues[0].reply,
    JOINED_REPLY,
  );
});

test("repair rejects changing the comparison base after assessment", () => {
  const f = rejected();
  moveBaseToParent(f);
  const before = launchFile(f);
  assertStopped(repair(f), "review-inconsistent");
  assert.equal(launchFile(f), before);
});

test("agreed repair preserves the key and reason of the only reviewer who reopened it", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: { reply: judging("self-2", allStates("fixed")) },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "open",
        "1-independent-1": "fixed",
      }),
    },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({
      initial: {
        self: {
          judgment: "agreement",
        },
      },
    }),
  );
  const out = reviewOut(f);
  const expected = [
    {
      key: "1-self-1",
      side: "self",
      location: "a.ts:1",
      condition: "c1",
      problem: "p1",
      action: "a1",
      reopened: [{ side: "independent", reason: "ind-2 saw 1-self-1 open" }],
      basis: "quoted",
      quote: SCOPE_LINE,
      proof: NO_PROOF,
      current: null,
      base: null,
    },
  ];
  assert.deepEqual(out.required, expected);
  assert.deepEqual(Object.keys(out.required[0]), REQUIRED_FIELDS);
  assert.equal(out.verdict, "rejected");
  const record = lastReview(f) as {
    verdict: string;
    required: unknown[];
    self: { previous: unknown[] };
    independent: { previous: unknown[] };
  };
  assert.deepEqual(record.required, expected);
  assert.equal(record.verdict, "rejected");
  assert.deepEqual(
    record.self.previous,
    (
      judging("self-2", allStates("fixed")).structured_output as {
        previous: unknown[];
      }
    ).previous,
  );
  assert.deepEqual(
    out.reviews.independent.previous,
    record.independent.previous,
  );
  assert.equal(record.independent.previous.length, 2);
});

test("an earlier finding that both reviews judge open lists self then independent in reopened", () => {
  const f = rejected();
  fakeReviewer(f, BOTH_OPEN);
  const out = reviewOut(f);
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    EARLIER_KEYS,
  );
  assert.deepEqual(out.required[0].reopened, [
    { side: "self", reason: "self-2 saw 1-self-1 open" },
    { side: "independent", reason: "ind-2 saw 1-self-1 open" },
  ]);
});

test("an earlier finding judged withdrawn does not stay required", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging("self-2", {
        "1-self-1": "withdrawn",
        "1-independent-1": "fixed",
      }),
    },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "withdrawn",
        "1-independent-1": "fixed",
      }),
    },
  });
  const out = reviewOut(f);
  assert.deepEqual(out.required, []);
  assert.equal(out.verdict, "accepted");
});

test("in round 2 the earlier finding still open comes before the new required finding 2-self-2, keyed by its position after an optional finding", () => {
  const f = rejected();
  fakeReviewer(f, {
    self: {
      reply: judging(
        "self-2",
        { "1-self-1": "fixed", "1-independent-1": "open" },
        [SELF_OPTIONAL, { ...SELF_REQUIRED, condition: "c9" }],
      ),
    },
    independent: {
      reply: judging("ind-2", {
        "1-self-1": "fixed",
        "1-independent-1": "open",
      }),
    },
  });
  const out = reviewOut(f);
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    ["1-independent-1", "2-self-2"],
  );
  assert.deepEqual(out.required[1], {
    key: "2-self-2",
    side: "self",
    location: "a.ts:1",
    condition: "c9",
    problem: "p1",
    action: "a1",
    reopened: [],
    basis: "quoted",
    quote: SCOPE_LINE,
    proof: NO_PROOF,
    current: null,
    base: null,
  });
});
