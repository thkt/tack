/// <reference types="node" />
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  ISSUE,
  git,
  type Fixture,
  fixture,
  SESSION_CHANGE,
  run,
  outputOf,
  assertStopped,
  worktreeOf,
  launchPathOf,
  type Step,
  ASSESSMENTS,
  shaped,
  fakeReviewer,
  implemented,
  SELF_OPTIONAL,
  INDEPENDENT_REQUIRED,
  UNQUOTED,
  rewriteLaunch,
  REJECTED,
  REPAIR_REPLY,
  EDIT_FILE,
  fakeRepairer,
  repair,
  rejected,
  judging,
  allStates,
  reviewOut,
  lastReview,
  fakeRounds,
  roundCalls,
  launchFile,
  holdersOf,
  BRANCH,
  acceptedWithChanges,
  launchRecord,
  committed,
  publishedOnce,
  stacked,
  writeBody,
  bodyFileOf,
  expectedBody,
  headOf,
  bodyText,
  rewriteLastIndependent,
  useLaunchFixture,
} from "./_launch-fixture.ts";

useLaunchFixture();

const homeOf = (f: Fixture): string => mkdtempSync(join(f.root, "home-"));

test("body on an accepted and committed worktree writes the body to pr-body.md in the gate directory, returns the eleven fields in order, starts no claude, and keeps launch.json and HEAD", () => {
  const f = committed();
  fakeRounds(f, {});
  const before = launchFile(f);
  const head = headOf(f);
  const result = writeBody(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const text = expectedBody({ commit: head });
  assert.deepEqual(Object.entries(outputOf(result)), [
    ["action", "body"],
    ["ok", true],
    ["issue", ISSUE],
    ["repository", "owner/repo"],
    ["branch", BRANCH],
    ["commit", head],
    ["tree", lastReview(f).tree],
    ["body_file", bodyFileOf(f)],
    ["body_digest", createHash("sha256").update(readFileSync(bodyFileOf(f))).digest("hex")],
    ["media", []],
    ["launch_file", launchPathOf(f)],
  ]);
  assert.equal(readFileSync(bodyFileOf(f), "utf8"), text);
  assert.equal(outputOf(result).body_digest, createHash("sha256").update(text).digest("hex"));
  assert.ok(!text.includes("## Findings and responses"));
  assert.deepEqual(roundCalls(f), []);
  assert.equal(launchFile(f), before);
  assert.equal(headOf(f), head);
  assert.deepEqual(existsSync(holdersOf(f)) ? readdirSync(holdersOf(f)) : [], []);
});

test("body names no local check or CI check name, whatever check and ciChecks the base .dotagents.json sets", () => {
  const f = committed({ check: ["true"], ciChecks: 1 });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

test("body lists each document with a link whose path segments are URI-encoded, and each handoff step, in record order", () => {
  const f = committed();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    documents: [
      { path: "docs/a b.md", role: "proposal", reason: "first reason" },
      { path: "README.md", role: "historical", reason: "second reason" },
    ],
    handoff: ["first step", "second step"],
  }));
  const head = headOf(f);
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: head,
      documents: [
        `- [docs/a b.md](https://github.com/owner/repo/blob/${head}/docs/a%20b.md) (proposal): first reason`,
        `- [README.md](https://github.com/owner/repo/blob/${head}/README.md) (historical): second reason`,
      ],
      handoff: ["- first step", "- second step"],
    }),
  );
});

test("body lists the optional findings of the last round's independent review and leaves out those of the self review", () => {
  const f = committed(null, {
    self: { reply: shaped("self-1", [SELF_OPTIONAL]) },
    independent: { reply: shaped("ind-1", [{ ...UNQUOTED, location: "b.ts:3", condition: "c5", problem: "p5", action: "a5" }]) },
  });
  assert.equal(
    bodyText(f),
    expectedBody({ commit: headOf(f), findings: ["- concern / unproven: c5 Problem: p5 Suggested action: a5"] }),
  );
});

const CONCERN = { location: "", condition: "c7", problem: "p7", action: "a7" };

