/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  legacyReview,
  agree,
  assertStopped,
  callOf,
  CLEAN,
  fakeGh,
  fakeRepairer,
  fakeReviewer,
  fakeRounds,
  implemented,
  REJECTED,
  type Fixture,
  flagValue,
  git,
  ISSUE_REPLY,
  judging,
  JUDGING_SCHEMA,
  lastReview,
  launchRecord,
  NO_PROOF,
  assertSucceeded,
  outputOf,
  NEGATIVE_INPUT,
  proofImplemented,
  rejected,
  useLaunchFixture,
  repair,
  REPAIR_REPLY,
  accepted,
  review,
  REVIEW_SCHEMA,
  rewriteReview,
  reviewOut,
  run,
  runLaunch,
  SCOPE_LINE,
  DOC,
  decideFinding,
  shaped,
  type Stored,
  type Turn,
  worktreeOf,
  FINDING,
  testProof,
  astGrepProof,
  logLines,
} from "./_launch-fixture.ts";

useLaunchFixture();

const spinsWhile = (
  marker: string,
  path: string,
  name: string,
  assertion: string,
) => ({
  kind: "test",
  path,
  content: `import { existsSync } from "node:fs";\nimport { expect, test } from "bun:test";\nimport { double } from "./calc.ts";\ntest(${JSON.stringify(name)}, () => {\n  if (existsSync(${JSON.stringify(marker)})) while (true) {}\n  ${assertion};\n});\n`,
  rule: "",
});

const UNFINISHED_PROOF_TIMEOUT = { LAUNCH_PROOF_TIMEOUT_MS: "1500" };

const NEGATIVE = testProof(
  "negative.test.ts",
  'test("doubles a negative number", () => expect(double(-1)).toBe(-2));',
);
const BOTH_FAIL = testProof(
  "absolute.test.ts",
  'test("doubles the absolute value of a negative number", () => expect(double(-1)).toBe(2));',
);
const ANY_CONSOLE = astGrepProof("console.log($A)");
const CONSOLE_ONE = astGrepProof("console.log(1)");

const FIXED_CALC =
  "printf 'export const double = (n: number): number => n * 2;\\n' > calc.ts\n";
const UNRELATED_EDIT = "echo unrelated >> README.md\n";

type Recheck = {
  key: string;
  state: string;
  current: Record<string, unknown>;
  reason: string;
  out_of_scope?: unknown;
};
type Out = {
  verdict: string;
  required: Record<string, unknown>[];
  rechecks: Recheck[];
};

const finding = (
  quote: string,
  proof: Record<string, unknown>,
  condition = "c",
) => ({
  quote,
  proof,
  ...FINDING,
  condition,
  evidence: quote
    ? DOC
    : {
        occurrence: "calc.ts",
        expected: "no match",
        observed: "match",
        impact: "forbidden call",
      },
  ...(!quote && proof.kind === "test" ? NEGATIVE_INPUT : {}),
});

const firstRound = (f: Fixture, findings: Record<string, unknown>[]): Out => {
  fakeReviewer(f, { ...CLEAN, self: { reply: shaped("self-1", findings) } });
  const out = reviewOut(f);
  if (
    findings[0]?.quote === "" &&
    (findings[0].proof as { kind: string }).kind === "ast-grep"
  ) {
    assert.deepEqual(out.required, []);
    const result = assertSucceeded(
      decideFinding(
        f,
        "1-self-1",
        "require",
        "The repository contract forbids this call here.",
      ),
    );
    out.required = (result.summary as Out).required;
  }
  return out as unknown as Out;
};

