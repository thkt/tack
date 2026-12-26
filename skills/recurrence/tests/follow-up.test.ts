import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { diagnosticLocator, effectiveLint } from "../scripts/recurrence.ts";
import { prepareFollowUp, type FollowUpPlan } from "../scripts/follow-up.ts";
import { sha256 } from "../../implement/scripts/launch-state.ts";
import {
  fixture,
  commitToBase,
  replayFixture,
  git,
  launchEnv,
  REPO_REPLY,
  useLaunchFixture,
} from "../../implement/tests/_launch-fixture.ts";

useLaunchFixture();
const common = {
  repository: "owner/repo",
  source: 40,
  trigger: "empty input",
  impact: "duplicate work",
  scope: "parse",
  evidence: "returns [] in both versions",
};
const investigation = {
  ...common,
  kind: "investigation",
  category: "existing",
  options: "cache or remove",
} as const;

function publication() {
  const f = fixture();
  const state = join(f.logs, "state");
  const save = (entries: unknown[]) =>
    writeFileSync(state, JSON.stringify(entries));
  const entries = () => JSON.parse(readFileSync(state, "utf8"));
  save([{ number: 40, title: "Original", body: "", state: "open" }]);
  writeFileSync(
    join(f.bin, "gh"),
    `#!/bin/sh
case "$1 $2" in
  "pr list") echo '[]'; exit 0 ;;
  "pr view")
    case "$3" in
      ""|*[!0-9]*) ;;
      *) exec cat "$LOGS/history-$3" ;;
    esac ;;
esac
exec "$NODE" "$LOGS/gh.ts" "$@"
`,
  );
  writeFileSync(
    join(f.logs, "gh.ts"),
    `
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const file = process.env.LOGS + "/state";
const entries = JSON.parse(readFileSync(file));
const args = process.argv.slice(2);
const flag = name => args[args.indexOf(name) + 1];
const mode = process.env.MODE;
const show = value => console.log(JSON.stringify(value));
const [kind, action] = args;
if (kind === "repo") show({... ${JSON.stringify(REPO_REPLY)}, ...(mode === "read" && {viewerPermission:"READ"})});
else if (kind === "api") {
  if (mode === "offline") process.exit(1);
  show([entries.slice(0,1),entries.slice(1)]);
} else if (action === "create") {
  const pr = kind === "pr";
  const entry = {number: entries.length + 50, title: flag("--title"), body: readFileSync(0,"utf8"), state: "open"};
  if (pr) Object.assign(entry, {pull_request:{},isDraft:args.includes("--draft"),isCrossRepository:false,headRefName:flag("--head"),baseRefName:flag("--base"),
    headRefOid:execFileSync("git",["ls-remote","origin","refs/heads/"+flag("--head")],{encoding:"utf8"}).split("\\t")[0]});
  writeFileSync(file,JSON.stringify([...entries,entry]));
  if (mode === kind) process.exit(1);
  console.log("https://github.com/owner/repo/"+(pr?"pull":"issues")+"/"+entry.number);
} else if (kind === "pr" && action === "view") show({...entries.at(-1),state:"OPEN"});
else { writeFileSync(file,"unexpected action"); process.exit(1); }
`,
  );
  const run = (plan: FollowUpPlan, mode = "", grant?: string) => {
    const { permission, digest } = prepareFollowUp(f.repo, plan);
    const file = join(f.logs, "plan");
    writeFileSync(file, JSON.stringify(plan));
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../scripts/follow-up.ts"),
        file,
        grant ?? permission,
        digest,
      ],
      { cwd: f.repo, encoding: "utf8", env: launchEnv(f, { MODE: mode }) },
    );
    if (mode || grant !== undefined)
      assert.notEqual(result.status, 0, result.stdout);
    else {
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }
  };
  return { f, run, entries, save };
}

function evidence(before: string, tree: string, path: string) {
  const report = (failed: string[]) => [
    {
      tree: failed.length ? tree : before,
      request: {
        module: "base.txt",
        hash: sha256("base\n"),
        test: path,
        faults: [{ from: "base", to: "broken", filter: "" }],
      },
      results: [{ tests: ["empty"], failed }],
    },
  ];
  return {
    kind: "fault" as const,
    module: "base.txt",
    test: path,
    before,
    after: tree,
    initial: report([]),
    final: report(["empty"]),
  };
}

