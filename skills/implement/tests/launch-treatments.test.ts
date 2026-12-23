/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { quoteValidIn } from "../../_lib/issue.ts";
import {
  assertStopped,
  CALC_TEST,
  callOf,
  CLEAN,
  fakeReviewer,
  type Fixture,
  git,
  implemented,
  lastReview,
  launchRecord,
  NO_PROOF,
  NEGATIVE_INPUT,
  proofImplemented,
  QUOTED,
  useLaunchFixture,
  review,
  reviewOut,
  SCOPE_LINE,
  shaped,
  signalWhileCommandWaits,
  UNQUOTED,
  worktreeOf,
  FINDING,
  testProof,
  astGrepProof,
} from "./_launch-fixture.ts";

useLaunchFixture();

const BASE_PASSES = testProof(
  "negative.test.ts",
  'test("doubles a negative number", () => expect(double(-1)).toBe(-2));',
);
const BOTH_FAIL = testProof(
  "absolute.test.ts",
  'test("doubles the absolute value of a negative number", () => expect(double(-1)).toBe(2));',
);
const CURRENT_PASSES = testProof(
  "two.test.ts",
  'test("doubles two", () => expect(double(2)).toBe(4));',
);
const NO_TESTCASE = {
  kind: "test",
  path: "empty.test.ts",
  content: "export {};\n",
  rule: "",
};
const ANY_CONSOLE = astGrepProof("console.log($A)");
const CONSOLE_ONE = astGrepProof("console.log(1)");

const SELF_FINDINGS = [
  { quote: "", proof: BASE_PASSES },
  { ...QUOTED, proof: BOTH_FAIL },
  { quote: "", proof: BOTH_FAIL },
  { ...QUOTED, proof: CURRENT_PASSES },
  { ...QUOTED, proof: NO_TESTCASE },
  { quote: "", proof: NO_TESTCASE },
  { quote: "", proof: ANY_CONSOLE },
  { quote: "", proof: CONSOLE_ONE },
  QUOTED,
  UNQUOTED,
].map((finding, index) => ({
  ...finding,
  ...FINDING,
  condition: `c${index + 1}`,
  ...(index === 0 ? NEGATIVE_INPUT : {}),
}));

const INDEPENDENT_FINDINGS = [
  { ...UNQUOTED, ...FINDING },
  { ...FINDING, ...NEGATIVE_INPUT, quote: "", proof: BASE_PASSES },
];

type Treated = {
  treatment: string;
  quote_valid: boolean;
  current: Record<string, unknown> | null;
  base: Record<string, unknown> | null;
};

type Reviewed = {
  out: {
    verdict: string;
    required: Record<string, unknown>[];
    reviews: Record<string, { treatments: Treated[] }>;
  };
  record: {
    verdict: string;
    required: Record<string, unknown>[];
    self: { treatments: Treated[] };
    independent: { treatments: Treated[] };
  };
};

let reviewed: Reviewed | null = null;

const sharedReview = (): Reviewed => {
  if (reviewed !== null) return reviewed;
  const f = proofImplemented();
  fakeReviewer(f, {
    self: { reply: shaped("self-1", SELF_FINDINGS) },
    independent: { reply: shaped("ind-1", INDEPENDENT_FINDINGS) },
  });
  const out = reviewOut(f) as unknown as Reviewed["out"];
  reviewed = { out, record: lastReview(f) as unknown as Reviewed["record"] };
  return reviewed;
};

const selfTreated = (position: number): Treated =>
  sharedReview().record.self.treatments[position - 1];

const requiredOf = (key: string): Record<string, unknown> | undefined =>
  sharedReview().record.required.find((entry) => entry.key === key);

