import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { prepareFollowUp } from "../scripts/follow-up.ts";
import { sha256 } from "../scripts/launch-state.ts";
import { fixture, git, launchEnv, REPO_REPLY, useLaunchFixture } from "./_launch-fixture.ts";

useLaunchFixture();
const common = { repository: "owner/repo", source: 40, trigger: "empty input", impact: "duplicate work", scope: "parse", evidence: "returns [] in both versions" };
const investigation = { ...common, kind: "investigation", category: "existing", options: "cache or remove" } as const;
type Plan = Parameters<typeof prepareFollowUp>[1];

function setup() {
  const f = fixture();
  const state = join(f.logs, "state");
  const save = (entries: unknown[]) => writeFileSync(state, JSON.stringify(entries));
  const entries = () => JSON.parse(readFileSync(state, "utf8"));
  save([{ number: 40, title: "Original", body: "", state: "open" }]);
  writeFileSync(join(f.bin, "gh"), `#!${process.execPath}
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
`);
  const run = (plan: Plan, mode = "", grant?: string) => {
    const { permission, digest } = prepareFollowUp(f.repo, plan);
    const file = join(f.logs, "plan");
    writeFileSync(file, JSON.stringify(plan));
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/follow-up.ts"), file, grant ?? permission, digest],
      { cwd: f.repo, encoding: "utf8", env: launchEnv(f, { MODE: mode }) });
    if (mode || grant !== undefined) assert.notEqual(result.status, 0, result.stdout);
    else {
      assert.equal(result.status, 0, result.stderr);
      return JSON.parse(result.stdout);
    }
  };
  const base = git(f.repo, "rev-parse", "HEAD");
  const before = git(f.repo, "rev-parse", "HEAD^{tree}");
  const path = "parse.test.ts";
  writeFileSync(join(f.repo, path), "test('empty', () => expect(parse([])).toEqual([]));");
  git(f.repo, "add", path);
  const tree = git(f.repo, "write-tree");
  const report = (failed: string[]) => [{
    tree: failed.length ? tree : before,
    request: { module: "base.txt", hash: sha256("base\n"), test: path, faults: [{ from: "base", to: "broken", filter: "" }] },
    results: [{ tests: ["empty"], failed }],
  }];
  const fault = { kind: "fault" as const, module: "base.txt", test: path, before, after: tree, initial: report([]), final: report(["empty"]) };
  const plan = { ...common, kind: "tests" as const, tree, base, feedback: tree, retained: true, verified: [fault] };
  return { f, run, entries, save, plan, fault };
}