function setup() {
  const context = publication();
  const { f } = context;
  const base = git(f.repo, "rev-parse", "HEAD");
  const before = git(f.repo, "rev-parse", "HEAD^{tree}");
  const path = "parse.test.ts";
  writeFileSync(
    join(f.repo, path),
    "test('empty', () => expect(parse([])).toEqual([]));",
  );
  git(f.repo, "add", path);
  const tree = git(f.repo, "write-tree");
  const fault = evidence(before, tree, path);
  const plan = {
    ...common,
    kind: "tests" as const,
    tree,
    base,
    feedback: tree,
    retained: true,
    verified: [fault],
  };
  return { ...context, plan, fault };
}

test("recover issue and draft after lost replies, with only final additional detection and a single clean commit", () => {
  const { f, plan, fault, entries, run } = setup();
  const input = {
    ...plan,
    pending: "private pending",
    waiver: "private waiver",
    verified: [
      { ...fault, after: fault.before, module: "private reverted" },
      { ...fault, test: "private unrelated" },
      fault,
    ],
  };
  run(input, "offline");
  run(input, "read");
  run(input, "", "issue");
  assert.equal(entries().length, 1);
  run(input, "issue");
  assert.equal(entries().length, 2);
  run(input, "pr");
  run(input, "offline");
  assert.equal(entries().length, 3);
  for (let i = 0; i < 2; i++)
    assert.deepEqual(run(input), { status: "draft", issue: 51, pull: 52 });
  const data = entries();
  assert.equal(data.length, 3);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.match(
    data[2].body,
    /parse.test.ts.*additional fault.*missed → detected/,
  );
  assert.match(data[2].body, /Closes #51/);
  assert.equal(data[2].isDraft, true);
  assert.equal(
    git(f.origin, "show", "-s", "--format=%T %P", data[2].headRefOid),
    plan.tree + " " + plan.base,
  );
  run({ ...plan, source: 51, trigger: "child" }, "chain");
  assert.equal(entries().length, 3);
});

test("compare trigger, impact and scope across all pages, regardless of title", () => {
  const { f, plan, entries, save, run } = setup();
  const { facts } = prepareFollowUp(f.repo, investigation);
  const title = "Improve parse";
  const other = facts.map((_, i) => ({
    number: i + 1,
    title,
    body: facts.map((v, j) => (i === j ? v + " changed" : v)).join("\n"),
  }));
  save([
    ...entries(),
    ...other,
    {
      number: 4,
      title: "another title",
      body: facts.map((f) => "- " + f).join("\n"),
    },
  ]);
  run(plan, "offline");
  assert.deepEqual(run(plan), { status: "duplicate", numbers: [4] });
  assert.equal(entries().length, 5);
  save(entries().slice(0, -1));
  assert.equal(run(plan).status, "draft");
  assert.equal(entries().length, 6);
});

test("investigations need explicit issue scope and wait for a decision", () => {
  const { entries, run } = publication();
  for (const category of [
    "uncertain",
    "large",
    "dependency",
    "existing",
  ] as const) {
    const plan = { ...investigation, category, trigger: category };
    const n = entries().length;
    run(plan, "", "unknown");
    assert.equal(entries().length, n);
    assert.equal(run(plan).status, "awaiting-decision");
    assert.equal(run(plan).status, "awaiting-decision");
    assert.equal(entries().length, n + 1);
    assert.match(entries().at(-1).body, /cache or remove/);
  }
});

test("require final test coverage, the same injected fault, no prior detection and preserved checks", () => {
  const { f, plan, fault } = setup();
  const prepare = (p: FollowUpPlan) => prepareFollowUp(f.repo, p);
  const changed = structuredClone(fault);
  changed.final[0].request.faults[0].to = "different";
  const detected = structuredClone(fault);
  detected.initial[0].results = fault.final[0].results;
  const missed = structuredClone(fault);
  missed.final[0].results = fault.initial[0].results;
  const stale = structuredClone(fault);
  stale.final[0].tree = fault.before;
  for (const bad of [
    changed,
    detected,
    missed,
    stale,
    { ...fault, after: fault.before },
  ])
    assert.throws(() => prepare({ ...plan, verified: [bad] }));
  for (const bad of [
    { retained: false },
    { feedback: fault.before },
    { evidence: "" },
    { scope: "" },
  ])
    assert.throws(() => prepare({ ...plan, ...bad }));
  writeFileSync(join(f.repo, "base.txt"), "private");
  git(f.repo, "add", "base.txt");
  const tree = git(f.repo, "write-tree");
  assert.throws(() =>
    prepare({
      ...plan,
      feedback: tree,
      tree,
      verified: [{ ...fault, after: tree }],
    }),
  );
});

test("every published test must be a non-executable file with its own evidence", () => {
  const { f, plan, fault } = setup();
  const path = "[extra].test.ts";
  const blob = git(f.repo, "rev-parse", plan.tree + ":" + fault.test);
  const preview = (mode: string, cover: boolean) => {
    git(f.repo, "update-index", "--add", "--cacheinfo", mode, blob, path);
    const tree = git(f.repo, "write-tree");
    const verified = (cover ? [fault.test, path] : [fault.test]).map((test) =>
      evidence(fault.before, tree, test),
    );
    return prepareFollowUp(f.repo, { ...plan, tree, feedback: tree, verified });
  };
  assert.ok(preview("100644", true).body.includes(path));
  assert.throws(() => preview("100644", false));
  for (const mode of ["100755", "120000"])
    assert.throws(() => preview(mode, true));
});

test("normal mutation evidence identifies a missed key and the exact final test bytes", () => {
  const { f, plan, fault } = setup();
  const bytes = readFileSync(join(f.repo, fault.test));
  const initial = {
    key: "m1",
    module: fault.module,
    verdict: "survived",
    detected: false,
    unobserved: false,
    snapshot: {},
  };
  const final = {
    ...initial,
    verdict: "killed",
    detected: true,
    snapshot: { [fault.test]: bytes.length + ":" + sha256(bytes) },
  };
  const mutation = { ...fault, kind: "mutation" as const, initial, final };
  const preview = () =>
    prepareFollowUp(f.repo, { ...plan, verified: [mutation] });
  assert.match(preview().body, /m1 survived → killed/);
  final.snapshot[fault.test] = "old";
  assert.throws(preview);
});

test("a stale unrelated worktree leaves standalone publication available", () => {
  const { f, run, plan } = setup();
  const stale = join(f.root, "stale");
  git(f.repo, "worktree", "add", "--detach", stale);
  renameSync(stale, stale + "-moved");
  assert.equal(run(plan).status, "draft");
});

test("a linked checkout of a bare repository can prepare an investigation", () => {
  const { f } = publication();
  const path = join(f.root, "linked");
  git(f.origin, "worktree", "add", "--detach", path);
  assert.equal(prepareFollowUp(path, investigation).permission, "issue");
});

function buildHistory(violation: string) {
  const { f, run, entries } = publication();
  const commit = (path: string, value: string) => {
    writeFileSync(join(f.repo, path), value);
    git(f.repo, "add", path);
    git(f.repo, "commit", "-qm", "change " + path);
    return git(f.repo, "rev-parse", "HEAD");
  };
  const cause = "cleanup masks primary failure";
  const incidents = [11, 12].map((pr) => {
    const path = pr + ".ts";
    const before = {
      path,
      revision: commit(
        path,
        "try { run" + pr + "() } finally { " + violation + " }\n",
      ),
    };
    const after = {
      path,
      revision: commit(path, "try { run" + pr + "() } finally { close() }\n"),
    };
    return {
      pr,
      issue: pr + 10,
      before,
      after,
      confirmed: true,
      cause,
      correction: "removed throw",
    };
  });
  commitToBase(f, {
    "package.json": JSON.stringify({
      scripts: { lint: "exit 1", "check:feedback": 'test -z "$FAIL_FEEDBACK"' },
    }),
    "AGENTS.md": "Allow cleanup by default.",
    "sgconfig.yml": "ruleDirs: [rules]\n",
    "rules/a.yml": "id: first\n",
    "rules/b.yaml": "id: second\n",
  });
  return { ...f, run, entries, commit, cause, incidents };
}

const restoreHistory = replayFixture(buildHistory);

interface LintSettings {
  rules: Record<string, string>;
  categories?: Record<string, string>;
  ignorePatterns?: string[];
  overrides?: {
    files: string[];
    plugins?: readonly string[];
    rules: Record<string, string>;
  }[];
}

const file = ".oxlintrc.json";
const parentHistory = replayFixture(
  (existing: boolean, reverted: boolean, violation: string, config: string) => {
    const f = restoreHistory(violation);
    if (existing)
      f.commit("old.ts", "try { run() } finally { " + violation + " }\n");

    if (reverted)
      git(
        f.repo,
        "commit",
        "--allow-empty",
        "-qm",
        "Revert cleanup\n\nThis reverts commit " +
          f.incidents[0].after.revision +
          ".",
      );
    const base = f.commit(file, config);
    git(f.repo, "push", "origin", "HEAD:main");
    const parent = join(f.root, "parent");
    git(f.repo, "worktree", "add", "-qb", "parent", parent);
    const gate = git(parent, "rev-parse", "--git-path", "agent-gate");
    mkdirSync(gate);
    return { ...f, base, gate };
  },
);

function recurrence(
  existing = false,
  reverted = false,
  violation = "throw failure",
  settings: LintSettings = { rules: { "no-debugger": "error" } },
) {
  const f = parentHistory(
    existing,
    reverted,
    violation,
    JSON.stringify(settings),
  );
  const { base, gate, cause, run, entries } = f;

  const incidents = structuredClone(f.incidents);
  const history = Object.fromEntries(
    incidents.map((i) => [
      i.pr,
      {
        number: i.pr,
        title: "PR " + i.pr,
        url: "https://github.com/owner/repo/pull/" + i.pr,
        mergedAt: "today",
        baseRefName: "main",
        closingIssuesReferences: [
          { url: "https://github.com/owner/repo/issues/" + i.issue },
        ],
        mergeCommit: { oid: i.after.revision },
        commits: [i.before, i.after].map((v) => ({ oid: v.revision })),
      },
    ]),
  );
  const saveHistory = () => {
    for (const [pr, data] of Object.entries(history))
      writeFileSync(join(f.logs, "history-" + pr), JSON.stringify(data));
  };
  saveHistory();
  const grant = (no_publish: boolean) =>
    writeFileSync(
      join(gate, "launch.json"),
      JSON.stringify({
        repository: common.repository,
        issue: common.source,
        branch: "parent",
        base,
        base_branch: "main",
        issue_digest: sha256("issue"),
        no_publish,
      }),
    );
  grant(false);
  const plan = {
    ...common,
    kind: "rule" as const,
    cause,
    incidents,
    base,
    alternative: "adjust existing check",
    sideEffects: "unusual cleanup",
    cost: "one scan",
    unknowns: "runtime errors",
  };
  const change = (path: string, content: string) => {
    mkdirSync(join(f.repo, path, ".."), { recursive: true });
    writeFileSync(join(f.repo, path), content);
    git(f.repo, "add", path);
    return git(f.repo, "write-tree");
  };
  const rule = "no-unsafe-finally";
  const config = (level: string, key = rule) =>
    change(
      file,
      JSON.stringify({
        ...settings,
        rules: { ...settings.rules, [key]: level },
      }),
    );
  const range = { start: { line: 1, column: 1 }, end: { line: 2, column: 1 } };
  const prs = incidents.map((i) => ({
    pr: i.pr,
    before: { ...i.before, ...range },
    after: { ...i.after, ...range },
  }));
  const code = "try { run() } finally { clearTimeout(timer) }\n";
  const valid = [{ path: "ok.ts", code, revision: sha256(code), ...range }];
  const count = { rules: [{ issue: cause, prs: [11, 12] }], candidates: [] };
  const proposal = (
    rule: string,
    severity: "error" | "warning" = "error",
    configured = rule,
  ) => ({
    ...plan,
    file,
    tree: config(severity === "warning" ? "warn" : "error", configured),
    method: "lint" as const,
    severity,
    count,
    items: { issue: cause, rule, prs, valid },
  });
  const lint = proposal(rule);
  const invoke = (args: string[], extra = {}) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, "../scripts/recurrence.ts"), ...args],
      { cwd: f.repo, encoding: "utf8", env: launchEnv(f, extra) },
    );
  const verify = (candidate: FollowUpPlan, ok: boolean, extra = {}) => {
    const path = join(f.logs, "candidate");
    writeFileSync(path, JSON.stringify(candidate));
    const result = invoke(["verify", path], extra);
    assert.equal(result.status === 0, ok, result.stderr + result.stdout);
    if (ok) return prepareFollowUp(f.repo, candidate).body;
    assert.throws(() => prepareFollowUp(f.repo, candidate));
    return stripVTControlCharacters(result.stderr);
  };
  const restore = () =>
    git(f.repo, "restore", "--source=HEAD", "--staged", "--worktree", file);
  return {
    f,
    run,
    entries,
    plan,
    lint,
    proposal,
    verify,
    invoke,
    gate,
    grant,
    config,
    change,
    restore,
    history,
    saveHistory,
  };
}

