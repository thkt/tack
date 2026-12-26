import {
  publicationLine as line,
  publicationOrigin,
  ruleEvidence,
  type Rule,
} from "./recurrence.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { git, treeHash } from "../../_lib/gate_record.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { decisionProblem } from "../../implement/scripts/decisions.ts";
import { treeChanges } from "../../implement/scripts/tree-changes.ts";
import { nextOf } from "../../implement/scripts/rounds.ts";
import { quoteReferences } from "../../implement/scripts/quote.ts";
import {
  approved,
  touchesTargets,
  type Trial,
} from "../../implement/scripts/improvements.ts";
import {
  digestOf,
  lastOf,
  type Prepared,
  isPositiveSafeInteger,
  listOf,
  nonEmpty,
  objectOf,
  preparedAt,
  publishTargetOf,
  REMOTE,
  remoteProblem,
  runQuiet,
  sha256,
} from "../../implement/scripts/launch-state.ts";
import {
  createDraft,
  pushCommit,
  remoteHeadOf,
  sendBody,
} from "../../implement/scripts/publish.ts";

type Inspection = {
  tree: string;
  request: {
    test: string;
    module: string;
    hash: string;
    faults: { from: string; to: string; filter: string }[];
  };
  results: { tests: string[]; failed: string[] }[];
};
type Verification = {
  key: string;
  module: string;
  verdict: string;
  detected: boolean;
  unobserved: boolean;
  snapshot: Record<string, string>;
};
interface EvidenceFiles {
  before: string;
  after: string;
  test: string;
  module: string;
}
interface MutationEvidence extends EvidenceFiles {
  kind: "mutation";
  initial: Verification;
  final: Verification;
}
interface FaultEvidence extends EvidenceFiles {
  kind: "fault";
  initial: Inspection[];
  final: Inspection[];
}
type Evidence = MutationEvidence | FaultEvidence;

type FollowUpContext = {
  repository: string;
  source: number;
  trigger: string;
  impact: string;
  scope: string;
  evidence: string;
};

interface InvestigationPlan extends FollowUpContext {
  kind: "investigation";
  category: "existing" | "dependency" | "large" | "uncertain";
  options: string;
}

interface ImprovementContext extends FollowUpContext {
  base: string;
  tree: string;
}
export interface DesignPlan extends ImprovementContext {
  kind: "design";
  round: number;
  benefit: string;
}
interface TestPlan extends ImprovementContext {
  kind: "tests";
  verified: Evidence[];
  feedback: string;
  retained: boolean;
}
type RulePlan = ImprovementContext & Rule;
type ImprovementPlan = DesignPlan | TestPlan | RulePlan;
export type FollowUpPlan = InvestigationPlan | ImprovementPlan;

const oid = /^[0-9a-f]{40}$/;

function inspect(root: string, cli: string, definition: string): Inspection {
  const tree = treeHash(root);
  assert(tree);
  const result = spawnSync(
    cli,
    ["improve", "faults", definition, "--inspect"],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] },
  );
  assert.equal(result.status, 0);
  assert.equal(treeHash(root), tree);
  return { ...JSON.parse(result.stdout), tree };
}

function contents(root: string, tree: string, path: string) {
  const result = spawnSync("git", ["show", tree + ":" + path], { cwd: root });
  assert.equal(result.status, 0);
  return result.stdout;
}