const repaired = (f: Fixture, edit: string): void => {
  fakeRepairer(f, edit + REPAIR_REPLY);
  const result = repair(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
};

const nextRound = (f: Fixture, plan = CLEAN): Out => {
  fakeReviewer(f, plan);
  return reviewOut(f) as unknown as Out;
};

type Schema = { required: string[]; properties: Record<string, unknown> };

const schemaOf = (f: Fixture, side: "self" | "independent"): Schema =>
  JSON.parse(flagValue(callOf(f, side).args, "--json-schema"));

const RECHECKED_OPENING =
  "launch.ts ran the proofs of the earlier findings below again";
const EARLIER_OPENING =
  "An earlier review round reported the findings below as required";

const callCount = (f: Fixture) => logLines(f, "calls").length;

test("a proven test finding whose proof passes after the repair is fixed in rechecks, leaves required, and is shown to both reviews only in the rechecked paragraph under the review schema", () => {
  const f = proofImplemented();
  const [first] = firstRound(f, [finding("", NEGATIVE)]).required;
  assert.equal(first.basis, "proven");
  repaired(f, FIXED_CALC);
  const out = nextRound(f);
  assert.deepEqual(out.required, []);
  assert.deepEqual(
    out.rechecks.map(({ key, state, current }) => [
      key,
      state,
      current.verdict,
    ]),
    [["1-self-1", "fixed", "passes"]],
  );
  assert.deepEqual(
    outputOf(run(f, { action: "inspect", worktree: worktreeOf(f) })).unresolved,
    [],
  );
  assert.deepEqual(lastReview(f).rechecks, out.rechecks);
  for (const side of ["self", "independent"] as const) {
    const stdin = callOf(f, side).stdin;
    assert.ok(stdin.includes(RECHECKED_OPENING), stdin);
    assert.ok(
      stdin.includes('"key":"1-self-1"') && stdin.includes('"state":"fixed"'),
      stdin,
    );
    assert.ok(!stdin.includes(EARLIER_OPENING), stdin);
    assert.ok(!("previous" in schemaOf(f, side).properties));
  }
  assert.deepEqual(schemaOf(f, "self"), REVIEW_SCHEMA);
  assert.ok(
    callOf(f, "independent").stdin.includes(
      "The implementing session replied to the earlier findings",
    ),
  );
});

test("a proven test finding whose proof still fails after the repair stays required with a launch reopening and keeps basis, quote, proof, current, and base", () => {
  const f = proofImplemented();
  const [first] = firstRound(f, [finding("", NEGATIVE)]).required;
  repaired(f, UNRELATED_EDIT);
  const out = nextRound(f);
  assert.deepEqual(
    out.rechecks.map(({ key, state }) => [key, state]),
    [["1-self-1", "open"]],
  );
  const [carried] = out.required;
  const { reopened, ...kept } = carried;
  const { reopened: _, ...earlier } = first;
  assert.deepEqual(kept, {
    ...earlier,
    current: out.rechecks[0].current,
    base: kept.base,
  });
  assert.equal((kept.base as Recheck["current"]).verdict, "passes");
  assert.deepEqual(reopened, [
    { side: "launch", reason: out.rechecks[0].reason },
  ]);
  assert.ok(
    out.rechecks[0].reason.includes("still fails"),
    out.rechecks[0].reason,
  );
});

test("a repair that rewrites the file at the proof path into a passing test leaves the finding open, because the recorded proof runs again", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", NEGATIVE)]);
  repaired(
    f,
    `printf 'import { test } from "bun:test";\\ntest("passes", () => {});\\n' > negative.test.ts\n`,
  );
  const out = nextRound(f);
  assert.deepEqual(
    out.rechecks.map(({ state, current }) => [state, current.verdict]),
    [["open", "fails"]],
  );
  assert.equal(out.required.length, 1);
});

test("a proven ast-grep finding is fixed when the repair removes only the match the base did not have, though the base match remains", () => {
  const f = proofImplemented();
  assert.equal(
    firstRound(f, [finding("", ANY_CONSOLE)]).required[0].basis,
    "proven",
  );
  repaired(f, "rm b.ts\n");
  const out = nextRound(f);
  assert.deepEqual(
    out.rechecks.map(({ state, current }) => [state, current.verdict]),
    [["fixed", "fails"]],
  );
  assert.deepEqual(out.required, []);
});

test("a proven ast-grep finding stays open while a match the base did not have remains, and the reason names the file and text of each remaining match", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", ANY_CONSOLE)]);
  repaired(f, "printf 'console.log(3);\\n' > b.ts\n");
  const out = nextRound(f);
  assert.equal(out.rechecks[0].state, "open");
  assert.ok(out.rechecks[0].reason.includes("1 match"), out.rechecks[0].reason);
  assert.ok(
    out.rechecks[0].reason.includes("b.ts: console.log(3)"),
    out.rechecks[0].reason,
  );
  assert.ok(!out.rechecks[0].reason.includes("a.ts"), out.rechecks[0].reason);
});