const downgrade = /^AssertionError: Expected an effective increase$/m;
const overriddenRule = /^AssertionError: Overridden rule$/m;

function rejectSetting(
  rule: string,
  settings: LintSettings,
  level: "warn" | "error",
  reason: RegExp,
) {
  const root = createTempDir("lint-setting-");
  try {
    const baseline = join(root, "before.json");
    const content = JSON.stringify({
      ...settings,
      rules: { ...settings.rules, [rule]: level },
    });
    writeFileSync(baseline, JSON.stringify(settings));
    writeFileSync(join(root, ".oxlintrc.json"), content);
    assert.throws(
      () =>
        effectiveLint(
          root,
          root,
          rule,
          level === "warn" ? "warning" : "error",
          baseline,
          content,
        ),
      reason,
    );
  } finally {
    removeTempDir(root);
  }
}

const aliasedRules = [
  ["no-unused-vars", "typescript/no-unused-vars", "const unused = 1"],
  [
    "typescript/no-explicit-any",
    "@typescript-eslint/no-explicit-any",
    "use(value as any)",
  ],
  ["unicorn/no-null", "eslint-plugin-unicorn/no-null", "use(null)"],
] as const;

for (const [rule, alias, violation] of aliasedRules) {
  test("reject an effective downgrade of " + alias, () => {
    rejectSetting(
      rule,
      { rules: { [alias]: "error" } },
      "warn",
      /Expected an effective increase/,
    );
  });

  test("measure " + alias + " under its effective diagnostic ID", () => {
    const { proposal, verify } = recurrence(false, false, violation);
    assert.match(verify(proposal(alias), true), /提案/);
  });
}