function detection(root: string, item: Evidence): string {
  assert(line(item.module) && line(item.test));
  const source = contents(root, item.before, item.module);
  if (item.kind === "mutation") {
    const { initial, final } = item;
    const test = contents(root, item.after, item.test);
    assert(
      line(final.key) &&
        initial.key === final.key &&
        initial.module === item.module &&
        final.module === item.module,
    );
    assert.deepEqual(initial.snapshot, {});
    assert(
      initial.detected === false &&
        initial.unobserved === false &&
        ["survived", "uncovered"].includes(initial.verdict),
    );
    assert(
      final.detected === true &&
        final.verdict === "killed" &&
        final.unobserved === false,
    );
    assert.equal(final.snapshot[item.test], test.length + ":" + sha256(test));
    return (
      item.test +
      " — " +
      item.module +
      " " +
      final.key +
      " " +
      initial.verdict +
      " → killed"
    );
  }
  assert(item.kind === "fault" && item.initial.length === item.final.length);
  let found = false;
  const seen = new Set<string>();
  for (const [i, { request, results }] of item.initial.entries()) {
    const after: Inspection = item.final[i];
    assert.equal(item.initial[i].tree, item.before);
    assert.equal(after.tree, item.after);
    assert.deepEqual(after.request, request);
    assert.deepEqual(
      { ...request, test: "" },
      { ...item.initial[0].request, test: "" },
    );
    assert(
      request.module === item.module &&
        request.test !== item.module &&
        !seen.has(request.test),
    );
    seen.add(request.test);
    assert(request.hash === sha256(source));
    const [fault] = request.faults;
    assert(
      request.faults.length === 1 &&
        fault.filter === "" &&
        nonEmpty(fault.from) &&
        typeof fault.to === "string" &&
        fault.from !== fault.to,
    );
    assert(source.toString().split(fault.from).length === 2);
    assert(
      results.length === 1 &&
        after.results.length === 1 &&
        results[0].tests.length &&
        !results[0].failed.length,
    );
    const result = after.results[0];
    assert(
      result.tests.length &&
        result.failed.every((name) => result.tests.includes(name)),
    );
    if (request.test === item.test && result.failed.length) found = true;
  }
  assert(found, "No new detection in the final test");
  return (
    item.test +
    " — " +
    item.module +
    " additional fault " +
    sha256(JSON.stringify(item.initial[0].request.faults)) +
    " missed → detected"
  );
}

function improvement(
  root: string,
  plan: ImprovementPlan,
  defaultBranch?: string,
): string {
  assert(oid.test(plan.base) && oid.test(plan.tree));
  const before = git(["rev-parse", plan.base + "^{tree}"], root);
  assert(
    before &&
      before !== plan.tree &&
      git(["cat-file", "-t", plan.base], root) === "commit",
  );
  if (plan.kind === "rule") return ruleEvidence(root, plan, defaultBranch);
  if (plan.kind === "design") {
    const prepared = preparedAt(root);
    assert(
      prepared && !decisionProblem(root, prepared.stored) && line(plan.benefit),
    );
    const { stored, launch } = prepared;
    const trial = objectOf(
      listOf(stored, "repairs").find(
        (r) => objectOf(r)?.review_round === plan.round,
      ),
    )?.trial as Trial;
    assert(
      trial?.decision === "separate" &&
        trial.separate &&
        !trial.pending &&
        !trial.answer &&
        !trial.reason &&
        trial.patch,
    );
    assert(
      trial.issue_digest === launch.issue_digest &&
        trial.generation === stored.agreement_generation,
    );
    assert(
      trial.before === before &&
        trial.after === plan.tree &&
        trial.reviews?.length === 2,
    );
    assert(
      trial.reviews.every((v) =>
        approved(
          v,
          trial.targets.some((t) => t.performance),
        ),
      ),
    );
    const temp = createTempDir("follow-up-");
    try {
      const env = { ...process.env, GIT_INDEX_FILE: join(temp, "index") };
      assert.equal(git(["read-tree", before], root, env), "");
      assert.equal(git(["apply", "--cached", "-"], root, env, trial.patch), "");
      assert.equal(git(["write-tree"], root, env), plan.tree);
    } finally {
      removeTempDir(temp);
    }
    assert(touchesTargets(root, before, plan.tree, trial.targets));
    return plan.benefit;
  }
  assert(
    plan.kind === "tests" &&
      plan.feedback === plan.tree &&
      plan.retained === true,
  );
  assert.equal(git(["cat-file", "-t", plan.tree], root), "tree");
  const changes = treeChanges(root, before, plan.tree);
  assert(changes.length);
  const files = new Set(
    changes.map(({ path, newMode }) => {
      assert(
        newMode === "100644" && /[._](test|spec)\.[cm]?[jt]sx?$/.test(path),
      );
      return path;
    }),
  );
  const records = plan.verified.filter(
    (e) => e.before === before && e.after === plan.tree && files.has(e.test),
  );
  assert.equal(new Set(records.map((e) => e.test)).size, files.size);
  return records.map((e) => detection(root, e)).join("\n");
}