test("body labels each optional finding with its treatment, adds the reason of a proof that could not run, and leaves out a finding treated as required", () => {
  const f = committed();
  const unrunnable = (reason: string) => ({ verdict: "unrunnable", reason, output: "" });
  const failed = { verdict: "fails", output: "" };
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    findings: [1, 2, 3, 4].map((n) => ({ ...UNQUOTED, ...CONCERN, condition: `c${n}` })),
    treatments: [
      { treatment: "current-unrunnable", quote_valid: false, current: unrunnable("not-bun"), base: null },
      { treatment: "base-unrunnable", quote_valid: false, current: failed, base: unrunnable("install") },
      { treatment: "preexisting", quote_valid: false, current: failed, base: failed },
      { treatment: "proven", quote_valid: false, current: failed, base: { verdict: "passes", output: "" } },
    ],
  }));
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- concern / current-unrunnable (not-bun): c1 Problem: p7 Suggested action: a7",
        "- concern / base-unrunnable (install): c2 Problem: p7 Suggested action: a7",
        "- concern / preexisting: c3 Problem: p7 Suggested action: a7",
      ],
    }),
  );
});

test("body labels a scope-unrunnable finding with its scope reason on one line, newlines turned into blanks and internal paths omitted", () => {
  const f = committed();
  const failed = { verdict: "fails", output: "" };
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    findings: [{ ...UNQUOTED, ...CONCERN, condition: "c1" }],
    treatments: [
      { treatment: "scope-unrunnable", quote_valid: false, current: failed, base: failed, scope_reason: `git diff failed:\nfatal: bad object\r\n${worktreeOf(f)}/a.ts` },
    ],
  }));
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: ["- concern / scope-unrunnable (git diff failed: fatal: bad object (internal path omitted)): c1 Problem: p7 Suggested action: a7"],
    }),
  );
});

test("body labels the findings of a record without treatments unproven and leaves out the ones that record marked required", () => {
  const f = committed();
  rewriteLastIndependent(f, ({ treatments: _, ...independent }) => ({
    ...independent,
    findings: [
      { required: true, ...CONCERN, condition: "c1" },
      { required: false, ...CONCERN, condition: "c2" },
    ],
  }));
  assert.equal(
    bodyText(f),
    expectedBody({ commit: headOf(f), findings: ["- concern / unproven: c2 Problem: p7 Suggested action: a7"] }),
  );
});

const REPAIRED_JUDGMENTS = { "1-self-1": "fixed", "1-independent-1": "withdrawn" };

function uncommittedAfterReview(): Fixture {
  const f = acceptedWithChanges();
  git(worktreeOf(f), "reset", "-q", "--soft", String(launchRecord(worktreeOf(f)).base));
  return f;
}

function acceptedAfterRepair(roundOne: Record<string, Step> = REJECTED): Fixture {
  const f = implemented();
  fakeReviewer(f, roundOne);
  assert.equal(reviewOut(f).verdict, "rejected");
  fakeRepairer(f, EDIT_FILE + SESSION_CHANGE + REPAIR_REPLY);
  assert.equal(repair(f).status, 0);
  fakeReviewer(f, {
    self: { reply: judging("self-2", allStates("fixed")) },
    independent: { reply: judging("ind-2", REPAIRED_JUDGMENTS) },
  });
  assert.equal(reviewOut(f).verdict, "accepted");
  return f;
}

test("body lists the required findings in the order their keys first appear, with the original side and the first matching judgment in the latest independent review", () => {
  const f = acceptedAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: [...(independent.previous as unknown[]), { key: "1-self-1", state: "open", reason: "later duplicate" }],
  }));
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / quoted / fixed: ind-2 saw 1-self-1 fixed",
        "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
      ],
    }),
  );
});

test("body labels a required finding of a record without basis as review", () => {
  const f = acceptedAfterRepair();
  rewriteLaunch(f, (stored) => {
    const [first, ...rest] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map(({ basis: _, ...entry }) => entry);
    return { ...stored, reviews: [{ ...first, required }, ...rest] };
  });
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / review / fixed: ind-2 saw 1-self-1 fixed",
        "- reported by independent / review / withdrawn: ind-2 saw 1-independent-1 withdrawn",
      ],
    }),
  );
});