test("a test proof that passes on the base and fails on the current tree with an empty quote is required as proven, and the round is rejected", () => {
  const { out, record } = sharedReview();
  assert.equal(out.verdict, "rejected");
  assert.equal(record.verdict, "rejected");
  const treated = selfTreated(1);
  assert.deepEqual(Object.keys(treated), [
    "treatment",
    "quote_valid",
    "current",
    "base",
  ]);
  assert.deepEqual(
    [
      treated.treatment,
      treated.quote_valid,
      treated.current?.verdict,
      treated.base?.verdict,
    ],
    ["proven", false, "fails", "passes"],
  );
  const required = requiredOf("1-self-1");
  assert.equal(required?.basis, "proven");
  assert.deepEqual(required?.proof, BASE_PASSES);
  assert.deepEqual(
    [required?.current, required?.base],
    [treated.current, treated.base],
  );
  assert.deepEqual(out.reviews.self.treatments, record.self.treatments);
});

test("a test proof that fails on both trees is required as quoted with a valid quote, and treated fails-on-both without one", () => {
  const quoted = selfTreated(2);
  assert.deepEqual(
    [
      quoted.treatment,
      quoted.quote_valid,
      quoted.current?.verdict,
      quoted.base?.verdict,
    ],
    ["quoted", true, "fails", "fails"],
  );
  assert.equal(requiredOf("1-self-2")?.basis, "quoted");
  assert.equal(requiredOf("1-self-2")?.quote, SCOPE_LINE);
  const unquoted = selfTreated(3);
  assert.deepEqual(
    [unquoted.treatment, unquoted.current?.verdict, unquoted.base?.verdict],
    ["fails-on-both", "fails", "fails"],
  );
  assert.equal(requiredOf("1-self-3"), undefined);
});

test("a proof that passes on the current tree is treated not-shown with a valid quote, is also measured on the base, and is not required", () => {
  const treated = selfTreated(4);
  assert.deepEqual(
    [
      treated.treatment,
      treated.quote_valid,
      treated.current?.verdict,
      treated.base?.verdict,
    ],
    ["not-shown", true, "passes", "passes"],
  );
  assert.equal(requiredOf("1-self-4"), undefined);
});

test("a proof that cannot run on the current tree is required as quoted with a valid quote and treated current-unrunnable without one, and both record base results", () => {
  const quoted = selfTreated(5);
  assert.deepEqual(
    [
      quoted.treatment,
      quoted.current?.verdict,
      quoted.current?.reason,
      quoted.base?.reason,
    ],
    ["quoted", "unrunnable", "no-testcase", "no-testcase"],
  );
  assert.equal(requiredOf("1-self-5")?.basis, "quoted");
  const unquoted = selfTreated(6);
  assert.deepEqual(
    [unquoted.treatment, unquoted.current?.verdict, unquoted.base?.verdict],
    ["current-unrunnable", "unrunnable", "unrunnable"],
  );
  assert.equal(requiredOf("1-self-6"), undefined);
});