test("a quoted ast-grep finding whose matches the base also had stays open until every match is gone, and is fixed then", () => {
  const f = proofImplemented();
  const [first] = firstRound(f, [finding(SCOPE_LINE, CONSOLE_ONE)]).required;
  assert.equal(first.basis, "quoted");
  repaired(f, UNRELATED_EDIT);
  const open = nextRound(f);
  assert.equal(open.rechecks[0].state, "open");
  assert.ok(
    open.rechecks[0].reason.includes("a.ts: console.log(1)"),
    open.rechecks[0].reason,
  );
  repaired(f, "rm a.ts\n");
  const fixed = nextRound(f);
  assert.deepEqual(
    fixed.rechecks.map(({ key, state }) => [key, state]),
    [["1-self-1", "fixed"]],
  );
  assert.deepEqual(fixed.required, []);
});

test("a quoted finding without a proof and a quoted finding whose proof could not run when it became required are judged by the reviews in previous, even when the proof would now pass", () => {
  const f = proofImplemented();
  const spinning = join(f.root, "spinning");
  writeFileSync(spinning, "");
  const passesOnceUnmarked = spinsWhile(
    spinning,
    "two.test.ts",
    "doubles two",
    "expect(double(2)).toBe(4)",
  );
  fakeReviewer(f, {
    ...CLEAN,
    self: {
      reply: shaped("self-1", [
        finding(SCOPE_LINE, passesOnceUnmarked, "c1"),
        finding(SCOPE_LINE, NO_PROOF, "c2"),
      ]),
    },
  });
  const first = run(
    f,
    { action: "review", worktree: worktreeOf(f) },
    UNFINISHED_PROOF_TIMEOUT,
  );
  rmSync(spinning);
  assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
  const required = (outputOf(first) as unknown as Out).required;
  assert.deepEqual(
    required.map((entry) => [
      entry.key,
      entry.basis,
      (entry.current as Record<string, unknown> | null)?.verdict,
    ]),
    [
      ["1-self-1", "quoted", "unrunnable"],
      ["1-self-2", "quoted", undefined],
    ],
  );
  const judgedFixed = { "1-self-1": "fixed", "1-self-2": "fixed" };
  const out = nextRound(f, {
    self: { reply: judging("self-2", judgedFixed) },
    independent: { reply: judging("ind-2", judgedFixed) },
  });
  assert.deepEqual(out.rechecks, []);
  assert.deepEqual(out.required, []);
  assert.deepEqual(schemaOf(f, "self"), JUDGING_SCHEMA);
  assert.deepEqual(schemaOf(f, "independent").required, [
    "findings",
    "verified",
    "previous",
  ]);
});

test("a rerun proof that cannot run within LAUNCH_PROOF_TIMEOUT_MS goes to the reviews as an earlier finding and is settled by their judgment", () => {
  const f = proofImplemented();
  const spinning = join(f.root, "spinning");
  const negativeUntilMarked = spinsWhile(
    spinning,
    "negative.test.ts",
    "doubles a negative number",
    "expect(double(-1)).toBe(-2)",
  );
  assert.deepEqual(
    firstRound(f, [finding("", negativeUntilMarked)]).required.map((entry) => [
      entry.basis,
      (entry.current as Record<string, unknown>).verdict,
    ]),
    [["proven", "fails"]],
  );
  writeFileSync(spinning, "");
  fakeReviewer(f, {
    self: { reply: judging("self-2", { "1-self-1": "fixed" }) },
    independent: { reply: judging("ind-2", { "1-self-1": "open" }) },
  });
  const out = assertSucceeded(
    run(
      f,
      { action: "review", worktree: worktreeOf(f) },
      UNFINISHED_PROOF_TIMEOUT,
    ),
  ) as unknown as Out;
  assert.deepEqual(
    out.rechecks.map(({ key, state, reason }) => [key, state, reason]),
    [["1-self-1", "unrunnable", "timeout"]],
  );
  const stdin = callOf(f, "self").stdin;
  assert.ok(
    stdin.includes(EARLIER_OPENING) && stdin.includes('"key":"1-self-1"'),
    stdin,
  );
  assert.ok(!stdin.includes(RECHECKED_OPENING), stdin);
  assert.deepEqual(out.required, []);
  assert.deepEqual(
    (lastReview(f).pending as { key: string }[]).map((entry) => entry.key),
    ["1-self-1"],
  );
});