test("body adds a preexisting out-of-scope concern after the required findings for an in-scope finding the self review reported and a later round fixed, naming each out-of-scope match", () => {
  const f = acceptedAfterRepair();
  const outOfScope = [
    { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
    { file: "ü/é.ts", text: "console.log(1)", line: 4, end_line: 4 },
  ];
  rewriteLaunch(f, (stored) => {
    const [first, ...rest] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map((entry) =>
      entry.key === "1-self-1" ? { ...entry, basis: "in-scope", in_scope: [{ file: "b.ts", text: "console.log(1)", line: 2, end_line: 2 }], out_of_scope: outOfScope } : entry,
    );
    return { ...stored, reviews: [{ ...first, required }, ...rest] };
  });
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / in-scope / fixed: ind-2 saw 1-self-1 fixed",
        "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
        '- concern / preexisting (out of scope): p1 The proof also has 2 matches outside the changed lines and the functions that contain them, which this change leaves as they were: a.ts:1: "console.log(1)"; ü/é.ts:4: "console.log(1)".',
      ],
    }),
  );
});

test("body takes the out-of-scope matches of an in-scope finding from the recheck of the last round that judged it, so a match a repair moved shows its new line", () => {
  const f = acceptedAfterRepair();
  rewriteLaunch(f, (stored) => {
    const [first, second, ...rest] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map((entry) =>
      entry.key === "1-self-1" ? { ...entry, basis: "in-scope", in_scope: [], out_of_scope: [{ file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 }] } : entry,
    );
    const rechecks = [
      { key: "1-self-1", state: "fixed", current: { verdict: "fails", output: "" }, reason: "gone.", in_scope: [], out_of_scope: [{ file: "a.ts", text: "console.log(1)", line: 3, end_line: 3 }] },
    ];
    return { ...stored, reviews: [{ ...first, required }, { ...second, rechecks }, ...rest] };
  });
  const text = bodyText(f);
  assert.ok(text.includes('- concern / preexisting (out of scope): p1 The proof also has 1 match outside the changed lines and the functions that contain them, which this change leaves as they were: a.ts:3: "console.log(1)".'), text);
  assert.ok(!text.includes("a.ts:1:"), text);
});

test("body omits the worktree path of a required finding's judgment reason and quotes its mention and Issue number as code", () => {
  const f = acceptedAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: (independent.previous as Record<string, unknown>[]).map((judgment) =>
      judgment.key === "1-self-1" ? { ...judgment, reason: `${worktreeOf(f)}/a.ts pings @someone about #7` } : judgment,
    ),
  }));
  const text = bodyText(f);
  assert.equal(
    text,
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / quoted / fixed: (internal path omitted) pings `@someone` about `#7`",
        "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
      ],
    }),
  );
  assert.ok(!text.includes(worktreeOf(f)), text);
});

const withOutOfScope = (f: Fixture, change: Record<string, unknown>): void =>
  rewriteLaunch(f, (stored) => {
    const [first, ...rest] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map((entry) =>
      entry.key === "1-self-1" ? { ...entry, basis: "in-scope", in_scope: [], ...change } : entry,
    );
    return { ...stored, reviews: [{ ...first, required }, ...rest] };
  });

test("body omits the worktree path of an out-of-scope concern's problem and quotes the mentions and Issue numbers of its problem and its match as code", () => {
  const f = acceptedAfterRepair();
  withOutOfScope(f, {
    problem: `${worktreeOf(f)}/a.ts pings @someone about #7.`,
    out_of_scope: [{ file: "a.ts", text: "@someone #7", line: 1, end_line: 1 }],
  });
  const text = bodyText(f);
  const line = text.split("\n").find((entry) => entry.startsWith("- concern / preexisting (out of scope):"));
  assert.ok(line !== undefined, text);
  assert.ok(line.includes("(internal path omitted) pings `@someone` about `#7`."), line);
  assert.ok(line.includes('as they were: a.ts:1: "`@someone` `#7`".'), line);
  assert.ok(!text.includes(worktreeOf(f)), text);
});

