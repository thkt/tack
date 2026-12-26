import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  CLEAN,
  CHANGED_BODY,
  fakeClaude,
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
  rewriteReview,
  legacyReview,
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
  assertUnlocked,
  BRANCH,
  acceptedWithChanges,
  launchRecord,
  logLines,
  PUBLISHED,
  reviewedEdit,
  committed,
  publishedOnce,
  stacked,
  writeBody,
  expectedBody,
  headOf,
  bodyText,
  publicationReply,
  reused,
  useLaunchFixture,
  sha256,
} from "./_launch-fixture.ts";

useLaunchFixture();

const homeOf = (f: Fixture): string => mkdtempSync(join(f.root, "home-"));

test("body on an accepted and committed worktree returns the cached body and its digest without writing a file, starts no claude, and keeps launch.json and HEAD", () => {
  const f = committed();
  fakeRounds(f, {});
  const before = launchFile(f);
  const head = headOf(f);
  const result = writeBody(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const text = expectedBody({ commit: head });
  const fields = outputOf(result);
  assert.deepEqual(Object.entries(fields), [
    ["action", "body"],
    ["ok", true],
    ["issue", ISSUE],
    ["repository", "owner/repo"],
    ["branch", BRANCH],
    ["commit", head],
    ["tree", lastReview(f).tree],
    ["body", text],
    ["body_digest", sha256(text)],
    ["media", []],
    ["launch_file", launchPathOf(f)],
  ]);
  assert.ok(!existsSync(join(dirname(launchPathOf(f)), "pr-body.md")));
  assert.ok(!text.includes("## Findings and responses"));
  assert.deepEqual(roundCalls(f), []);
  assert.equal(launchFile(f), before);
  assert.equal(headOf(f), head);
  assertUnlocked(f);
});

test("body names no local check or CI check name, whatever check and ciChecks the base .dotagents.json sets", () => {
  const f = committed({ check: ["true"], ciChecks: 1 });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

test("body lists each document with a link whose path segments are URI-encoded, and each handoff step, in record order", () => {
  const f = implemented("mkdir docs && echo text > 'docs/a b.md'\n");
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  publicationReply(f, (independent) => ({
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

test("body omits optional findings from both reviews", () => {
  const f = committed(null, {
    self: { reply: shaped("self-1", [SELF_OPTIONAL]) },
    independent: {
      reply: shaped("ind-1", [
        {
          ...UNQUOTED,
          location: "b.ts:3",
          condition: "c5",
          problem: "p5",
          action: "a5",
        },
      ]),
    },
  });
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

const CONCERN = { location: "", condition: "c7", problem: "p7", action: "a7" };

test("body omits optional treatments and failure reasons", () => {
  const f = committed();
  rewriteReview(f, -1, legacyReview);
  const unrunnable = (reason: string) => ({
    verdict: "unrunnable",
    reason,
    output: "",
  });
  const failed = { verdict: "fails", output: "" };
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    findings: [1, 2, 3, 4, 5].map((n) => ({
      ...UNQUOTED,
      ...CONCERN,
      condition: `c${n}`,
    })),
    treatments: [
      {
        treatment: "scope-unrunnable",
        quote_valid: false,
        current: failed,
        base: failed,
        scope_reason: `git diff failed:\nfatal: bad object\r\n${worktreeOf(f)}/a.ts`,
      },
      {
        treatment: "current-unrunnable",
        quote_valid: false,
        current: unrunnable("not-bun"),
        base: null,
      },
      {
        treatment: "base-unrunnable",
        quote_valid: false,
        current: failed,
        base: unrunnable("install"),
      },
      {
        treatment: "fails-on-both",
        quote_valid: false,
        current: failed,
        base: failed,
      },
      {
        treatment: "proven",
        quote_valid: false,
        current: failed,
        base: { verdict: "passes", output: "" },
      },
    ],
  }));
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

const REPAIRED_JUDGMENTS = {
  "1-self-1": "fixed",
  "1-independent-1": "withdrawn",
};

function uncommittedAfterReview(): Fixture {
  const f = acceptedWithChanges();
  git(
    worktreeOf(f),
    "reset",
    "-q",
    "--soft",
    String(launchRecord(worktreeOf(f)).base),
  );
  return f;
}

const acceptedAfterRepair = reused(
  "acceptedAfterRepair",
  (roundOne: Record<string, Step> = REJECTED): Fixture => {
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
  },
);

test("an agreement change during publication discards the reply and keeps both reviews", () => {
  const f = acceptedWithChanges();
  const before = launchRecord(worktreeOf(f));
  const reply = {
    type: "result",
    session_id: "body",
    structured_output: PUBLISHED,
  };
  fakeClaude(
    f,
    `echo '${JSON.stringify(CHANGED_BODY)}' > "$LOGS/gh-reply.json"\necho '${JSON.stringify(reply)}'\n`,
  );
  assertStopped(writeBody(f), "requirements-changed");
  assert.deepEqual(launchRecord(worktreeOf(f)), before);
});

test("resume retries only publication after repair, reuses the result and invalidates it on another tree", () => {
  const f = acceptedAfterRepair();
  const worktree = worktreeOf(f);
  const before = launchRecord(worktree).reviews as Record<string, unknown>[];
  assert.deepEqual(
    before.map((record) => record.verdict),
    ["rejected", "accepted"],
  );
  assert.deepEqual(
    before.map(
      (record) => (record.independent as Record<string, unknown>).verified,
    ),
    ["ind-1 checked", "ind-2 checked"],
  );
  assert.deepEqual(logLines(f, "body-inputs"), []);
  publicationReply(f, () => ({}));
  const resume = () => run(f, ["resume", worktree]);
  assertStopped(resume(), "no-assessments");
  assert.deepEqual(launchRecord(worktree).reviews, before);
  publicationReply(f, () => PUBLISHED);
  const first = outputOf(resume());
  assert.equal(first.ok, true, String(first.detail));
  const usage = (
    outputOf(run(f, ["resume", worktree, "--inspect", "local"])).summary as {
      usage_history: { action: string }[];
    }
  ).usage_history;
  assert.equal(usage.filter((row) => row.action === "body").length, 2);
  assert.equal(outputOf(resume()).body, first.body);
  assert.deepEqual(launchRecord(worktree).reviews, before);
  const calls = logLines(f, "body-inputs");
  assert.equal(calls.length, 2);
  assert.match(calls[1], /ind-2 checked/);
  assert.match(calls[1], /self-2 checked/);
  assert.doesNotMatch(calls[1], /ind-1 checked/);
  reviewedEdit(f, "another tree\n");
  assert.notEqual(bodyText(f), first.body);
  assert.equal(logLines(f, "body-inputs").length, 3);
});

function rewriteLastIndependent(
  f: Fixture,
  change: (review: Record<string, unknown>) => Record<string, unknown>,
) {
  rewriteReview(f, -1, (record) => ({
    ...record,
    independent: change(record.independent as Record<string, unknown>),
  }));
}

function legacyAfterRepair() {
  const f = acceptedAfterRepair();
  rewriteReview(f, 0, legacyReview);
  rewriteReview(f, 1, legacyReview);
  return f;
}

function assertFindings(f: Fixture, findings: string[]): string {
  const text = bodyText(f);
  assert.equal(text, expectedBody({ commit: headOf(f), findings }));
  return text;
}

const repairedFindings = (basis = "quoted") => [
  `- reported by self / ${basis} / fixed: ind-2 saw 1-self-1 fixed`,
  `- reported by independent / ${basis} / withdrawn: ind-2 saw 1-independent-1 withdrawn`,
];

test("a pre-split accepted review can recover its original body without generation", () => {
  const f = acceptedWithChanges();
  rewriteReview(f, -1, legacyReview);
  rewriteLastIndependent(f, (review) => ({ ...review, ...PUBLISHED }));
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
  assert.deepEqual(logLines(f, "body-inputs"), []);
});

test("body lists the required findings in the order their keys first appear, with the original side and refuses a contradictory open judgment", () => {
  const f = legacyAfterRepair();
  assertFindings(f, repairedFindings());
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: [
      ...(independent.previous as unknown[]),
      { key: "1-self-1", state: "open", reason: "later duplicate" },
    ],
  }));
  assertStopped(writeBody(f), "review-inconsistent");
});

test("body labels a required finding of a record without basis as review", () => {
  const f = legacyAfterRepair();
  rewriteReview(f, 0, (first) => {
    const required = (first.required as Record<string, unknown>[]).map(
      ({ basis: _, ...entry }) => entry,
    );
    return { ...first, required };
  });
  assertFindings(f, repairedFindings("review"));
});

test("body includes required fixes and omits their out-of-scope matches", () => {
  const f = legacyAfterRepair();
  const outOfScope = [
    { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
    { file: "ü/é.ts", text: "console.log(1)", line: 4, end_line: 4 },
  ];
  rewriteReview(f, 0, (first) => {
    const required = (first.required as Record<string, unknown>[]).map(
      (entry) =>
        entry.key === "1-self-1"
          ? {
              ...entry,
              basis: "in-scope",
              in_scope: [
                { file: "b.ts", text: "console.log(1)", line: 2, end_line: 2 },
              ],
              out_of_scope: outOfScope,
            }
          : entry,
    );
    return { ...first, required };
  });
  assertFindings(f, [
    "- reported by self / in-scope / fixed: ind-2 saw 1-self-1 fixed",
    "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
  ]);
});

test("body keeps the recheck result and omits the moved out-of-scope match", () => {
  const f = legacyAfterRepair();
  rewriteLaunch(f, (stored) => {
    const [first, second, ...rest] = stored.reviews as Record<
      string,
      unknown
    >[];
    const match = {
      file: "a.ts",
      text: "console.log(1)",
      line: 1,
      end_line: 1,
    };
    const moved = { ...match, line: 3, end_line: 3 };
    const removed = { ...match, file: "b.ts" };
    const base = { verdict: "fails", output: "", matches: [match, removed] };
    const proof = {
      kind: "ast-grep",
      path: "",
      content: "",
      rule: "id: log\nlanguage: TypeScript\nrule:\n  pattern: console.log(1)",
    };
    const required = (first.required as Record<string, unknown>[]).map(
      (entry) =>
        entry.key === "1-self-1"
          ? {
              ...entry,
              basis: "in-scope",
              proof,
              base,
              current: base,
              in_scope: [removed],
              out_of_scope: [match],
            }
          : entry,
    );
    const rechecks = [
      {
        key: "1-self-1",
        state: "fixed",
        current: { ...base, matches: [moved] },
        reason: "gone.",
        in_scope: [],
        out_of_scope: [moved],
      },
    ];
    return {
      ...stored,
      reviews: [{ ...first, required }, { ...second, rechecks }, ...rest],
    };
  });
  const text = bodyText(f);
  assert.ok(text.includes("p1 gone."), text);
  assert.ok(!text.includes("console.log"), text);
});

test("body omits the worktree path of a required finding's judgment reason and quotes its mention and Issue number as code", () => {
  const f = legacyAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: (independent.previous as Record<string, unknown>[]).map(
      (judgment) =>
        judgment.key === "1-self-1"
          ? {
              ...judgment,
              reason: `${worktreeOf(f)}/a.ts pings @someone about #7`,
            }
          : judgment,
    ),
  }));
  const text = assertFindings(f, [
    "- reported by self / quoted / fixed: (internal path omitted) pings `@someone` about `#7`",
    "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
  ]);
  assert.ok(!text.includes(worktreeOf(f)), text);
});

const withOutOfScope = (f: Fixture, change: Record<string, unknown>): void =>
  rewriteReview(f, 0, (first) => {
    const required = (first.required as Record<string, unknown>[]).map(
      (entry) =>
        entry.key === "1-self-1"
          ? { ...entry, basis: "in-scope", in_scope: [], ...change }
          : entry,
    );
    return { ...first, required };
  });

test("body leaves the out-of-scope problem and match out of the public judgment", () => {
  const f = legacyAfterRepair();
  withOutOfScope(f, {
    problem: `${worktreeOf(f)}/a.ts pings @someone about #7.`,
    out_of_scope: [{ file: "a.ts", text: "@someone #7", line: 1, end_line: 1 }],
  });
  const text = bodyText(f);
  assert.ok(!text.includes("@someone"), text);
  assert.ok(!text.includes(worktreeOf(f)), text);
});

test("body omits the worktree path of an out-of-scope match's text", () => {
  const f = legacyAfterRepair();
  withOutOfScope(f, {
    out_of_scope: [
      {
        file: "a.ts",
        text: `load("${worktreeOf(f)}/a.ts")`,
        line: 1,
        end_line: 1,
      },
    ],
  });
  const text = bodyText(f);
  assert.ok(!text.includes("load("), text);
  assert.ok(!text.includes(worktreeOf(f)), text);
});

test("body adds no out-of-scope concern for an in-scope finding whose out_of_scope is empty", () => {
  const f = legacyAfterRepair();
  withOutOfScope(f, {
    in_scope: [{ file: "b.ts", text: "x", line: 2, end_line: 2 }],
    out_of_scope: [],
  });
  assert.ok(!bodyText(f).includes("out of scope"));
});

test("body uses the problem of a required finding whose judgment reason is only whitespace", () => {
  const f = legacyAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: (independent.previous as Record<string, unknown>[]).map(
      (judgment) =>
        judgment.key === "1-self-1"
          ? { ...judgment, reason: " \n " }
          : judgment,
    ),
  }));
  assertFindings(f, [
    "- reported by self / quoted / fixed: p1",
    "- reported by independent / quoted / withdrawn: ind-2 saw 1-independent-1 withdrawn",
  ]);
});

test("body stops when the independent judgments for previous required findings are missing", () => {
  const f = legacyAfterRepair();
  rewriteLastIndependent(f, (independent) => ({
    ...independent,
    previous: [],
  }));
  assertStopped(writeBody(f), "review-inconsistent");
});

test("body leaves out an optional finding that only an earlier round reported", () => {
  const f = acceptedAfterRepair({
    ...REJECTED,
    independent: {
      reply: shaped("ind-1", [
        INDEPENDENT_REQUIRED,
        {
          ...UNQUOTED,
          location: "",
          condition: "c6",
          problem: "p6",
          action: "a6",
        },
      ]),
    },
  });
  assertFindings(f, repairedFindings());
});

const omitted = "(internal path omitted)";
type PathCase = [
  string,
  (repo: string, worktree: string, home: string) => [string, string?, string?],
];

const pathCases: PathCase[] = [
  [
    "omits local paths but keeps prefix matches and paths after letters",
    (repo, tree) => [
      `${tree}/a.ts:1 ${repo}/README.md file:///tmp/x ~/notes.md C:\\dir\\x ${repo}-other/x a~/b xC:\\dir\\x`,
      `${omitted} ${omitted} ${omitted} ${omitted} ${omitted} ${repo}-other/x a~/b xC:\\dir\\x`,
    ],
  ],
  [
    "omits repository and worktree paths after colons and slashes",
    (repo, tree) => [
      `PATH=/usr/bin:${tree}/bin cwd:${repo}/a.ts file:${tree}/a.ts file://${tree}/a.ts vscode://file${tree}/a.ts`,
      `PATH=/usr/bin:${omitted} cwd:${omitted} file:${omitted} file://${omitted} vscode://file${omitted}`,
    ],
  ],
  [
    "omits HOME at a word boundary but keeps prefixes and URLs",
    (_, __, home) => [
      `${home}/.claude/skills/x.md see:${home}/.bun/cache ${home}-other/x app${home}/layout.tsx https://example.com${home}/x`,
      `${omitted} see:${omitted} ${home}-other/x app${home}/layout.tsx https://example.com${home}/x`,
    ],
  ],
  [
    "keeps HOME after a slash",
    (_, __, home) => [`https://example.com/${home}/x`],
  ],
  [
    "keeps absolute paths when HOME is root",
    () => ["see /etc/hosts", undefined, "/"],
  ],
  [
    "keeps ~/ and a drive path after a colon",
    () => ["PATH=a:~/bin cwd:C:\\dir"],
  ],
  [
    "keeps the repository prefix followed by a dot",
    (repo) => [`${repo}.bak/x`],
  ],
  ["keeps the repository prefix followed by a digit", (repo) => [`${repo}2/x`]],
  [
    "omits HOME with a trailing slash",
    (_, __, home) => [`${home}/.claude/skills/x.md`, omitted, `${home}/`],
  ],
];

for (const [label, paths] of pathCases) {
  test(`body ${label}`, () => {
    const f = committed();
    const home = homeOf(f);
    const [code, expected = code, HOME = home] = paths(
      f.repo,
      worktreeOf(f),
      home,
    );
    publicationReply(f, (independent) => ({
      ...independent,
      assessments: { ...ASSESSMENTS, code },
    }));
    assert.equal(
      bodyText(f, { HOME }),
      expectedBody({ commit: headOf(f), code: expected }),
    );
  });
}

test("body quotes a mention, an Issue number, and a reference to an Issue of another repository from every review text as code, keeps the mention inside a URL and an email address, and leaves the Closes line as it is", () => {
  const f = committed();
  rewriteReview(f, -1, legacyReview);
  const said = (label: string) =>
    `${label} pings @someone about #7 and thkt/tack#83, see https://www.npmjs.com/package/@types/node and user@example.com.`;
  const quoted = (label: string) =>
    `${label} pings \`@someone\` about \`#7\` and \`thkt/tack#83\`, see https://www.npmjs.com/package/@types/node and user@example.com.`;
  publicationReply(f, (independent) => ({
    ...independent,
    assessments: {
      code: said("code"),
      requirements: said("requirements"),
      tests: said("tests"),
      documentation: said("documentation"),
    },
    documents: [
      { path: "README.md", role: "proposal", reason: said("reason") },
    ],
    handoff: [said("step")],
    findings: [
      {
        ...UNQUOTED,
        ...CONCERN,
        condition: said("condition"),
        problem: said("problem"),
        action: said("action"),
      },
    ],
    treatments: [
      { treatment: "unproven", quote_valid: false, current: null, base: null },
    ],
  }));
  const head = headOf(f);
  const text = bodyText(f);
  const parts = text.split("\n\n");
  assert.equal(parts[0], "Closes #42");
  for (const label of ["code", "requirements", "tests", "documentation"])
    assert.ok(parts.includes(quoted(label)), `${label} in:\n${text}`);
  assert.ok(
    parts.includes(
      `- [README.md](https://github.com/owner/repo/blob/${head}/README.md) (proposal): ${quoted("reason")}`,
    ),
    text,
  );
  assert.ok(parts.includes(`- ${quoted("step")}`), text);
  for (const label of ["condition", "problem", "action"])
    assert.ok(!text.includes(quoted(label)), text);
});

test("body writes the NUL escape of a review text as the caret notation GitHub stores, and leaves no NUL escape", () => {
  const f = committed();
  publicationReply(f, (independent) => ({
    ...independent,
    assessments: { ...ASSESSMENTS, code: "keeps \\u0000list as is" },
  }));
  const text = bodyText(f);
  assert.ok(text.includes("keeps \\^@list as is"), text);
  assert.ok(!text.includes("\\u0000"), text);
});

test("body stops with the reason and detail publishable gives when the worktree is not prepared, not accepted, or not done, and returns no body", () => {
  const cases: [string, () => Fixture, string | null][] = [
    ["not-prepared", fixture, null],
    ["not-accepted", rejected, "worktree"],
    ["not-done", uncommittedAfterReview, "worktree"],
  ];
  for (const [reason, arrange, at] of cases) {
    const f = arrange();
    const worktree = at === null ? f.repo : worktreeOf(f);
    const expected = assertStopped(
      run(f, { action: "publishable", worktree }),
      reason,
    );
    const out = assertStopped(writeBody(f, worktree), reason);
    assert.equal(out.action, "body", reason);
    assert.equal(out.detail, expected.detail, reason);
    assert.ok(!("body" in out), reason);
  }
});

test("body stops with no-assessments and returns no body when generation lacks assessments or its handoff is a string", () => {
  const changes: [
    string,
    (independent: Record<string, unknown>) => Record<string, unknown>,
  ][] = [
    ["no assessments", ({ assessments: _, ...rest }) => rest],
    [
      "string handoff",
      (independent) => ({ ...independent, handoff: "a step" }),
    ],
  ];
  for (const [label, change] of changes) {
    const f = committed();
    publicationReply(f, change);
    const out = assertStopped(writeBody(f), "no-assessments");
    assert.deepEqual((out.next as { args: string[] }).args, [
      "resume",
      worktreeOf(f),
    ]);
    assert.equal(out.action, "body", label);
    assert.ok(!("body" in out), label);
  }
});

test("body called twice returns the current review without overwriting an existing file", () => {
  const f = committed();
  const draft = join(dirname(launchPathOf(f)), "pr-body.md");
  writeFileSync(draft, "local draft");
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
  publicationReply(f, (independent) => ({
    ...independent,
    handoff: ["a later step"],
  }));
  assert.equal(
    bodyText(f),
    expectedBody({ commit: headOf(f), handoff: ["- a later step"] }),
  );
  assert.equal(readFileSync(draft, "utf8"), "local draft");
});

test("body succeeds on the published commit and on a commit stacked on it, with the HEAD of each as the target commit", () => {
  const once = publishedOnce();
  assert.equal(bodyText(once), expectedBody({ commit: headOf(once) }));
  const { f, published: first } = stacked();
  assert.notEqual(headOf(f), first);
  assert.equal(bodyText(f), expectedBody({ commit: headOf(f) }));
});

const withRechecks = (
  f: Fixture,
  rechecks: Record<string, unknown>[],
  keptPrevious: string[],
): void =>
  rewriteLaunch(f, (stored) => {
    const [first, last] = stored.reviews as Record<string, unknown>[];
    const required = (first.required as Record<string, unknown>[]).map(
      (entry) =>
        rechecks.some((check) => check.key === entry.key)
          ? {
              ...entry,
              proof: {
                kind: "test",
                path: "readme.test.ts",
                content: "expect(readme).toContain('publish_gate.ts')",
                rule: "",
              },
              current: { verdict: "fails", output: "missing" },
              base: { verdict: "fails", output: "missing" },
            }
          : entry,
    );
    const independent = last.independent as Record<string, unknown>;
    const previous = (independent.previous as Record<string, unknown>[]).filter(
      (judgment) => keptPrevious.includes(String(judgment.key)),
    );
    return {
      ...stored,
      reviews: [
        { ...first, required },
        { ...last, rechecks, independent: { ...independent, previous } },
      ],
    };
  });

test("body takes the state of a finding that launch.ts judged from rechecks and writes its problem followed by the recheck reason", () => {
  const f = legacyAfterRepair();
  withRechecks(
    f,
    [
      {
        key: "1-self-1",
        state: "fixed",
        current: { verdict: "passes", output: "" },
        reason: "proof passes now.",
      },
      {
        key: "1-independent-1",
        state: "open",
        current: { verdict: "fails", output: "" },
        reason: "proof still fails.",
      },
    ],
    [],
  );
  assertStopped(writeBody(f), "review-inconsistent");
  withRechecks(
    f,
    [
      {
        key: "1-self-1",
        state: "fixed",
        current: { verdict: "passes", output: "" },
        reason: "proof passes now.",
      },
      {
        key: "1-independent-1",
        state: "fixed",
        current: { verdict: "passes", output: "" },
        reason: "also fixed.",
      },
    ],
    [],
  );
  assertFindings(f, [
    "- reported by self / quoted / fixed: p1 proof passes now.",
    "- reported by independent / quoted / fixed: p3 also fixed.",
  ]);
});

test("body ignores an unrunnable recheck and takes the state of that finding from the independent review of the same round", () => {
  const f = legacyAfterRepair();
  withRechecks(
    f,
    [
      {
        key: "1-self-1",
        state: "unrunnable",
        current: { verdict: "unrunnable", reason: "timeout", output: "" },
        reason: "timeout",
      },
    ],
    ["1-self-1", "1-independent-1"],
  );
  assertFindings(f, repairedFindings());
});