for (const [rule, overridden, plugins] of [
  ...aliasedRules.map(([rule, alias]) => [rule, alias] as const),
  [
    "typescript/no-explicit-any",
    "@typescript-eslint/no-explicit-any",
    ["react"],
  ],
  ["typescript/no-explicit-any", "typescript/no-explicit-any", ["react"]],
  ["unicorn/no-null", "unicorn/no-null", []],
] as const) {
  test(`reject an override hiding ${overridden} with plugins ${JSON.stringify(plugins)}`, () => {
    const overrides = [
      { files: ["old.ts"], plugins, rules: { [overridden]: "off" } },
    ];
    rejectSetting(rule, { rules: {}, overrides }, "error", /Overridden rule/);
  });
}

test("category error and default warning cannot be proposed as new warnings", () => {
  for (const categories of [{ correctness: "error" }, undefined]) {
    rejectSetting(
      "no-unsafe-finally",
      { rules: {}, categories },
      "warn",
      /Expected an effective increase/,
    );
  }
});

test("one effective change cannot hide multiple edits or a different planned rule", () => {
  const { lint, verify, change, config } = recurrence();
  const rules = {
    "no-debugger": "error",
    "no-unsafe-finally": "error",
    "eslint/no-unsafe-finally": "error",
  };
  verify(
    { ...lint, tree: change(lint.file, JSON.stringify({ rules })) },
    false,
  );
  verify({ ...lint, tree: config("error", "no-alert") }, false);
  verify(
    {
      ...lint,
      tree: config("error"),
      items: { ...lint.items, rule: "unknown/no-unsafe-finally" },
    },
    false,
  );
});