test("body omits the worktree path of an out-of-scope match's text", () => {
  const f = acceptedAfterRepair();
  withOutOfScope(f, { out_of_scope: [{ file: "a.ts", text: `load("${worktreeOf(f)}/a.ts")`, line: 1, end_line: 1 }] });
  const text = bodyText(f);
  assert.ok(text.split("\n").some((entry) => entry.startsWith("- concern / preexisting (out of scope):")), text);
  assert.ok(!text.includes(worktreeOf(f)), text);
});

test("body adds no out-of-scope concern for an in-scope finding whose out_of_scope is empty", () => {
  const f = acceptedAfterRepair();
  rewriteLaunch(f, (stored) => {
    const [first, ...rest] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map((entry) =>
      entry.key === "1-self-1" ? { ...entry, basis: "in-scope", in_scope: [{ file: "b.ts", text: "x", line: 2, end_line: 2 }], out_of_scope: [] } : entry,
    );
    return { ...stored, reviews: [{ ...first, required }, ...rest] };
  });
  assert.ok(!bodyText(f).includes("out of scope"));
});

test("body uses the problem of a required finding whose judgment reason is only whitespace", () => {
  const f = acceptedAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: (independent.previous as Record<string, unknown>[]).map((judgment) =>
      judgment.key === "1-self-1" ? { ...judgment, reason: " \n " } : judgment,
    ),
  }));
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: ["- reported by self / quoted / fixed: p1", "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn"],
    }),
  );
});

test("body marks a required finding that no round judged as unjudged with its problem, and still writes the body", () => {
  const f = acceptedAfterRepair();
  rewriteLastIndependent(f, (independent) => ({ ...independent, previous: [] }));
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: ["- reported by self / quoted / unjudged: p1", "- reported by independent / quoted / unjudged: p3"],
    }),
  );
});

test("body leaves out an optional finding that only an earlier round reported", () => {
  const f = acceptedAfterRepair({
    ...REJECTED,
    independent: { reply: shaped("ind-1", [INDEPENDENT_REQUIRED, { ...UNQUOTED, location: "", condition: "c6", problem: "p6", action: "a6" }]) },
  });
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / quoted / fixed: ind-2 saw 1-self-1 fixed",
        "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
      ],
    }),
  );
});

test("body replaces paths under the worktree and the repo root, file:///, ~/, and drive paths with the omission text, and keeps a path that only shares a prefix or follows a letter", () => {
  const f = committed();
  const omitted = "(internal path omitted)";
  const code = [
    `${worktreeOf(f)}/a.ts:1`,
    `${f.repo}/README.md`,
    "file:///tmp/x",
    "~/notes.md",
    "C:\\dir\\x",
    `${f.repo}-other/x`,
    "a~/b",
    "xC:\\dir\\x",
  ].join(" ");
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  const expected = [omitted, omitted, omitted, omitted, omitted, `${f.repo}-other/x`, "a~/b", "xC:\\dir\\x"].join(" ");
  assert.equal(bodyText(f, { HOME: homeOf(f) }), expectedBody({ commit: headOf(f), code: expected }));
});

test("body replaces the worktree and the repo root after a colon, a letter, and a slash with the omission text", () => {
  const f = committed();
  const worktree = worktreeOf(f);
  const code = [
    `PATH=/usr/bin:${worktree}/bin`,
    `cwd:${f.repo}/a.ts`,
    `file:${worktree}/a.ts`,
    `file://${worktree}/a.ts`,
    `vscode://file${worktree}/a.ts`,
  ].join(" ");
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  const expected = [
    "PATH=/usr/bin:(internal path omitted)",
    "cwd:(internal path omitted)",
    "file:(internal path omitted)",
    "file://(internal path omitted)",
    "vscode://file(internal path omitted)",
  ].join(" ");
  const text = bodyText(f, { HOME: homeOf(f) });
  assert.equal(text, expectedBody({ commit: headOf(f), code: expected }));
  assert.ok(!text.includes(f.repo), text);
});

