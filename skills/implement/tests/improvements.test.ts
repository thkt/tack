import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  approved,
  candidates,
  sealedTrial,
  trialProblem,
} from "../scripts/improvements.ts";
import {
  prepareFollowUp,
  type DesignPlan,
} from "../../recurrence/scripts/follow-up.ts";
import { nextOf } from "../scripts/rounds.ts";
import { preparedAt } from "../scripts/launch-state.ts";
import {
  ISSUE_REPLY,
  launchEnv,
  REPO_REPLY,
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
} from "./_launch-fixture.ts";
import { emptyProof } from "./_panel.ts";

useLaunchFixture();

const finding = { ...FINDING, quote: "", proof: emptyProof };
const vote = {
  missing: [],
  improvement: {
    kind: "design",
    basis: "redundant type annotation",
    preserve: "double returns a number",
  },
};
const assessment = {
  keep: true,
  behavior: "same numeric result",
  reduction: "one fewer annotation",
  gaps: [],
  performance: false,
};
const output = { findings: [], verified: "checked inferred type", assessment };

function scenario(others: Record<string, unknown>[] = []) {
  const f = proofImplemented();
  fakeReviewer(f, {
    ...CLEAN,
    self: { reply: shaped("self", [finding, ...others]) },
  });
  writeFileSync(
    join(f.logs, "assessment.json"),
    JSON.stringify({ initial: { self: vote, independent: vote } }),
  );
  reviewOut(f);
  return f;
}

for (const decision of ["keep", "separate", "skip", undefined] as const)
  test(
    "resuming old optional work preserves the saved decision: " + decision,
    () => {
      const f = scenario();
      const root = worktreeOf(f);
      const original = readFileSync(join(root, "calc.ts"), "utf8");
      const before = git(root, "rev-parse", "HEAD^{tree}");
      const improved = original.replace("): number", ")");
      const dir = join(f.logs, "saved-copy");
      git(root, "clone", "-q", root, dir);
      writeFileSync(join(dir, "calc.ts"), improved);
      git(dir, "add", "calc.ts");
      const after = git(dir, "write-tree");
      const patch = git(dir, "diff", "--binary", before, after) + "\n";
      const stored = storedLaunch(f);
      const review = stored.reviews[0];
      const trial = {
        before,
        after,
        dir,
        patch,
        targets: candidates(stored, review),
        review_round: review.round,
        issue_digest: stored.issue_digest,
        generation: stored.agreement_generation,
        separate: decision === "separate",
        decision,
        reviews: [output, output],
        reply: { session_id: "trial", result: "edited" },
      };
      rewriteLaunch(f, (current) => ({ ...current, ...sealedTrial(trial) }));
      fakeClaude(f, "exit 9");
      assertSucceeded(repair(f));
      const updated = storedLaunch(f);
      const entry = updated.repairs[0];
      assert.equal(entry.trial.decision, decision ?? "skip");
      assert.equal(
        readFileSync(join(root, "calc.ts"), "utf8"),
        decision === "keep" ? improved : original,
      );
      assert.equal(readFileSync(join(dir, "calc.ts"), "utf8"), improved);
      assert.deepEqual(nextOf(root, preparedAt(root)), {
        kind: "call",
        action: "review",
      });
      fakeReviewer(f, CLEAN);
      reviewOut(f);
      assert.deepEqual(assertSucceeded(runLaunch(f)).steps, []);
      const plan = {
        kind: "design" as const,
        repository: stored.repository,
        source: stored.issue,
        trigger: "numeric input",
        impact: "redundant annotation",
        scope: "calc.ts",
        evidence: "same result",
        benefit: "independent rollback",
        round: entry.review_round,
        base: git(root, "rev-parse", "HEAD"),
        tree: after,
      };
      if (decision === "separate") {
        assert.equal(prepareFollowUp(root, plan).permission, "issue+draft");
        publishAfterMerge(f, plan);
      } else assert.throws(() => prepareFollowUp(root, plan));
      assert.equal(trialProblem(updated), null);
      entry.trial.decision = "tampered";
      assert.equal(trialProblem(updated)?.reason, "review-inconsistent");
    },
  );