test("an inaccessible parent launch still blocks standalone publication", () => {
  const { f, entries, gate, grant, run } = recurrence();
  grant(true);
  const parent = join(f.root, "parent");
  renameSync(parent, parent + "-moved");
  assert.throws(() => run(investigation));
  grant(false);
  assert.throws(() => run(investigation), /Cannot check/);
  assert.equal(entries().length, 1);
  writeFileSync(join(gate, "launch.json"), "{");
  assert.throws(() => run(investigation), /Unreadable/);
  grant(true);
  assert.equal(
    prepareFollowUp(f.repo, { ...investigation, source: 41 }).permission,
    "issue",
  );
});

test("non-directory metadata cannot block a valid parent or bypass publication checks", () => {
  const { f, grant, entries, run } = recurrence();
  writeFileSync(join(f.repo, ".git", "worktrees", ".DS_Store"), "metadata");
  assert.equal(prepareFollowUp(f.repo, investigation).permission, "issue");
  grant(true);
  assert.throws(() => run(investigation), /forbids/);
  assert.equal(entries().length, 1);
});

for (const [original, alias] of [
  ["no-unsafe-finally", "eslint/no-unsafe-finally"],
  ["eslint/no-unsafe-finally", "no-unsafe-finally"],
]) {
  test(
    "reject weakening " +
      original +
      " through its alias before checking reverts",
    () => {
      const { proposal, verify } = recurrence(true, true, undefined, {
        rules: { [original]: "error" },
      });
      assert.match(verify(proposal(alias, "warning"), false), downgrade);
    },
  );

  test("respect overrides for " + original + " through its alias", () => {
    const overrides = [{ files: ["other.ts"], rules: { [original]: "off" } }];
    const { proposal, verify } = recurrence(false, false, undefined, {
      rules: {},
      overrides,
    });
    assert.match(verify(proposal(alias), false), overriddenRule);
  });

  test(
    "strengthen " + original + " in place with the equivalent plan ID",
    () => {
      const { proposal, verify } = recurrence(false, false, undefined, {
        rules: { [original]: "warn" },
      });
      assert.match(verify(proposal(alias, "error", original), true), /提案/);
    },
  );
}