interface PreparedFollowUp {
  repository: string;
  title: string;
  body: string;
  permission: "issue" | "issue+draft";
  key: string;
  branch: string;
  facts: string[];
  digest: string;
}

export function prepareFollowUp(
  root: string,
  plan: FollowUpPlan,
  defaultBranch?: string,
): PreparedFollowUp {
  const { repository, source, trigger, impact, scope, evidence } = plan;
  assert(
    /^[\w.-]+\/[\w.-]+$/.test(repository) &&
      isPositiveSafeInteger(source) &&
      [trigger, impact, scope, evidence].every(line),
  );
  publicationOrigin(root, plan);
  const investigation = plan.kind === "investigation";
  if (investigation)
    assert(
      ["existing", "dependency", "large", "uncertain"].includes(
        plan.category,
      ) && line(plan.options),
    );
  const details = investigation
    ? plan.category + " — " + plan.options + "\nAwaiting human decision."
    : improvement(root, plan, defaultBranch);
  const facts = [
    "Trigger: " + trigger,
    "Impact: " + impact,
    "Scope: " + scope,
  ].map(quoteReferences);
  const key = sha256(JSON.stringify([repository, ...facts.map(normalize)]));
  const branch = "tack/follow-up-" + key;
  const title =
    (investigation ? "Investigate " : "Improve ") + quoteReferences(scope);
  const body = [
    "<!-- tack-follow-up " + key + " -->",
    "Source #" + source,
    ...facts,
    quoteReferences(evidence),
    quoteReferences(details),
  ].join("\n\n");
  const permission = investigation ? "issue" : "issue+draft";
  return {
    repository,
    title,
    body,
    permission,
    key,
    branch,
    facts,
    digest: sha256(JSON.stringify([permission, plan, body])),
  };
}

const normalize = (s: string) =>
  s
    .normalize("NFKC")
    .trim()
    .replace(/^[-*+]\s+/, "")
    .replaceAll("**", "")
    .toLowerCase()
    .replace(/\s+/g, " ");
type Entry = {
  number: number;
  body: string | null;
  title: string;
  state: string;
  pull_request?: unknown;
};

const parentQuery = `query($owner:String!, $name:String!, $number:Int!) {
  repository(owner:$owner, name:$name) {
    defaultBranchRef { name }
    issue(number:$number) {
      url title body state
      timelineItems(last:1, itemTypes:[CLOSED_EVENT, REOPENED_EVENT]) {
        nodes {
          __typename
          ... on ClosedEvent {
            closer {
              __typename
              ... on PullRequest { number url merged headRefName headRefOid baseRefName mergeCommit { oid } }
            }
          }
        }
      }
    }
  }
}`;