test("after the Issue changes and agree is called, the reviews judge a quoted finding with a proof and may withdraw it, while a proof finding with an empty quote stays with launch.ts", () => {
  const f = proofImplemented();
  firstRound(f, [
    finding(SCOPE_LINE, BOTH_FAIL, "c1"),
    finding("", NEGATIVE, "c2"),
  ]);
  fakeGh(f, {
    ...ISSUE_REPLY,
    body: `${ISSUE_REPLY.body}\n- 人の判断: 1 つ目の指摘は求めない。`,
  });
  assert.equal(agree(f).status, 0);
  const plan = {
    self: { reply: judging("self-2", { "1-self-1": "withdrawn" }) },
    independent: { reply: judging("ind-2", { "1-self-1": "withdrawn" }) },
  };
  const out = nextRound(f, plan);
  assert.deepEqual(
    out.rechecks.map(({ key, state }) => [key, state]),
    [["1-self-2", "open"]],
  );
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    ["1-self-2"],
  );
  const stdin = callOf(f, "self").stdin;
  const earlierPart = stdin.slice(
    stdin.indexOf(EARLIER_OPENING),
    stdin.indexOf(RECHECKED_OPENING),
  );
  assert.ok(
    earlierPart.includes('"key":"1-self-1"') &&
      !earlierPart.includes('"key":"1-self-2"'),
    earlierPart,
  );
  assert.ok(
    stdin.slice(stdin.indexOf(RECHECKED_OPENING)).includes('"key":"1-self-2"'),
    stdin,
  );
});

test("run stops with disagreement when the repair changes nothing and the rerun proof is still open", () => {
  const f = proofImplemented();
  const unchanged: Turn = {
    reply: {
      session_id: "s-1",
      result: "nothing to change",
      total_cost_usd: 0.25,
      duration_ms: 900,
    },
  };
  fakeRounds(f, {
    self: [
      { reply: shaped("self-1", [finding("", NEGATIVE)]) },
      { reply: shaped("self-2") },
    ],
    independent: [{ reply: shaped("ind-1") }, { reply: shaped("ind-2") }],
    repair: [unchanged, unchanged],
  });
  const out = assertStopped(runLaunch(f), "disagreement") as unknown as {
    required: Record<string, unknown>[];
    steps: Record<string, unknown>[];
  };
  assert.deepEqual(
    out.steps.map((step) => step.action),
    ["review", "repair", "review"],
  );
  assert.deepEqual(
    out.required.map((entry) => entry.key),
    ["1-self-1"],
  );
});

const SUPPRESSING: [string, string][] = [
  [
    "a .ts file gains an ast-grep-ignore comment line",
    "printf '// ast-grep-ignore\\nconsole.log(5);\\n' > c.ts\n",
  ],
  [
    "a .ts file gains an ast-grep-ignore comment at the end of a line",
    "printf 'console.log(5); // ast-grep-ignore\\n' > c.ts\n",
  ],
  [
    "bunfig.toml gains a preload line",
    "printf '[test]\\npreload = [\"./pre.ts\"]\\n' > bunfig.toml\n",
  ],
  [".ignore is added", "printf 'src/\\n' > .ignore\n"],
  ["sgconfig.yml is added", "printf 'ruleDirs: []\\n' > sgconfig.yml\n"],
  [".gitattributes is added", "printf '*.ts text\\n' > .gitattributes\n"],
];

for (const [what, edit] of SUPPRESSING) {
  test(`review stops with proof-suppressed, starts no review, and adds no round when after the last round ${what}`, () => {
    const f = rejected();
    repaired(f, edit);
    const before = (launchRecord(worktreeOf(f)) as Stored).reviews.length;
    const calls = callCount(f);
    fakeReviewer(f, CLEAN);
    const out = assertStopped(review(f), "proof-suppressed");
    assert.equal(callCount(f), calls);
    assert.equal(
      (launchRecord(worktreeOf(f)) as Stored).reviews.length,
      before,
    );
    const file = edit.slice(edit.lastIndexOf("> ") + 2).trim();
    assert.ok(String(out.detail).includes(file), String(out.detail));
  });
}