test("body replaces a path under HOME at the start and after a colon, and keeps one that only shares a prefix or follows a letter", () => {
  const f = committed();
  const home = homeOf(f);
  const code = [`${home}/.claude/skills/x.md`, `see:${home}/.bun/cache`, `${home}-other/x`, `app${home}/layout.tsx`, `https://example.com${home}/x`].join(" ");
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  const expected = ["(internal path omitted)", "see:(internal path omitted)", `${home}-other/x`, `app${home}/layout.tsx`, `https://example.com${home}/x`].join(" ");
  assert.equal(bodyText(f, { HOME: home }), expectedBody({ commit: headOf(f), code: expected }));
});

test("body keeps a path under HOME that follows a slash", () => {
  const f = committed();
  const home = homeOf(f);
  const code = `https://example.com/${home}/x`;
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  assert.equal(bodyText(f, { HOME: home }), expectedBody({ commit: headOf(f), code }));
});

test("body keeps an absolute path when HOME is the root directory", () => {
  const f = committed();
  const code = "see /etc/hosts";
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  assert.equal(bodyText(f, { HOME: "/" }), expectedBody({ commit: headOf(f), code }));
});

test("body keeps ~/ and a drive path that follow a colon", () => {
  const f = committed();
  const code = "PATH=a:~/bin cwd:C:\\dir";
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  assert.equal(bodyText(f, { HOME: homeOf(f) }), expectedBody({ commit: headOf(f), code }));
});

test("body keeps a path that extends the repo root with a dot", () => {
  const f = committed();
  const code = `${f.repo}.bak/x`;
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  assert.equal(bodyText(f, { HOME: homeOf(f) }), expectedBody({ commit: headOf(f), code }));
});

test("body keeps a path that extends the repo root with a digit", () => {
  const f = committed();
  const code = `${f.repo}2/x`;
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code } }));
  assert.equal(bodyText(f, { HOME: homeOf(f) }), expectedBody({ commit: headOf(f), code }));
});

test("body replaces a path under HOME that ends with a slash", () => {
  const f = committed();
  const home = homeOf(f);
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code: `${home}/.claude/skills/x.md` } }));
  assert.equal(bodyText(f, { HOME: `${home}/` }), expectedBody({ commit: headOf(f), code: "(internal path omitted)" }));
});

test("body quotes a mention, an Issue number, and a reference to an Issue of another repository from every review text as code, keeps the mention inside a URL and an email address, and leaves the Closes line as it is", () => {
  const f = committed();
  const said = (label: string) => `${label} pings @someone about #7 and thkt/tack#83, see https://www.npmjs.com/package/@types/node and user@example.com.`;
  const quoted = (label: string) => `${label} pings \`@someone\` about \`#7\` and \`thkt/tack#83\`, see https://www.npmjs.com/package/@types/node and user@example.com.`;
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    assessments: { code: said("code"), requirements: said("requirements"), tests: said("tests"), documentation: said("documentation") },
    documents: [{ path: "README.md", role: "proposal", reason: said("reason") }],
    handoff: [said("step")],
    findings: [{ ...UNQUOTED, ...CONCERN, condition: said("condition"), problem: said("problem"), action: said("action") }],
    treatments: null,
  }));
  const head = headOf(f);
  const text = bodyText(f);
  const parts = text.split("\n\n");
  assert.equal(parts[0], "Closes #42");
  for (const label of ["code", "requirements", "tests", "documentation"]) assert.ok(parts.includes(quoted(label)), `${label} in:\n${text}`);
  assert.ok(parts.includes(`- [README.md](https://github.com/owner/repo/blob/${head}/README.md) (proposal): ${quoted("reason")}`), text);
  assert.ok(parts.includes(`- ${quoted("step")}`), text);
  assert.ok(parts.includes(`- concern / unproven: ${quoted("condition")} Problem: ${quoted("problem")} Suggested action: ${quoted("action")}`), text);
});

test("body writes the NUL escape of a review text as the caret notation GitHub stores, and leaves no NUL escape", () => {
  const f = committed();
  rewriteLastIndependent(f, (independent) => ({ ...independent, assessments: { ...ASSESSMENTS, code: "keeps \\u0000list as is" } }));
  const text = bodyText(f);
  assert.ok(text.includes("keeps \\^@list as is"), text);
  assert.ok(!text.includes("\\u0000"), text);
});