test("an ast-grep proof matching what the change added stays nonmandatory with the base match of a.ts, and one matching only what the base had is out-of-scope", () => {
  const added = selfTreated(7);
  assert.equal(added.treatment, "proven");
  assert.deepEqual(added.base?.matches, [
    { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
  ]);
  assert.equal(requiredOf("1-self-7"), undefined);
  assert.equal(selfTreated(8).treatment, "out-of-scope");
  assert.equal(requiredOf("1-self-8"), undefined);
});

test("a finding with no proof is required as quoted with a valid quote and treated unproven with an empty one", () => {
  assert.deepEqual(selfTreated(9), {
    treatment: "quoted",
    quote_valid: true,
    current: null,
    base: null,
  });
  assert.equal(requiredOf("1-self-9")?.basis, "quoted");
  assert.deepEqual(selfTreated(10), {
    treatment: "unproven",
    quote_valid: false,
    current: null,
    base: null,
  });
});

test("the key of a required finding counts every finding of its review, so only the second independent finding being required gives 1-independent-2", () => {
  assert.deepEqual(
    sharedReview().record.required.map((entry) => entry.key),
    ["1-self-1", "1-self-2", "1-self-5", "1-self-9", "1-independent-2"],
  );
});

for (const jobs of [1, 3]) {
  test(
    "review shares matching reproductions and limits concurrent measurements to " +
      jobs,
    () => {
      const f = proofImplemented();
      const source = `
import {appendFileSync,readFileSync} from "node:fs";
const log=process.env.LOGS+"/proof-events";
const id=import.meta.file+" "+double(-1);
test("negative",()=>{
  appendFileSync(log,"start "+id+"\\n");
  const end=Date.now()+2000;
  while(readFileSync(log,"utf8").trim().split("\\n").length<${jobs} && Date.now()<end) Bun.sleepSync(10);
  appendFileSync(log,"end "+id+"\\n");
  expect(double(-1)).toBe(-2);
});
`;
      const first = {
        ...FINDING,
        ...NEGATIVE_INPUT,
        quote: "",
        proof: testProof("first.test.ts", source),
      };
      const second = {
        ...first,
        condition: "other",
        proof: testProof("second.test.ts", source),
      };
      fakeReviewer(f, {
        self: { reply: shaped("self-1", [first, second]) },
        independent: {
          reply: shaped("ind-1", [{ ...first, ...QUOTED, proof: first.proof }]),
        },
      });
      const result = review(f, {}, { LAUNCH_TEST_JOBS: String(jobs) });
      assert.equal(result.status, 0, result.stdout);
      const events = readFileSync(join(f.logs, "proof-events"), "utf8")
        .trim()
        .split("\n");
      const active = new Set<string>();
      const seen: string[] = [];
      let peak = 0;
      for (const event of events) {
        const [op, file, value] = event.split(" ");
        const id = file + " " + value;
        if (op === "start") {
          seen.push(id);
          active.add(id);
          peak = Math.max(peak, active.size);
        } else assert.ok(active.delete(id));
      }
      assert.deepEqual(seen.sort(), [
        "first.test.ts -2",
        "first.test.ts 0",
        "second.test.ts -2",
        "second.test.ts 0",
      ]);
      assert.equal(peak, jobs);
      assert.equal(active.size, 0);
      const { self, independent } = lastReview(
        f,
      ) as unknown as Reviewed["record"];
      assert.equal(self.treatments[0].treatment, "proven");
      assert.equal(independent.treatments[0].treatment, "quoted");
      assert.deepEqual(
        self.treatments[0].current,
        independent.treatments[0].current,
      );
    },
  );
}

test("a test proof at the path of a tracked file runs over it in the expanded tree and leaves the worktree file and HEAD as they were", () => {
  const f = proofImplemented();
  const head = git(worktreeOf(f), "rev-parse", "HEAD");
  const proof = {
    kind: "test",
    path: "calc.test.ts",
    content: 'import { test } from "bun:test";\ntest("replaced", () => {});\n',
    rule: "",
  };
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self-1", [{ quote: "", proof, ...FINDING }]) },
  });
  reviewOut(f);
  assert.equal(
    readFileSync(join(worktreeOf(f), "calc.test.ts"), "utf8"),
    CALC_TEST,
  );
  assert.equal(git(worktreeOf(f), "rev-parse", "HEAD"), head);
  const [treated] = (
    lastReview(f) as unknown as { self: { treatments: Treated[] } }
  ).self.treatments;
  assert.deepEqual(
    [treated.treatment, treated.current?.verdict],
    ["not-shown", "passes"],
  );
});

test("a proof that writes into the worktree stops the review with tree-changed and adds no record", () => {
  const f = proofImplemented();
  const before = launchRecord(worktreeOf(f));
  const target = join(worktreeOf(f), "WRITTEN.md");
  const proof = {
    kind: "test",
    path: "writes.test.ts",
    content: `import { writeFileSync } from "node:fs";\nimport { test } from "bun:test";\ntest("writes", () => writeFileSync(${JSON.stringify(target)}, "x"));\n`,
    rule: "",
  };
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self-1", [{ quote: "", proof, ...FINDING }]) },
  });
  assertStopped(review(f), "tree-changed");
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

const INVALID_FINDINGS = [
  { quote: "", proof: { kind: "test", path: "x.ts", content: "c", rule: "" } },
  { quote: "", proof: { kind: "script", path: "", content: "", rule: "" } },
  { quote: SCOPE_LINE.slice(0, 10), proof: NO_PROOF },
].map((finding) => ({ ...finding, ...FINDING }));