test("the proof-suppressed detail names the file and line of the added ast-grep-ignore comment", () => {
  const f = rejected();
  repaired(
    f,
    "printf 'const a = 1;\\nconsole.log(a); // ast-grep-ignore\\n' > c.ts\n",
  );
  fakeReviewer(f, CLEAN);
  assert.ok(
    String(assertStopped(review(f), "proof-suppressed").detail).includes(
      "c.ts:2",
    ),
  );
});

test("the proof-suppressed detail names the file with its leading directory when the repository sets diff.noprefix to true", () => {
  const f = rejected();
  git(worktreeOf(f), "config", "diff.noprefix", "true");
  repaired(
    f,
    "mkdir -p src && printf 'console.log(5); // ast-grep-ignore\\n' > src/c.ts\n",
  );
  fakeReviewer(f, CLEAN);
  const detail = String(assertStopped(review(f), "proof-suppressed").detail);
  assert.ok(detail.includes("src/c.ts:1"), detail);
});

const NOT_SUPPRESSING: [string, string][] = [
  [
    "a .test.ts file gains a line with an ast-grep-ignore comment",
    "printf '// ast-grep-ignore\\n' > c.test.ts\n",
  ],
  [
    "a .ts file gains the string ast-grep-ignore outside a comment",
    "printf 'export const s = \"ast-grep-ignore\";\\n' > c.ts\n",
  ],
];

for (const [what, edit] of NOT_SUPPRESSING) {
  test(`review runs the reviews and adds a round when after the last round ${what}`, () => {
    const f = rejected();
    repaired(f, edit);
    const out = nextRound(f, {
      self: {
        reply: judging("self-2", {
          "1-self-1": "fixed",
          "1-independent-1": "fixed",
        }),
      },
      independent: {
        reply: judging("ind-2", {
          "1-self-1": "fixed",
          "1-independent-1": "fixed",
        }),
      },
    });
    assert.equal(out.verdict, "accepted");
    assert.deepEqual(out.rechecks, []);
  });
}

test("review runs the reviews and adds a round when after the last round an install key changes in a bunfig.toml that has a preload line", () => {
  const f = implemented();
  const worktree = worktreeOf(f);
  writeFileSync(
    join(worktree, "bunfig.toml"),
    '[install]\nexact = true\n\n[test]\npreload = ["./pre.ts"]\n',
  );
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "--amend", "--no-edit");
  fakeReviewer(f, REJECTED);
  assert.equal(reviewOut(f).verdict, "rejected");
  repaired(
    f,
    "sed -i.bak 's/exact = true/exact = false/' bunfig.toml && rm bunfig.toml.bak\n",
  );
  const allFixed = { "1-self-1": "fixed", "1-independent-1": "fixed" };
  const out = nextRound(f, {
    self: { reply: judging("self-2", allFixed) },
    independent: { reply: judging("ind-2", allFixed) },
  });
  assert.equal(out.verdict, "accepted");
});

test("review after a round that left nothing required does not look for suppression, even when .ignore was added", () => {
  const f = accepted();
  const worktree = worktreeOf(f);
  writeFileSync(join(worktree, ".ignore"), "src/\n");
  git(worktree, "add", "-A");
  git(worktree, "commit", "-q", "--amend", "--no-edit");
  assert.equal(nextRound(f).verdict, "accepted");
});

test("review stops with suppression-unchecked and adds no round when the last round records no tree", () => {
  const f = rejected();
  const path = join(
    git(
      worktreeOf(f),
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "agent-gate",
    ),
    "launch.json",
  );
  const stored = launchRecord(worktreeOf(f)) as Stored;
  writeFileSync(
    path,
    `${JSON.stringify({ ...stored, reviews: stored.reviews.map((record) => ({ ...legacyReview(record), tree: null })) }, null, 2)}\n`,
  );
  const calls = callCount(f);
  fakeReviewer(f, CLEAN);
  assertStopped(review(f), "suppression-unchecked");
  assert.equal(callCount(f), calls);
  assert.equal((launchRecord(worktreeOf(f)) as Stored).reviews.length, 1);
});