test("body stops with the reason and detail publishable gives when the worktree is not prepared, not accepted, or not done, and writes no file", () => {
  const cases: [string, () => Fixture, string | null][] = [
    ["not-prepared", fixture, null],
    ["not-accepted", rejected, "worktree"],
    ["not-done", uncommittedAfterReview, "worktree"],
  ];
  for (const [reason, arrange, at] of cases) {
    const f = arrange();
    const worktree = at === null ? f.repo : worktreeOf(f);
    const expected = assertStopped(run(f, ["publishable", "--worktree", worktree]), reason);
    const out = assertStopped(writeBody(f, worktree), reason);
    assert.equal(out.action, "body", reason);
    assert.equal(out.detail, expected.detail, reason);
    const gateDir = git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "agent-gate");
    assert.ok(!existsSync(join(gateDir, "pr-body.md")), reason);
  }
});

test("body stops with no-assessments and writes no file when the last independent review lacks assessments or its handoff is a string", () => {
  const changes: [string, (independent: Record<string, unknown>) => Record<string, unknown>][] = [
    ["no assessments", ({ assessments: _, ...rest }) => rest],
    ["string handoff", (independent) => ({ ...independent, handoff: "a step" })],
  ];
  for (const [label, change] of changes) {
    const f = committed();
    rewriteLastIndependent(f, change);
    const out = assertStopped(writeBody(f), "no-assessments");
    assert.equal(out.action, "body", label);
    assert.equal(
      out.detail,
      `The last review round of ${worktreeOf(f)} has no assessments, documents, and handoff from the independent review. Call review to record them.`,
      label,
    );
    assert.ok(!existsSync(bodyFileOf(f)), label);
  }
});

test("body called twice rewrites the file with the second call's body", () => {
  const f = committed();
  bodyText(f);
  rewriteLastIndependent(f, (independent) => ({ ...independent, handoff: ["a later step"] }));
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f), handoff: ["- a later step"] }));
});

test("body succeeds on the published commit and on a commit stacked on it, with the HEAD of each as the target commit", () => {
  const once = publishedOnce();
  assert.equal(bodyText(once), expectedBody({ commit: headOf(once) }));
  const { f, published: first } = stacked();
  assert.notEqual(headOf(f), first);
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

const withRechecks = (f: Fixture, rechecks: Record<string, unknown>[], keptPrevious: string[]): void =>
  rewriteLaunch(f, (stored) => {
    const reviews = stored.reviews as Record<string, unknown>[];
    const last = reviews[reviews.length - 1];
    const independent = last.independent as Record<string, unknown>;
    const previous = (independent.previous as Record<string, unknown>[]).filter((judgment) => keptPrevious.includes(String(judgment.key)));
    return { ...stored, reviews: [...reviews.slice(0, -1), { ...last, rechecks, independent: { ...independent, previous } }] };
  });

test("body takes the state of a finding that launch.ts judged from rechecks and writes its problem followed by the recheck reason", () => {
  const f = acceptedAfterRepair();
  withRechecks(
    f,
    [
      { key: "1-self-1", state: "fixed", current: { verdict: "passes", output: "" }, reason: "proof passes now." },
      { key: "1-independent-1", state: "open", current: { verdict: "fails", output: "" }, reason: "proof still fails." },
    ],
    [],
  );
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: ["- reported by self / quoted / fixed: p1 proof passes now.", "- reported by independent / quoted / open: p3 proof still fails."],
    }),
  );
});

test("body ignores an unrunnable recheck and takes the state of that finding from the independent review of the same round", () => {
  const f = acceptedAfterRepair();
  withRechecks(f, [{ key: "1-self-1", state: "unrunnable", current: { verdict: "unrunnable", reason: "timeout", output: "" }, reason: "timeout" }], ["1-self-1", "1-independent-1"]);
  assert.equal(
    bodyText(f),
    expectedBody({
      commit: headOf(f),
      findings: [
        "- reported by self / quoted / fixed: ind-2 saw 1-self-1 fixed",
        "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
      ],
    }),
  );
});