function closedByMerge(
  root: string,
  { launch, stored }: Prepared,
  branch: string,
  base: string,
) {
  const publication = lastOf(stored, "publications");
  if (
    !publication ||
    !isPositiveSafeInteger(publication.number) ||
    publication.base_branch !== branch ||
    launch.base_branch !== branch ||
    publication.url !==
      `https://github.com/${launch.repository}/pull/${publication.number}` ||
    typeof publication.commit !== "string" ||
    typeof publication.tree !== "string" ||
    git(["rev-parse", "HEAD", base + "^{tree}"], root) !==
      `${publication.commit}\n${publication.tree}`
  )
    return false;
  const [owner, name] = launch.repository.split("/");
  const response = runQuiet(
    "gh",
    [
      "api",
      "graphql",
      "-f",
      "query=" + parentQuery,
      "-f",
      "owner=" + owner,
      "-f",
      "name=" + name,
      "-F",
      "number=" + launch.issue,
    ],
    root,
  );
  if (response.status !== 0) return false;
  const result = JSON.parse(response.stdout);
  const issue = result.data?.repository?.issue;
  const events = issue?.timelineItems?.nodes;
  const event = Array.isArray(events) && events.length === 1 ? events[0] : null;
  const pr = event?.closer;
  const merge = pr?.mergeCommit?.oid;
  return (
    !result.errors &&
    result.data?.repository?.defaultBranchRef?.name === branch &&
    issue?.url ===
      `https://github.com/${launch.repository}/issues/${launch.issue}` &&
    issue.state === "CLOSED" &&
    digestOf({ ...issue, state: "OPEN" }) === launch.issue_digest &&
    event?.__typename === "ClosedEvent" &&
    pr?.__typename === "PullRequest" &&
    pr.url === publication.url &&
    pr.number === publication.number &&
    pr.merged === true &&
    pr.baseRefName === branch &&
    pr.headRefName === launch.branch &&
    pr.headRefOid === publication.commit &&
    nonEmpty(merge) &&
    oid.test(merge) &&
    git(["merge-base", "--is-ancestor", merge, base], root) === ""
  );
}

type Delivery =
  | { status: "duplicate"; numbers: number[] }
  | { status: "awaiting-decision"; issue: number }
  | { status: "draft"; issue: number; pull: number };