test("performance needs distinct results under the same conditions", () => {
  assert.equal(approved(output, true), false);
  const measured = {
    ...assessment,
    conditions: "same machine and input",
    before: "10ms",
    after: "5ms",
  };
  assert.equal(approved({ ...output, assessment: measured }, true), true);
  assert.equal(
    approved(
      { ...output, assessment: { ...measured, gaps: ["compatibility"] } },
      false,
    ),
    false,
  );
});

test("no optional work for pending, waived, missing evidence or out of scope", () => {
  const stored = storedLaunch(scenario());
  const current = stored.reviews[0];
  assert.equal(candidates(stored, current).length, 1);
  assert.deepEqual(
    candidates(stored, {
      ...current,
      verdict: "rejected",
      pending: [{ key: "p" }],
    }),
    [],
  );
  const evidence = current.evidence[0];
  evidence.inherited = { key: "old", round: 1 };
  assert.deepEqual(candidates(stored, current), []);
  delete evidence.inherited;
  const stage = current.panel.stages[0];
  stage.votes.independent[0].missing = ["trigger"];
  assert.deepEqual(candidates(stored, current), []);
  stage.votes.independent[0].missing = [];
  stage.cases[0].finding.location = "calc.ts:900";
  assert.deepEqual(candidates(stored, current), []);
});