test("recover issue and draft after lost replies, with only final additional detection and a single clean commit", () => {
  const { f, plan, fault, entries, run } = setup();
  const input = { ...plan, pending: "private pending", waiver: "private waiver", verified: [
    { ...fault, after: fault.before, module: "private reverted" }, { ...fault, test: "private unrelated" }, fault,
  ] };
  run(input, "offline");
  run(input, "read");
  run(input, "", "issue");
  assert.equal(entries().length, 1);
  run(input, "issue");
  assert.equal(entries().length, 2);
  run(input, "pr");
  run(input, "offline");
  assert.equal(entries().length, 3);
  for (let i = 0; i < 2; i++) assert.deepEqual(run(input), { status: "draft", issue: 51, pull: 52 });
  const data = entries();
  assert.equal(data.length, 3);
  assert.doesNotMatch(JSON.stringify(data), /private/);
  assert.match(data[2].body, /parse.test.ts.*additional fault.*missed → detected/);
  assert.match(data[2].body, /Closes #51/);
  assert.equal(data[2].isDraft, true);
  assert.equal(git(f.origin, "show", "-s", "--format=%T %P", data[2].headRefOid), plan.tree + " " + plan.base);
  run({ ...plan, source: 51, trigger: "child" }, "chain");
  assert.equal(entries().length, 3);
});

test("compare trigger, impact and scope across all pages, regardless of title", () => {
  const { plan, entries, save, run } = setup();
  const { facts } = prepareFollowUp(".", investigation);
  const title = "Improve parse";
  const other = facts.map((_, i) => ({ number: i + 1, title, body: facts.map((v, j) => i === j ? v + " changed" : v).join("\n") }));
  save([...entries(), ...other, { number: 4, title: "another title", body: facts.map(f => "- " + f).join("\n") }]);
  run(plan, "offline");
  assert.deepEqual(run(plan), { status: "duplicate", numbers: [4] });
  assert.equal(entries().length, 5);
  save(entries().slice(0, -1));
  assert.equal(run(plan).status, "draft");
  assert.equal(entries().length, 6);
});

test("investigations need explicit issue scope and wait for a decision", () => {
  const { entries, run } = setup();
  for (const category of ["uncertain", "large", "dependency", "existing"] as const) {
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
  const prepare = (p: Plan) => prepareFollowUp(f.repo, p);
  const changed = structuredClone(fault);
  changed.final[0].request.faults[0].to = "different";
  const detected = structuredClone(fault);
  detected.initial[0].results = fault.final[0].results;
  const missed = structuredClone(fault);
  missed.final[0].results = fault.initial[0].results;
  const stale = structuredClone(fault);
  stale.final[0].tree = fault.before;
  for (const bad of [changed, detected, missed, stale, { ...fault, after: fault.before }])
    assert.throws(() => prepare({ ...plan, verified: [bad] }));
  for (const bad of [{ retained: false }, { feedback: fault.before }, { evidence: "" }, { scope: "" }])
    assert.throws(() => prepare({ ...plan, ...bad }));
  writeFileSync(join(f.repo, "base.txt"), "private");
  git(f.repo, "add", "base.txt");
  const tree = git(f.repo, "write-tree");
  assert.throws(() => prepare({ ...plan, feedback: tree, tree, verified: [{ ...fault, after: tree }] }));
});


test("normal mutation evidence identifies a missed key and the exact final test bytes", () => {
  const { f, plan, fault } = setup();
  const bytes = readFileSync(join(f.repo, fault.test));
  const initial = { key: "m1", module: fault.module, verdict: "survived", detected: false, unobserved: false, snapshot: {} };
  const final = { ...initial, verdict: "killed", detected: true, snapshot: { [fault.test]: bytes.length + ":" + sha256(bytes) } };
  const mutation = { ...fault, kind: "mutation" as const, initial, final };
  const preview = () => prepareFollowUp(f.repo, { ...plan, verified: [mutation] });
  assert.match(preview().body, /m1 survived → killed/);
  final.snapshot[fault.test] = "old";
  assert.throws(preview);
});

function recurrence() {
  const { f, run, entries } = setup();
  const file = "AGENTS.md";
  const commit = (path: string, value: string) => {
    writeFileSync(join(f.repo, path), value);
    git(f.repo, "add", path);
    git(f.repo, "commit", "-qm", value);
    return git(f.repo, "rev-parse", "HEAD");
  };
  const cause = "cleanup masks primary failure";
  const incidents = [11, 12].map(pr => {
    const path = pr + ".ts";
    const before = { path, revision: commit(path, "try { run() } finally { throw failure }") };
    const after = { path, revision: commit(path, "try { run() } finally { close() }") };
    return { pr, issue: pr + 10, before, after, confirmed: true, cause, correction: "removed throw" };
  });
  const base = commit(file, "Review");
  writeFileSync(join(f.repo, file), "Review cleanup");
  git(f.repo, "add", file);
  const tree = git(f.repo, "write-tree");
  const plan = { ...common, kind: "rule" as const, cause, incidents, base, file, tree, feedback: tree,
    alternative: "adjust existing check", sideEffects: "unusual cleanup", cost: "one scan", unknowns: "runtime errors" };
  const rule = "no-unsafe-finally";
  const example = (source: string, ref: { path: string; revision: string }, hits: number) => ({
    ...ref, source, rule, command: "oxlint", status: "ok", start: { line: 1, column: 1 }, end: { line: 2, column: 1 },
    diagnostics: Array.from({ length: hits }, () => ({ rule, path: ref.path, line: 1, column: 25 })),
  });
  const prs = incidents.map(i => ({ pr: i.pr, before: example("#" + i.pr, i.before, 1), after: example("#" + i.pr, i.after, 0) }));
  const valid = [example("自作", { path: "ok.ts", revision: sha256("clearTimeout(timer)") }, 0)];
  const count = { rules: [{ issue: cause, prs: [11, 12] }], candidates: [] };
  git(f.repo, "restore", "--source=HEAD", "--staged", "--worktree", file);
  const config = ".oxlintrc.json";
  writeFileSync(join(f.repo, config), JSON.stringify({ rules: { [rule]: "error" } }));
  git(f.repo, "add", config);
  const measured = git(f.repo, "write-tree");
  const lint = { ...plan, file: config, tree: measured, feedback: measured, method: "lint" as const, severity: "error" as const, count, items: { issue: cause, rule, existing: 0, prs, valid } };
  return { f, run, entries, plan, lint };
}

test("repeated accepted cause requires independent passing evidence per PR and feedback on the proposed tree", () => {
  const { f, lint } = recurrence();
  const preview = () => prepareFollowUp(f.repo, lint).body;
  assert.match(preview(), /既存 0件/);
  assert.match(prepareFollowUp(f.repo, { ...lint, method: "ast-grep" }).body, /提案/);
  const { prs, valid } = lint.items;
  const hit = prs[1].before.diagnostics.pop()!;
  prs[0].before.diagnostics.push({ ...hit, path: prs[0].before.path, column: 26 });
  assert.throws(preview, /#12 修正前.*見逃し/);
  prs[0].before.diagnostics.pop();
  prs[1].before.diagnostics.push(hit);
  for (const example of [valid[0], prs[0].after]) {
    example.diagnostics.push({ ...hit, path: example.path });
    assert.throws(preview);
    example.diagnostics.pop();
  }
  lint.items.existing = 1;
  assert.throws(preview);
  writeFileSync(join(f.repo, lint.file), JSON.stringify({ rules: { [lint.items.rule]: "warn" } }));
  git(f.repo, "add", lint.file);
  const tree = git(f.repo, "write-tree");
  const warning = { ...lint, tree, feedback: tree, severity: "warning" as const };
  assert.match(prepareFollowUp(f.repo, warning).body, /既存 1件/);
  const [first, second] = lint.incidents;
  for (const incidents of [[first], [first, first], [first, { ...second, confirmed: false }], [first, { ...second, cause: "cleanup skipped" }]]) {
    assert.throws(() => prepareFollowUp(f.repo, { ...warning, incidents }));
  }
  assert.throws(() => prepareFollowUp(f.repo, { ...warning, feedback: lint.base }));
  valid.pop();
  assert.throws(() => prepareFollowUp(f.repo, warning));
});

test("only a measured improvement with a passing control reaches an isolated Draft", () => {
  const { f, run, entries, plan } = recurrence();
  const expected = ["hold", "hold", "allow"];
  const trial = { model: "codex", prompt: "review three cases", path: plan.file, expected };
  const before = { session: "a", duration: 100, tokens: 12, decisions: ["allow", "allow", "allow"] };
  const make = (initial: string[], final: string[]) => {
    const runs: [typeof before, typeof before] = [{ ...before, decisions: initial }, { ...before, session: "b", decisions: final }];
    return { ...plan, method: "codex" as const, trial, runs, experiment: sha256(JSON.stringify([plan.base, plan.tree, trial, runs])) };
  };
  for (const candidate of [make(expected, expected), make(before.decisions, ["hold", "hold", "hold"]), { ...make(before.decisions, expected), experiment: "" }]) {
    assert.throws(() => prepareFollowUp(f.repo, candidate));
  }
  git(f.repo, "push", "origin", "HEAD:main");
  assert.deepEqual(run(make(before.decisions, expected)), { status: "draft", issue: 51, pull: 52 });
  assert.match(entries()[2].body, /cleanup masks primary failure/);
});

test("collect older merged evidence once and withhold feedback when the check fails or changes the tree", () => {
  const f = fixture();
  const run = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/recurrence.ts"), ...args],
    { cwd: f.repo, encoding: "utf8", env: launchEnv(f) });
  writeFileSync(join(f.bin, "gh"), `#!${process.execPath}
const [, , , action, value] = process.argv;
console.log(JSON.stringify(action === "list" ? [{number: 42}] : {number: Number(value), mergedAt: value === "41" ? "today" : null}));
`);
  const history = run("history", "owner/repo", "41", "41", "42");
  assert.equal(history.status, 0, history.stderr);
  assert.deepEqual(JSON.parse(history.stdout).pullRequests.map((p: { number: number }) => p.number), [42, 41]);
  assert.notEqual(run("history", "owner/repo", "40").status, 0);
  for (const command of ["exit 1", "echo changed > base.txt", "true"]) {
    writeFileSync(join(f.repo, "package.json"), JSON.stringify({ scripts: { "check:feedback": command } }));
    const result = run("feedback");
    if (command === "true") {
      git(f.repo, "add", "-A");
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).feedback, git(f.repo, "write-tree"));
    } else {
      assert.notEqual(result.status, 0);
      assert.equal(result.stdout, "");
    }
  }
});