test("a rerun proof that writes into the worktree stops the review with tree-changed before any review starts", () => {
  const f = proofImplemented();
  const marker = join(worktreeOf(f), "MARKER");
  const written = join(worktreeOf(f), "WRITTEN.md");
  const proof = {
    kind: "test",
    path: "writes.test.ts",
    content: `import { existsSync, writeFileSync } from "node:fs";\nimport { expect, test } from "bun:test";\ntest("writes once marked", () => {\n  if (existsSync(${JSON.stringify(marker)})) writeFileSync(${JSON.stringify(written)}, "x");\n  expect(1).toBe(2);\n});\n`,
    rule: "",
  };
  firstRound(f, [finding(SCOPE_LINE, proof)]);
  repaired(f, "echo marked > MARKER\n");
  const calls = callCount(f);
  fakeReviewer(f, CLEAN);
  assertStopped(review(f), "tree-changed");
  assert.equal(callCount(f), calls);
  assert.equal((launchRecord(worktreeOf(f)) as Stored).reviews.length, 1);
});

const SCOPED_RULE =
  "id: scoped\nlanguage: TypeScript\nrule:\n  any:\n    - pattern: n * 2\n    - pattern: console.log(1)\n";
const SCOPED = { kind: "ast-grep", path: "", content: "", rule: SCOPED_RULE };
const CALC_MATCH = { file: "calc.ts", text: "n * 2", line: 1, end_line: 1 };
const A_MATCH = { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 };

test("an in-scope finding keeps in_scope and out_of_scope in launch.json, passes in_scope to the repair, and is fixed in the next round when only the out-of-scope match remains", () => {
  const f = proofImplemented();
  const [first] = firstRound(f, [finding("", SCOPED)]).required;
  assert.equal(first.basis, "in-scope");
  assert.deepEqual(
    [first.in_scope, first.out_of_scope],
    [[CALC_MATCH], [A_MATCH]],
  );
  assert.deepEqual(lastReview(f).pending, [first]);
  repaired(
    f,
    "printf 'export const double = (n: number): number => n + n;\\n' > calc.ts\n",
  );
  const repairPromptLine = readFileSync(join(f.logs, "repair-stdin"), "utf8")
    .split("\n")
    .find((line) => line.includes('"key":"1-self-1"'));
  assert.ok(
    repairPromptLine?.includes(`"in_scope":${JSON.stringify([CALC_MATCH])}`),
    repairPromptLine,
  );
  assert.ok(!repairPromptLine?.includes("out_of_scope"), repairPromptLine);
  const out = nextRound(f);
  assert.deepEqual(
    out.rechecks.map(({ key, state }) => [key, state]),
    [["1-self-1", "fixed"]],
  );
  assert.deepEqual(out.required, []);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(summary.review_gaps, []);
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map(
      ({ key, kind, matches }) => [key, kind, matches],
    ),
    [["1-self-1", "out-of-scope", [A_MATCH]]],
  );
  const rechecked = callOf(f, "self")
    .stdin.split("\n")
    .find((line) => line.includes('"key":"1-self-1"'));
  assert.ok(
    rechecked?.includes(`"in_scope":${JSON.stringify([CALC_MATCH])}`),
    rechecked,
  );
});

test("an in-scope finding whose in-scope match the repair left is open, stays required, and is shown to the reviews with its in_scope", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", SCOPED)]);
  repaired(f, UNRELATED_EDIT);
  const out = nextRound(f);
  assert.equal(out.rechecks[0].state, "open");
  assert.ok(
    out.rechecks[0].reason.includes('calc.ts:1: "n * 2"'),
    out.rechecks[0].reason,
  );
  assert.deepEqual(
    out.required.map((entry) => [entry.key, entry.in_scope]),
    [["1-self-1", [CALC_MATCH]]],
  );
});

const BUNDLED_AST_GREP = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "node_modules",
  "@ast-grep",
  "cli",
  "ast-grep",
);

const countingAstGrep = (f: Fixture): { path: string; log: string } => {
  const path = join(f.root, "counting-ast-grep");
  const log = join(f.logs, "function-scans");
  const runner =
    readFileSync(BUNDLED_AST_GREP).subarray(0, 2).toString("latin1") === "#!"
      ? `"${process.execPath}" "${BUNDLED_AST_GREP}"`
      : `"${BUNDLED_AST_GREP}"`;
  writeFileSync(
    path,
    `#!/bin/sh\nif /usr/bin/grep -q "id: function-TypeScript" "$3"; then echo scan >> "${log}"; fi\nexec ${runner} "$@"\n`,
    { mode: 0o755 },
  );
  return { path, log };
};