test("pending plus optional waits for the human and refreshes before repair", () => {
  const f = scenario([{ ...finding, ...NEGATIVE_INPUT }]);
  assertStopped(repair(f), "review-pending");
  assertStopped(runLaunch(f), "review-pending");
  assert.equal(storedLaunch(f).repairs, undefined);
  assertSucceeded(
    decideFinding(f, "1-self-2", "waive", "negative input is excluded"),
  );
  const root = worktreeOf(f);
  assert.deepEqual(nextOf(root, preparedAt(root)), {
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
  const before = git(root, "rev-parse", "HEAD^{tree}");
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
  assert.equal(git(root, "rev-parse", "HEAD^{tree}"), before);
  assert.equal(readFileSync(join(root, "b.ts"), "utf8"), "mandatory\n");
});

function publishAfterMerge(f: Fixture, plan: DesignPlan) {
  const root = worktreeOf(f);
  const head = plan.base;
  const tree = git(root, "rev-parse", "HEAD^{tree}");
  const branch = preparedAt(root)!.launch.branch;
  const base = git(
    root,
    "commit-tree",
    tree,
    "-p",
    preparedAt(root)!.launch.base,
    "-m",
    "squashed parent",
  );
  git(root, "push", "origin", base + ":refs/heads/main");
  const number = 71;
  const url = "https://github.com/owner/repo/pull/71";
  const publication = { number, url, commit: head, tree, base_branch: "main" };
  rewriteLaunch(f, (stored) => ({ ...stored, publications: [publication] }));
  const original = storedLaunch(f);
  const issue = {
    ...ISSUE_REPLY,
    state: "CLOSED",
    closedAt: "2026-12-17T14:55:57Z",
  };
  const closer = {
    __typename: "PullRequest",
    number,
    url,
    merged: true,
    headRefOid: head,
    headRefName: branch,
    baseRefName: "main",
    mergeCommit: { oid: base },
  };
  const input = join(f.logs, "follow.json");
  const posts = join(f.logs, "posts");
  writeFileSync(posts, "[]");
  writeFileSync(
    join(f.bin, "gh"),
    `#!${process.execPath}
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
const [kind, action] = args;
const mode = process.env.MODE;
const file = process.env.LOGS + "/posts";
const posts = JSON.parse(readFileSync(file));
const issue = ${JSON.stringify(issue)};
const closer = ${JSON.stringify(closer)};
if (mode === "reopened") issue.state = "OPEN";
if (mode === "body") issue.body += " changed";
if (mode === "title") issue.title += " changed";
if (mode === "branch") closer.baseRefName = "release";
if (mode === "head") closer.headRefOid = "a".repeat(40);
if (mode === "unmerged") closer.merged = false;
if (mode === "other") closer.url += "0";
if (mode === "unrelated") closer.mergeCommit.oid = "a".repeat(40);
const show = value => console.log(JSON.stringify(value));
const flag = name => args[args.indexOf(name) + 1];
if (kind === "repo") show(${JSON.stringify(REPO_REPLY)});
else if (kind === "issue" && action === "view") show(issue);
else if (kind === "api" && action === "graphql") {
  if (mode === "offline") process.exit(1);
  if (!args.some(arg => arg.startsWith("query=") && arg.includes("timelineItems(last:1, itemTypes:[CLOSED_EVENT, REOPENED_EVENT])"))) process.exit(1);
  const event = {__typename:"ClosedEvent",createdAt:"2026-12-17T14:55:58Z",closer:mode==="manual"?null:closer};
  if (mode === "stale") event.__typename = "ReopenedEvent";
  show({data:{repository:{defaultBranchRef:{name:mode==="default"?"release":"main"},issue:{...issue,timelineItems:{nodes:[event]}}}}});
} else if (kind === "api") show([[{...issue,state:"closed"},...posts]]);
else if (action === "create") {
  const item = {number:80+posts.length,title:flag("--title"),body:readFileSync(0,"utf8"),state:"open"};
  if (kind === "pr") Object.assign(item,{pull_request:{},isDraft:args.includes("--draft"),isCrossRepository:false,headRefName:flag("--head"),baseRefName:flag("--base"),headRefOid:execFileSync("git",["ls-remote","origin","refs/heads/"+flag("--head")],{encoding:"utf8"}).split("\t")[0]});
  writeFileSync(file,JSON.stringify([...posts,item]));
  if (mode === kind) process.exit(1);
  console.log("https://github.com/owner/repo/"+(kind === "pr"?"pull":"issues")+"/"+item.number);
} else if (kind === "pr" && action === "view") show({...posts.at(-1),state:"OPEN"});
else process.exit(1);
`,
  );
  const ordinary = (mode: string) => {
    const script = `import { nextOf } from "${join(import.meta.dirname, "../scripts/rounds.ts")}";
      import { preparedAt } from "${join(import.meta.dirname, "../scripts/launch-state.ts")}";
      const next = nextOf(".", preparedAt("."));
      console.log(next.reason ?? next.kind);`;
    const result = spawnSync(process.execPath, ["-e", script], {
      cwd: root,
      encoding: "utf8",
      env: launchEnv(f, { MODE: mode }),
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  assert.equal(ordinary("reopened"), "done");
  assert.equal(ordinary(""), "requirements-changed");
  assert.equal(ordinary("reopened"), "done");
  const run = (mode = "", candidate = { ...plan, base }) => {
    writeFileSync(input, JSON.stringify(candidate));
    const { digest } = prepareFollowUp(root, candidate);
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, "../../recurrence/scripts/follow-up.ts"),
        input,
        "issue+draft",
        digest,
      ],
      { cwd: root, encoding: "utf8", env: launchEnv(f, { MODE: mode }) },
    );
    if (mode === "unchecked") assert.match(result.stderr, /check-unverified/);
    if (mode) assert.notEqual(result.status, 0, mode);
    else assert.equal(result.status, 0, result.stderr);
  };
  const count = () => JSON.parse(readFileSync(posts, "utf8")).length;
  for (const mode of [
    "body",
    "title",
    "manual",
    "stale",
    "default",
    "branch",
    "other",
    "unmerged",
    "head",
    "unrelated",
    "offline",
  ])
    run(mode);
  run("old", plan);
  rewriteLaunch(f, () => ({ ...original, publications: [] }));
  run("missing");
  rewriteLaunch(f, () => original);
  rewriteLaunch(f, () => ({ ...original, check_required: true, checks: [] }));
  run("unchecked");
  rewriteLaunch(f, () => original);
  assert.equal(count(), 0);
  run("issue");
  assert.equal(count(), 1);
  const moved = git(root, "commit-tree", tree, "-p", base, "-m", "main moved");
  git(root, "push", "origin", moved + ":refs/heads/main");
  run("moved");
  assert.equal(count(), 1);
  assert.equal(git(f.origin, "branch", "--list", "tack/follow-up-*"), "");
  git(f.origin, "update-ref", "refs/heads/main", base, moved);
  run("pr");
  assert.equal(count(), 2);
  git(root, "push", "origin", moved + ":refs/heads/main");
  run();
  run();
  assert.equal(count(), 2);
  assert.equal(
    git(
      f.origin,
      "show",
      "-s",
      "--format=%T %P",
      JSON.parse(readFileSync(posts, "utf8"))[1].headRefOid,
    ),
    plan.tree + " " + base,
  );
}