test("same rule name in a different plugin override is independent", () => {
  const overrides = [
    { files: ["11.ts"], rules: { "unicorn/no-lonely-if": "off" } },
  ];
  const { proposal, verify } = recurrence(
    false,
    false,
    "if (a) run(); else { if (b) stop(); }",
    { rules: {}, overrides },
  );

  assert.match(verify(proposal("no-lonely-if"), true), /提案/);
});

for (const ignored of ["old.ts", "other.ts"]) {
  test(
    "resolve ignorePatterns from the same directory when strengthening a warning with " +
      ignored +
      " ignored",
    () => {
      const { f, lint, verify } = recurrence(true, false, undefined, {
        rules: { "no-unsafe-finally": "warn" },
        ignorePatterns: [ignored],
      });
      const snapshot = () => ({
        files: readdirSync(f.repo).sort(),
        config: readFileSync(join(f.repo, lint.file), "utf8"),
      });
      const before = snapshot();
      const excluded = ignored === "old.ts";
      assert.match(verify(lint, excluded), excluded ? /既存 0件/ : /既存 1件/);
      assert.deepEqual(snapshot(), before);
    },
  );
}

test("measure proposed Oxlint settings against both fixes, independent control and existing violations", () => {
  const { lint, verify, config, change, restore, entries } = recurrence(true);
  assert.match(verify(lint, false), /既存 1件/);
  verify(
    {
      ...lint,
      tree: change(lint.file, '{"rules":{"no-unsafe-finally":"error"}}'),
    },
    false,
  );
  verify({ ...lint, tree: config("off") }, false);
  verify(
    {
      ...lint,
      tree: change(
        lint.file,
        '{"rules":{"no-debugger":"error","no-alert":"error"}}',
      ),
    },
    false,
  );
  restore();
  verify(
    {
      ...lint,
      file: "auth.ts",
      tree: change("auth.ts", "export const auth = false"),
    },
    false,
  );
  assert.equal(entries().length, 1);
});