const withRequired = (
  f: Fixture,
  change: (entry: Record<string, unknown>) => Record<string, unknown>,
): void =>
  rewriteReview(f, -1, (last) => ({
    ...last,
    required: (last.required as Record<string, unknown>[]).map(change),
  }));

test("after launch.json is read again, the next round judges an in-scope finding by its basis, its base, and the scope found again, not by the recorded in_scope and out_of_scope", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", SCOPED)]);
  rewriteReview(f, -1, ({ decisions: _, pending, ...record }) =>
    legacyReview({ ...record, required: pending }),
  );
  withRequired(f, (entry) => ({
    ...entry,
    in_scope: [],
    out_of_scope: [CALC_MATCH, A_MATCH],
  }));
  repaired(f, UNRELATED_EDIT);
  const out = nextRound(f);
  assert.equal(out.rechecks[0].state, "open");
  assert.deepEqual(out.required, []);
  const confirmed = assertSucceeded(
    decideFinding(
      f,
      "1-self-1",
      "require",
      "The contract forbids this call here.",
    ),
  );
  assert.deepEqual(
    (confirmed.summary as Out).required.map((entry) => [
      entry.in_scope,
      entry.out_of_scope,
    ]),
    [[[CALC_MATCH], [A_MATCH]]],
  );
});

test("in one round the rechecks and the treatments share one scope, so launch.ts scans the functions once", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", SCOPED)]);
  repaired(f, UNRELATED_EDIT);
  const { path, log } = countingAstGrep(f);
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self-2", [finding("", SCOPED, "c2")]) },
  });
  const out = assertSucceeded(
    run(
      f,
      { action: "review", worktree: worktreeOf(f) },
      { LAUNCH_AST_GREP: path },
    ),
  ) as unknown as Out;
  assert.deepEqual(
    out.rechecks.map(({ state }) => state),
    ["open"],
  );
  assert.deepEqual(
    out.required.map((entry) => [entry.key, entry.basis]),
    [["1-self-1", "in-scope"]],
  );
  assert.deepEqual(readFileSync(log, "utf8").split("\n").filter(Boolean), [
    "scan",
  ]);
});

test("a repair that changes the line of an out-of-scope match brings it into scope, so the finding is open and the next required in_scope holds that match", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", SCOPED)]);
  repaired(
    f,
    "printf 'export const double = (n: number): number => n + n;\\n' > calc.ts\nprintf 'console.log(1); void 0;\\n' > a.ts\n",
  );
  const out = nextRound(f);
  assert.equal(out.rechecks[0].state, "open");
  assert.ok(
    out.rechecks[0].reason.includes('a.ts:1: "console.log(1)"'),
    out.rechecks[0].reason,
  );
  assert.deepEqual(
    out.required.map((entry) => [entry.in_scope, entry.out_of_scope]),
    [[[A_MATCH], []]],
  );
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map(({ kind }) => kind),
    ["required"],
  );
});

test("a repair that adds a line above an out-of-scope match records the match at its new line in the out_of_scope of the recheck", () => {
  const f = proofImplemented();
  firstRound(f, [finding("", SCOPED)]);
  repaired(
    f,
    "printf 'export const double = (n: number): number => n + n;\\n' > calc.ts\nprintf 'const z = 0;\\nconsole.log(1);\\n' > a.ts\n",
  );
  const out = nextRound(f);
  assert.equal(out.rechecks[0].state, "fixed");
  assert.deepEqual(out.rechecks[0].out_of_scope, [
    { ...A_MATCH, line: 2, end_line: 2 },
  ]);
  assert.deepEqual(lastReview(f).rechecks, out.rechecks);
  const summary = outputOf(
    run(f, { action: "inspect", worktree: worktreeOf(f) }),
  );
  assert.deepEqual(
    (summary.unresolved as Record<string, unknown>[]).map(
      ({ round, matches }) => [round, matches],
    ),
    [[2, out.rechecks[0].out_of_scope]],
  );
});