const askedAgain = (f: Fixture): string => callOf(f, "again-ind-1").stdin;

test("a review whose proof path lacks .test., whose proof kind is unknown, or whose quote is part of a line is asked once more naming each finding, and the valid reply is used", () => {
  const f = implemented();
  fakeReviewer(f, {
    self: CLEAN.self,
    independent: { reply: shaped("ind-1", INVALID_FINDINGS) },
    "again-ind-1": CLEAN.independent,
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  const asked = askedAgain(f);
  for (const word of [
    "finding 1",
    "`.test.`",
    "finding 2",
    "`proof.kind`",
    "finding 3",
    "`quote`",
  ])
    assert.ok(asked.includes(word), `${word} in ${asked}`);
});

test("a review that gives the invalid findings again stops with review-failed and adds no record", () => {
  const f = implemented();
  const before = launchRecord(worktreeOf(f));
  const reply = shaped("ind-1", INVALID_FINDINGS);
  fakeReviewer(f, {
    self: CLEAN.self,
    independent: { reply },
    "again-ind-1": { reply },
  });
  assertStopped(review(f), "review-failed");
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("SIGTERM to launch.ts during review ends the process group of the running proof and leaves no launch-proof- directory", async () => {
  const f = proofImplemented();
  const pids = join(f.logs, "proof-pids");
  const proofDir = mkdtempSync(join(f.root, "proof-dir-"));
  const proof = {
    kind: "test",
    path: "waits.test.ts",
    content: `import { appendFileSync } from "node:fs";\nimport { test } from "bun:test";\ntest("waits", async () => {\n  appendFileSync(${JSON.stringify(pids)}, process.pid + "\\n");\n  await new Promise((wake) => setTimeout(wake, 60_000));\n}, 120_000);\n`,
    rule: "",
  };
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self-1", [{ quote: "", proof, ...FINDING }]) },
  });
  const ended = await signalWhileCommandWaits(
    f,
    { action: "review", worktree: worktreeOf(f) },
    "proof-pids",
    1,
    { LAUNCH_PROOF_DIR: proofDir },
  );
  assert.equal(ended.code, 143);
  assert.equal(ended.stdout, "");
  assert.deepEqual(ended.survivors, []);
  assert.deepEqual(
    readdirSync(proofDir).filter((name) => name.startsWith("launch-proof-")),
    [],
  );
});

const BODY = `## 今の動作

- current line

## 範囲

1. scope item
   - nested item

\`\`\`text
# not a heading
code line
\`\`\`

| 列 | 値 |
| --- | --- |
| a | b |

after code line

### 小見出し

sub line

## 範囲に入れないもの

- out of scope

## 範囲外

- outside

## 完了条件と検証方法

1. done item
`;

test("a quote is valid when it equals a scope line apart from the list marker, a line of a section starting with 完了条件, a code block line, a whole table row, or a line under a lower heading", () => {
  for (const quote of [
    "scope item",
    "- scope item",
    "nested item",
    "done item",
    "code line",
    "# not a heading",
    "| a | b |",
    "sub line",
    "after code line",
  ]) {
    assert.equal(quoteValidIn(BODY, quote), true, quote);
  }
});

test("a quote is invalid when it is part of a line, a line of 範囲に入れないもの, 範囲外, or 今の動作, a fence line, a table header row or separator, a heading, or empty", () => {
  for (const quote of [
    "scope",
    "out of scope",
    "outside",
    "current line",
    "```text",
    "| 列 | 値 |",
    "| --- | --- |",
    "### 小見出し",
    "小見出し",
    "",
    "  ",
  ]) {
    assert.equal(quoteValidIn(BODY, quote), false, quote);
  }
});

test("a quote is compared against lines of a body that ends its lines with CRLF", () => {
  assert.equal(quoteValidIn(BODY.replaceAll("\n", "\r\n"), "scope item"), true);
});