test("only a verified warning can publish after checking the original launch in another worktree", () => {
  const { f, lint, verify, grant, config, run, entries, history, saveHistory } =
    recurrence(true, false, undefined, {
      rules: { "no-unsafe-finally": "off" },
    });
  const warning = {
    ...lint,
    severity: "warning" as const,
    tree: config("warn"),
  };
  verify(warning, false, { FAIL_FEEDBACK: "1" });
  assert.match(verify(warning, true), /既存 1件/);
  const { permission, digest } = prepareFollowUp(f.repo, warning);
  grant(true);
  const blocked = (reason: RegExp) => {
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../scripts/follow-up.ts"),
        join(f.logs, "candidate"),
        permission,
        digest,
      ],
      { cwd: f.repo, encoding: "utf8", env: launchEnv(f) },
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, reason);
    assert.equal(entries().length, 1);
  };
  blocked(/forbids/);
  assert.throws(() => prepareFollowUp(f.repo, warning), /forbids/);
  grant(false);
  history[11].baseRefName = "other";
  saveHistory();
  blocked(/Unexpected PR base/);
  history[11].baseRefName = "main";
  saveHistory();
  assert.deepEqual(run(warning), { status: "draft", issue: 51, pull: 52 });
  assert.deepEqual(run(warning), { status: "draft", issue: 51, pull: 52 });
});

test("reject false positives, a missed PR, duplicate corrections, unmerged history and stale settings", () => {
  const { f, verify, lint, config, history, saveHistory, invoke } =
    recurrence();
  const { prs, valid } = lint.items;
  const good = verify(lint, true);
  assert.match(good, /既存 0件/);
  assert.equal(
    JSON.parse(invoke(["history", "owner/repo", "11", "11", "12"]).stdout)
      .pullRequests.length,
    2,
  );
  const code = "try { clean() } finally { throw error }\n";
  assert.match(
    verify(
      {
        ...lint,
        items: {
          ...lint.items,
          valid: [{ ...valid[0], code, revision: sha256(code) }],
        },
      },
      false,
    ),
    /許容例/,
  );
  assert.match(
    verify(
      {
        ...lint,
        items: {
          ...lint.items,
          prs: [
            prs[0],
            {
              ...prs[1],
              before: { ...prs[1].before, end: { line: 1, column: 8 } },
            },
          ],
        },
      },
      false,
    ),
    /見逃し/,
  );
  const [first, second] = lint.incidents;
  for (const incidents of [
    [first],
    [first, first],
    [first, { ...second, confirmed: false }],
    [first, { ...second, cause: "other" }],
  ]) {
    verify({ ...lint, incidents }, false);
  }
  history[12].mergeCommit = {
    oid: git(
      f.repo,
      "commit-tree",
      lint.tree,
      "-p",
      lint.base,
      "-m",
      "not merged",
    ),
  };
  saveHistory();
  verify({ ...lint, alternative: "not on main" }, false);
  history[12].commits = history[11].commits;
  history[12].mergeCommit = history[11].mergeCommit;
  saveHistory();
  assert.match(
    verify(
      {
        ...lint,
        incidents: [
          first,
          { ...second, before: first.before, after: first.after },
        ],
      },
      false,
    ),
    /Duplicate correction/,
  );
  history[12].mergedAt = "";
  saveHistory();
  verify({ ...lint, alternative: "new comparison" }, false);
  assert.throws(() =>
    prepareFollowUp(f.repo, { ...lint, tree: config("off") }),
  );
});

test("reverted evidence is reported and excluded even when other edits remain", () => {
  const { invoke, verify, lint } = recurrence(false, true);
  const history = JSON.parse(
    invoke(["history", "owner/repo", "11", "12"]).stdout,
  );
  assert.deepEqual(
    history.reverts.map((r: { pullRequests: number[] }) => r.pullRequests),
    [[11]],
  );
  assert.match(verify(lint, false), /Reverted PR/);
});

function astGrepCandidate(existing: boolean) {
  const { lint, restore, verify, change } = recurrence(existing);
  restore();
  const file = "rules/cleanup.yml";
  const content =
    "id: cleanup\nlanguage: TypeScript\nseverity: error\nmessage: unsafe\nrule:\n  kind: throw_statement\n";
  const candidate = {
    ...lint,
    file,
    method: "ast-grep" as const,
    items: { ...lint.items, rule: "cleanup" },
  };
  return {
    verify,
    withRule: (rule: string, id = "cleanup") => ({
      ...candidate,
      items: { ...candidate.items, rule: id },
      tree: change(file, rule),
    }),
    content,
  };
}