export function deliverFollowUp(
  root: string,
  plan: FollowUpPlan,
  permission: string,
  digest: string,
): Delivery {
  const preview = prepareFollowUp(root, plan);
  assert(
    permission === preview.permission && digest === preview.digest,
    "Review the exact publication and grant its scope",
  );
  const { repository, title, body, branch, facts, key } = preview;
  assert(!remoteProblem(root, repository));
  const target = publishTargetOf(repository, root);
  assert("defaultBranch" in target);
  const base = target.defaultBranch;
  const verifyTarget = (sent = false) => {
    if (plan.kind === "rule") {
      assert.equal(prepareFollowUp(root, plan, base).digest, digest);
    } else publicationOrigin(root, plan);
    if (plan.kind === "design") {
      const prepared = preparedAt(root);
      assert(
        prepared &&
          !prepared.launch.no_publish &&
          prepared.launch.repository === repository &&
          prepared.launch.issue === plan.source,
      );
      const next = nextOf(root, prepared, false, {
        closedByMerge: () => closedByMerge(root, prepared, base, plan.base),
      });
      assert.equal(next.kind, "done", JSON.stringify(next));
    }
    if (sent || plan.kind === "investigation") return;
    const upstream = remoteHeadOf(root, REMOTE, base);
    assert(
      "sha" in upstream && upstream.sha === plan.base,
      "Reverify against the remote base",
    );
  };
  const api = (path: string) => {
    const response = spawnSync(
      "gh",
      ["api", "--paginate", "--slurp", "repos/" + repository + "/" + path],
      { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    assert.equal(response.status, 0, "Search failed");
    const pages = JSON.parse(response.stdout);
    assert(Array.isArray(pages) && pages.length && pages.every(Array.isArray));
    return pages.flat() as Entry[];
  };
  const search = () => {
    const all = api("issues?state=all&per_page=100");
    assert(
      all.every(
        (e) =>
          isPositiveSafeInteger(e.number) &&
          nonEmpty(e.title) &&
          (e.body === null || typeof e.body === "string"),
      ),
    );
    const parent = all.find((e) => e.number === plan.source);
    assert(
      parent &&
        !parent.pull_request &&
        !parent.body?.includes("<!-- tack-follow-up"),
      "Invalid or chained source",
    );
    return all.filter(
      (e) =>
        e.body?.includes(key) ||
        facts.every((f) =>
          e.body?.split(/\r?\n/).some((s) => normalize(s) === normalize(f)),
        ),
    );
  };
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    root,
  );
  assert(common);
  const dir = join(common, "tack-follow-ups");
  mkdirSync(dir, { recursive: true });
  const issuePath = join(dir, key + ".issue");
  const draftPath = join(dir, key + ".draft");
  let matches = search();
  if (!existsSync(issuePath) && matches.length)
    return { status: "duplicate", numbers: matches.map((e) => e.number) };
  const sent = draftPath + ".sent";
  verifyTarget(existsSync(sent));
  if (!existsSync(issuePath)) {
    writeFileSync(issuePath, digest, { flag: "wx" });
    const result = sendBody(
      root,
      ["issue", "create", "--repo", repository, "--title", title],
      body,
    );
    assert.equal(
      result.status,
      0,
      "Issue delivery uncertain. Resume to reconcile.",
    );
    matches = search();
    if (plan.kind === "design") verifyTarget();
  }
  assert.equal(readFileSync(issuePath, "utf8"), digest);
  const issues = matches.filter((e) => !e.pull_request);
  const [issue] = issues;
  assert(
    issues.length === 1 &&
      issue.title === title &&
      issue.body?.replaceAll("\r\n", "\n") === body &&
      issue.state === "open",
    "Issue delivery uncertain or changed",
  );
  if (plan.kind === "investigation")
    return { status: "awaiting-decision", issue: issue.number };
  const text = body + "\n\nCloses #" + issue.number;
  const pulls = matches.filter((e) => e.pull_request);
  const head = remoteHeadOf(root, REMOTE, branch);
  assert("sha" in head);
  if (!existsSync(draftPath)) {
    assert(!pulls.length && !head.sha);
    const commit = git(
      ["commit-tree", plan.tree, "-p", plan.base, "-m", title],
      root,
    );
    assert(commit);
    writeFileSync(draftPath, commit, { flag: "wx" });
  }
  const commit = readFileSync(draftPath, "utf8");
  assert(
    oid.test(commit) &&
      git(["show", "-s", "--format=%T %P", commit], root) ===
        plan.tree + " " + plan.base,
  );
  if (existsSync(sent)) assert(head.sha === commit && pulls.length <= 1);
  else {
    assert(!pulls.length && (!head.sha || head.sha === commit));
    if (plan.kind === "rule") verifyTarget();
    if (!head.sha) assert.equal(pushCommit(root, REMOTE, commit, branch), null);
    if (plan.kind === "design" || plan.kind === "rule") verifyTarget();
    writeFileSync(sent, String(issue.number), { flag: "wx" });
    const created = createDraft(root, repository, base, branch, title, text);
    assert(
      "number" in created,
      "Draft delivery uncertain. Resume to reconcile.",
    );
  }
  assert.equal(readFileSync(sent, "utf8"), String(issue.number));
  const response = runQuiet(
    "gh",
    [
      "pr",
      "view",
      branch,
      "--repo",
      repository,
      "--json",
      "number,state,isDraft,baseRefName,headRefName,headRefOid,isCrossRepository,title,body",
    ],
    root,
  );
  assert.equal(response.status, 0);
  const pr = JSON.parse(response.stdout);
  assert(
    pr.isDraft === true &&
      pr.state === "OPEN" &&
      pr.isCrossRepository === false &&
      pr.headRefOid === commit &&
      pr.headRefName === branch &&
      pr.baseRefName === base &&
      pr.title === title &&
      pr.body?.replaceAll("\r\n", "\n") === text &&
      isPositiveSafeInteger(pr.number),
  );
  assert(!pulls.length || pulls[0].number === pr.number);
  return { status: "draft", issue: issue.number, pull: pr.number };
}

if (import.meta.main) {
  const [, , file, permission, digest] = process.argv;
  assert(
    file,
    `follow-up.ts <plan.json>
follow-up.ts <plan.json> <issue|issue+draft> <digest>
follow-up.ts inspect <rein CLI> <fault.json>`,
  );
  if (file === "inspect")
    console.log(JSON.stringify(inspect(process.cwd(), permission, digest)));
  else {
    const plan = JSON.parse(readFileSync(file, "utf8"));
    console.log(
      JSON.stringify(
        permission
          ? deliverFollowUp(process.cwd(), plan, permission, digest)
          : prepareFollowUp(process.cwd(), plan),
      ),
    );
  }
}