test("ast-grep cannot exclude controls or existing violations", () => {
  const { verify, withRule, content } = astGrepCandidate(true);
  assert.match(verify(withRule(content), false), /既存 1件/);
  for (const filter of [
    'ignores: ["ok.ts", "old.ts"]',
    'files: ["11.ts", "12.ts"]',
  ]) {
    assert.match(
      verify(withRule(content + filter + "\n"), false),
      /Rule must cover/,
    );
  }
});

test("registered ast-grep rule executes on real TypeScript examples", () => {
  const { verify, withRule, content } = astGrepCandidate(false);
  assert.match(verify(withRule(content), true), /提案/);
  assert.match(
    verify(withRule(content.replace("cleanup", "second"), "second"), false),
    /Duplicate rule ID/,
  );
  verify(
    withRule(content.replace("throw_statement", "call_expression")),
    false,
  );
});

test("handwritten sessions cannot replace a comparison using the target's AGENTS.md", () => {
  const { f, plan, restore, verify, change } = recurrence();
  restore();
  const file = "AGENTS.md";
  const tree = change(file, "Hold throwing cleanup.");
  const trial = {
    model: "codex",
    prompt: "review three cases",
    path: file,
    expected: ["hold", "hold", "allow"],
  };
  const candidate = { ...plan, file, tree, method: "codex" as const, trial };
  const runs = [
    {
      session: "a",
      duration: 10,
      tokens: 12,
      decisions: ["allow", "allow", "allow"],
    },
    { session: "b", duration: 10, tokens: 12, decisions: trial.expected },
  ];
  const forged = {
    ...candidate,
    runs,
    experiment: sha256(JSON.stringify([plan.base, tree, trial, runs])),
  };
  assert.throws(() => prepareFollowUp(f.repo, forged));
  writeFileSync(
    join(f.bin, "codex"),
    `#!${process.execPath}
const {readFileSync} = require("node:fs");
if (readFileSync(0,"utf8").trim() !== "review three cases") process.exit(1);
const after = readFileSync("AGENTS.md","utf8").startsWith("Hold");
const run = ${JSON.stringify(runs)}[Number(after)];
for (const event of [{type:"thread.started",thread_id:run.session},{type:"item.completed",item:{type:"agent_message",text:JSON.stringify({decisions:run.decisions})}},{type:"turn.completed",usage:{output_tokens:12}}]) console.log(JSON.stringify(event));
`,
    { mode: 0o755 },
  );
  assert.match(verify(candidate, true), /output tokens/);
  assert.throws(() =>
    prepareFollowUp(f.repo, {
      ...candidate,
      trial: { ...trial, prompt: "other" },
    }),
  );
  assert.throws(() => prepareFollowUp(f.repo, forged));
  verify(candidate, false, { FAIL_FEEDBACK: "1" });
});

test("diagnostic byte offsets retain one-based UTF-16 columns in any order", () => {
  for (const code of ["", "abc\n", "あ🌱b\r\n\n文末", "🌱\n🌱\n"]) {
    const bytes = Buffer.from(code);
    const locate = diagnosticLocator(code);
    const offsets = Array.from({ length: bytes.length + 3 }, (_, i) => i);
    for (const offset of Iterator.concat(offsets, offsets.toReversed())) {
      const lines = bytes.subarray(0, offset).toString().split("\n");
      assert.deepEqual(locate(offset), {
        line: lines.length,
        column: lines.at(-1)!.length + 1,
      });
    }
    assert.throws(() => locate(-1));
    assert.throws(() => locate(0.5));
  }
});

test("follow-up without a plan lists the preview, publication and inspection arguments", () => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../scripts/follow-up.ts")],
    { encoding: "utf8" },
  );
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, "");
  for (const usage of [
    "follow-up.ts <plan.json>\n",
    "follow-up.ts <plan.json> <issue|issue+draft> <digest>",
    "inspect <rein CLI> <fault.json>",
  ])
    assert.ok(result.stderr.includes(usage), usage);
});
