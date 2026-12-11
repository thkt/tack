/// <reference types="node" />
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  bodyText,
  CLEAN,
  commitFile,
  fakeClaude,
  fakePublishGh,
  fakeReviewer,
  type Fixture,
  fixture,
  ghCallsOf,
  git,
  headOf,
  launchRecord,
  onOrigin,
  outputOf,
  prepare,
  publicationsOf,
  publish,
  published,
  type PublishGh,
  useLaunchFixture,
  review,
  reused,
  rewriteLaunch,
  run,
  SESSION_REPLY,
  sha256,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const CALC_TEST = `import { expect, test } from "bun:test";
import { double } from "./calc.ts";
test("doubles two", () => expect(double(2)).toBe(4));
`;

const accepted = reused("filingAccepted", (): Fixture => {
  const f = fixture();
  commitFile(f.repo, "package.json", `${JSON.stringify({ name: "fixture", packageManager: "bun@1.4.5" })}\n`);
  commitFile(f.repo, "calc.ts", "export const double = (n: number): number => n * 2;\n");
  commitFile(f.repo, "calc.test.ts", CALC_TEST);
  commitFile(f.repo, "a.ts", "console.log(1);\nconsole.log(1);\n");
  git(f.repo, "push", "-q", "origin", "main");
  assert.equal(prepare(f).status, 0);
  fakeClaude(f, `printf 'console.log(1);\\n' > a.ts\n${SESSION_REPLY}`);
  const implemented = run(f, ["implement", "--worktree", worktreeOf(f)]);
  assert.equal(implemented.status, 0, `${implemented.stdout}${implemented.stderr}`);
  fakeReviewer(f, CLEAN);
  const reviewed = review(f);
  assert.equal(outputOf(reviewed).verdict, "accepted", `${reviewed.stdout}${reviewed.stderr}`);
  return f;
});

type Proof = { kind: string; path: string; content: string; rule: string };

const astGrep = (pattern: string): Proof => ({
  kind: "ast-grep",
  path: "",
  content: "",
  rule: `id: console\nlanguage: TypeScript\nrule:\n  pattern: ${pattern}\n`,
});

const unitTest = (path: string, body: string): Proof => ({
  kind: "test",
  path,
  content: `import { expect, test } from "bun:test";\nimport { double } from "./calc.ts";\n${body}\n`,
  rule: "",
});

const CONSOLE_ONE = astGrep("console.log(1)");
const NOWHERE = astGrep("console.log(3)");
const BOTH_FAIL = unitTest("absolute.test.ts", 'test("doubles the absolute value of a negative number", () => expect(double(-1)).toBe(2));');
const CURRENT_PASSES = unitTest("two.test.ts", 'test("doubles two", () => expect(double(2)).toBe(4));');
const NO_PROOF = { kind: "none", path: "", content: "", rule: "" };

const fingerprintOf = ({ kind, path, content, rule }: Proof): string =>
  sha256(JSON.stringify(kind === "ast-grep" ? [kind, rule] : [kind, path, content])).slice(0, 40);

const findingOf = (proof: Proof, condition = "The module logs on load. It stays noisy.") => ({
  quote: "",
  location: "a.ts:1",
  condition,
  problem: "The log line clutters the output.",
  action: "Remove the log line.",
  proof,
});

const FAILING_HERE = { verdict: "fails", output: "", matches: [{ file: "z.ts", text: "console.log(3)", line: 7, end_line: 7 }] };

const treatedOf = (treatment: string, extra: Record<string, unknown> = {}) => ({
  treatment,
  quote_valid: false,
  current: FAILING_HERE,
  base: FAILING_HERE,
  ...extra,
});

type Reported = { finding: ReturnType<typeof findingOf>; treated: Record<string, unknown> };

const reported = (proof: Proof, treatment: string, extra: Record<string, unknown> = {}, condition?: string): Reported => ({
  finding: findingOf(proof, condition),
  treated: treatedOf(treatment, extra),
});

const sideOf = (entries: Reported[]) => ({
  findings: entries.map(({ finding }) => finding),
  treatments: entries.map(({ treated }) => treated),
});

const inLastRound = (f: Fixture, side: "self" | "independent", entries: Reported[]): void =>
  rewriteLaunch(f, (stored) => {
    const reviews = [...(stored.reviews as Record<string, unknown>[])];
    const last = reviews[reviews.length - 1];
    reviews[reviews.length - 1] = { ...last, [side]: { ...(last[side] as Record<string, unknown>), ...sideOf(entries) } };
    return { ...stored, reviews };
  });

const inEarlierRound = (f: Fixture, side: "self" | "independent", entries: Reported[]): void =>
  rewriteLaunch(f, (stored) => {
    const empty = { findings: [], treatments: [] };
    const earlier = { round: 0, tree: "0".repeat(40), required: [], self: empty, independent: empty, [side]: sideOf(entries) };
    return { ...stored, reviews: [earlier, ...(stored.reviews as unknown[])] };
  });

const publishWith = (f: Fixture, plan: PublishGh = {}, env: Record<string, string> = {}): Record<string, unknown> => {
  fakePublishGh(f, plan);
  const result = publish(f, env);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  return outputOf(result);
};

const filedOf = (out: Record<string, unknown>) => out.filed as Record<string, unknown>[];

const storedFiled = (f: Fixture) => launchRecord(worktreeOf(f)).filed as Record<string, unknown>[];

const createdBodies = (f: Fixture): string[] => ghCallsOf(f, "issue-create").map(({ body }) => String(body));

const titleOf = (args: string[]): string => args[args.indexOf("--title") + 1];

const lineCount = (text: string, line: string): number => text.split("\n").filter((entry) => entry === line).length;

test("publish opens one Issue for a preexisting ast-grep finding of the last independent review, with every body section, the recorded matches, and one fingerprint line, and records it as created", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  const out = publishWith(f);
  const fingerprint = fingerprintOf(NOWHERE);
  assert.deepEqual(filedOf(out).map(({ fingerprint: at, state, url }) => ({ at, state, url })), [
    { at: fingerprint, state: "created", url: "https://github.com/owner/repo/issues/101" },
  ]);
  assert.deepEqual(storedFiled(f).map(({ state, url }) => ({ state, url })), [{ state: "created", url: "https://github.com/owner/repo/issues/101" }]);
  const [created] = ghCallsOf(f, "issue-create");
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
  const issueBody = String(created.body);
  const sections = ["## How it was found", "## Finding", "## Matches", "## Reproduction", "## Handling"].map((heading) => issueBody.indexOf(heading));
  assert.ok(sections.every((at, index) => at !== -1 && (index === 0 || at > sections[index - 1])), issueBody);
  assert.ok(issueBody.includes("https://github.com/owner/repo/pull/9"), issueBody);
  assert.ok(issueBody.includes(headOf(f)), issueBody);
  assert.ok(issueBody.includes(String(launchRecord(worktreeOf(f)).base)), issueBody);
  assert.ok(issueBody.includes("- Treatment: preexisting"), issueBody);
  assert.ok(issueBody.includes('- z.ts:7: "console.log(3)"'), issueBody);
  assert.ok(issueBody.includes(`\`\`\`yaml\n${NOWHERE.rule}\`\`\``), issueBody);
  assert.ok(issueBody.includes("ast-grep scan --rule rule.yml"), issueBody);
  assert.ok(issueBody.includes("/scoping"), issueBody);
  assert.equal(lineCount(issueBody, `tack-proof: ${fingerprint}`), 1);
  assert.ok(issueBody.trimEnd().endsWith(`tack-proof: ${fingerprint}`), issueBody);
});

test("publish runs a test proof found only by the first round's self review again at the published commit, and opens an Issue whose reproduction writes the content to the path and runs bun test", () => {
  const f = accepted();
  inEarlierRound(f, "self", [reported(BOTH_FAIL, "preexisting")]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state }) => state), ["created"]);
  const [issueBody] = createdBodies(f);
  assert.match(issueBody, /bun test \.\/absolute\.test\.ts --timeout=120000\n/);
  assert.ok(issueBody.includes(`\`\`\`ts\n${BOTH_FAIL.content}\`\`\``), issueBody);
  assert.ok(!issueBody.includes("## Matches"), issueBody);
  assert.equal(lineCount(issueBody, `tack-proof: ${fingerprintOf(BOTH_FAIL)}`), 1);
});

test("two rounds that report the same proof open one Issue from the later round's finding", () => {
  const f = accepted();
  inEarlierRound(f, "self", [reported(CONSOLE_ONE, "preexisting", {}, "Old condition.")]);
  inLastRound(f, "independent", [reported(CONSOLE_ONE, "preexisting", {}, "New condition.")]);
  const out = publishWith(f);
  assert.equal(filedOf(out).length, 1);
  const creates = ghCallsOf(f, "issue-create");
  assert.equal(creates.length, 1);
  assert.equal(titleOf(creates[0].args), "[Bug] New condition.");
  assert.ok(String(creates[0].body).includes("- Condition: New condition."));
});

test("a candidate whose proof passes at the published commit becomes fixed and opens no Issue", () => {
  const f = accepted();
  inEarlierRound(f, "self", [reported(NOWHERE, "preexisting"), reported(CURRENT_PASSES, "preexisting")]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state }) => state), ["fixed", "fixed"]);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
  assert.deepEqual(ghCallsOf(f, "search"), []);
});

test("an in-scope finding with matches out of scope opens an Issue that lists only the match left at the published commit, and one without them opens none", () => {
  const f = accepted();
  const both = [
    { file: "a.ts", text: "console.log(1)", line: 1, end_line: 1 },
    { file: "a.ts", text: "console.log(1)", line: 2, end_line: 2 },
  ];
  inEarlierRound(f, "self", [
    reported(CONSOLE_ONE, "in-scope", { in_scope: [both[0]], out_of_scope: [both[1]], current: { verdict: "fails", output: "", matches: both } }),
    reported(BOTH_FAIL, "in-scope", { in_scope: [both[0]], out_of_scope: [] }),
  ]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ fingerprint, state }) => [fingerprint, state]), [[fingerprintOf(CONSOLE_ONE), "created"]]);
  const [issueBody] = createdBodies(f);
  assert.ok(issueBody.includes('- a.ts:1: "console.log(1)"'), issueBody);
  assert.ok(!issueBody.includes("a.ts:2:"), issueBody);
  assert.ok(issueBody.includes("- Treatment: in-scope"), issueBody);
});

test("a scope-unrunnable finding opens an Issue", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "scope-unrunnable", { scope_reason: "git diff failed" })]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state }) => state), ["created"]);
  assert.ok(createdBodies(f)[0].includes("- Treatment: scope-unrunnable"));
});

test("a search result whose body holds the fingerprint line makes the fingerprint existing without opening an Issue, and one whose body only mentions the fingerprint does not", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting"), reported(CONSOLE_ONE, "preexisting")]);
  const holding = { html_url: "https://github.com/owner/repo/issues/7", body: `text\r\ntack-proof: ${fingerprintOf(NOWHERE)}\r\n` };
  const mentioning = { html_url: "https://github.com/owner/repo/issues/8", body: `see tack-proof: ${fingerprintOf(CONSOLE_ONE)} elsewhere` };
  const out = publishWith(f, { searches: [{ items: [holding] }, { items: [mentioning] }] });
  assert.deepEqual(filedOf(out).map(({ state, url }) => [state, url]), [
    ["existing", "https://github.com/owner/repo/issues/7"],
    ["created", "https://github.com/owner/repo/issues/101"],
  ]);
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
  const [query] = ghCallsOf(f, "search").map(({ args }) => args);
  assert.ok(query.includes(`q=repo:owner/repo is:issue ${fingerprintOf(NOWHERE)}`), query.join(" "));
  assert.deepEqual(query.slice(query.indexOf("--method"), query.indexOf("--method") + 2), ["--method", "GET"]);
});

test("published after publish in the same worktree neither searches for nor opens an Issue for a created fingerprint", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  publishWith(f);
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(filedOf(outputOf(result)).map(({ state }) => state), ["created"]);
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
  assert.equal(ghCallsOf(f, "search").length, 1);
});

test("published opens the Issue for a pull request that is open with no recorded publication", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  fakePublishGh(f);
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  assert.deepEqual(filedOf(outputOf(result)).map(({ state }) => state), ["created"]);
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
});

test("publish that stops as already-published still opens an Issue for a fingerprint not yet filed, and prints filed", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  publishWith(f);
  inEarlierRound(f, "self", [reported(BOTH_FAIL, "preexisting")]);
  const again = publish(f);
  const out = outputOf(again);
  assert.equal(out.ok, false);
  assert.equal(out.reason, "already-published");
  assert.deepEqual(filedOf(out).map(({ fingerprint, state }) => [fingerprint, state]), [
    [fingerprintOf(BOTH_FAIL), "created"],
    [fingerprintOf(NOWHERE), "created"],
  ]);
  assert.equal(ghCallsOf(f, "issue-create").length, 2);
  assert.equal(publicationsOf(f).length, 1);
});

const PENDING_SINCE = "2026-12-07T00:00:00.000Z";

const TEN_MINUTES_BEFORE = "2026-12-06T23:50:00.000Z";

const ISSUE_5 = "https://github.com/owner/repo/issues/5";

const pendingAt = (f: Fixture, proof: Proof, pending_since = PENDING_SINCE): Record<string, unknown> => {
  const pending = { fingerprint: fingerprintOf(proof), state: "pending", reason: "interrupted", pending_since, at: "2026-12-07T01:00:00.000Z" };
  rewriteLaunch(f, (stored) => ({ ...stored, filed: [pending] }));
  return pending;
};

const ownIssue = (proof: Proof, html_url = ISSUE_5) => ({ html_url, body: `text\r\ntack-proof: ${fingerprintOf(proof)}\r\n` });

const sinceOf = (args: string[]): string | undefined => args.find((arg) => arg.startsWith("since="));

test("a pending fingerprint becomes created with the URL of the Issue the list of the actor's Issues finds, without searching or opening an Issue, and the list asks every page of the actor's Issues and pull requests since ten minutes before pending_since", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const out = publishWith(f, { issueLists: [[[ownIssue(NOWHERE)]]] });
  assert.deepEqual(filedOf(out).map(({ state, url }) => [state, url]), [["created", ISSUE_5]]);
  assert.deepEqual(storedFiled(f).map(({ state, url }) => [state, url]), [["created", ISSUE_5]]);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
  assert.deepEqual(ghCallsOf(f, "issue-list").map(({ args }) => args), [
    [
      "api",
      "--paginate",
      "-X",
      "GET",
      "repos/owner/repo/issues",
      "-f",
      "creator=launch-test",
      "-f",
      "state=all",
      "-f",
      `since=${TEN_MINUTES_BEFORE}`,
      "-f",
      "per_page=100",
      "--jq",
      ".[] | select(.pull_request == null) | {html_url, body}",
    ],
  ]);
});

test("a pending fingerprint whose Issue the list does not find is judged, searched for, and opened, and becomes created", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state, url }) => [state, url]), [["created", "https://github.com/owner/repo/issues/101"]]);
  assert.equal(ghCallsOf(f, "issue-list").length, 1);
  assert.equal(ghCallsOf(f, "search").length, 1);
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
});

test("a pending fingerprint whose passing proof the list does not find becomes fixed and keeps no pending_since", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(CURRENT_PASSES, "preexisting", { current: { verdict: "passes", output: "" } })]);
  pendingAt(f, CURRENT_PASSES);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state, pending_since }) => [state, pending_since]), [["fixed", undefined]]);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("a pending fingerprint whose Issue the list does not find starts a new pending_since when gh issue create again prints no Issue URL", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const out = publishWith(f, { issueCreateStdout: "created\n" });
  const [entry] = filedOf(out);
  assert.equal(entry.state, "pending");
  assert.notEqual(entry.pending_since, PENDING_SINCE);
  const sinces = ghCallsOf(f, "issue-list").map(({ args }) => sinceOf(args));
  assert.equal(sinces.length, 2);
  assert.equal(sinces[0], `since=${TEN_MINUTES_BEFORE}`);
  assert.notEqual(sinces[1], `since=${TEN_MINUTES_BEFORE}`);
});

test("neither a pull request that holds the fingerprint line nor an Issue that only mentions the fingerprint counts as the pending fingerprint's Issue", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const pull = { ...ownIssue(NOWHERE, "https://github.com/owner/repo/pull/6"), pull_request: { url: "x" } };
  const mentioning = { html_url: "https://github.com/owner/repo/issues/8", body: `see tack-proof: ${fingerprintOf(NOWHERE)} elsewhere` };
  const out = publishWith(f, { issueLists: [[[pull, mentioning]]] });
  assert.deepEqual(filedOf(out).map(({ state, url }) => [state, url]), [["created", "https://github.com/owner/repo/issues/101"]]);
  assert.equal(ghCallsOf(f, "issue-create").length, 1);
});

test("the list finds the pending fingerprint's Issue on its second page", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const other = { html_url: "https://github.com/owner/repo/issues/4", body: "another Issue" };
  const out = publishWith(f, { issueLists: [[[other], [ownIssue(NOWHERE)]]] });
  assert.deepEqual(filedOf(out).map(({ state, url }) => [state, url]), [["created", ISSUE_5]]);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("a pending fingerprint stays pending with the list's stderr and its first pending_since when the list fails or prints a line that is not JSON, neither searching nor opening an Issue, and the next list asks since ten minutes before that first pending_since", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  pendingAt(f, NOWHERE);
  const out = publishWith(f, { failIssueList: [1] });
  const [entry] = filedOf(out);
  assert.equal(entry.state, "pending");
  assert.match(String(entry.reason), /on purpose/);
  assert.equal(entry.pending_since, PENDING_SINCE);
  assert.notEqual(entry.at, "2026-12-07T01:00:00.000Z");
  assert.deepEqual(storedFiled(f).map(({ state, pending_since }) => [state, pending_since]), [["pending", PENDING_SINCE]]);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
  fakePublishGh(f, { issueListStdout: "not json\n" });
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const unreadable = published(f);
  assert.equal(unreadable.status, 0, `${unreadable.stdout}${unreadable.stderr}`);
  assert.deepEqual(filedOf(outputOf(unreadable)).map(({ state, pending_since }) => [state, pending_since]), [["pending", PENDING_SINCE]]);
  assert.match(String(filedOf(outputOf(unreadable))[0].reason), /not json/);
  fakePublishGh(f, { issueLists: [[[ownIssue(NOWHERE)]]] });
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const again = published(f);
  assert.equal(again.status, 0, `${again.stdout}${again.stderr}`);
  assert.deepEqual(filedOf(outputOf(again)).map(({ state }) => state), ["created"]);
  assert.deepEqual(ghCallsOf(f, "issue-list").map(({ args }) => sinceOf(args)), [`since=${TEN_MINUTES_BEFORE}`]);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("a pending fingerprint whose pending time is not a date stays pending with a reason naming that time, without listing, searching, or opening an Issue", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  rewriteLaunch(f, (stored) => ({ ...stored, filed: [{ fingerprint: fingerprintOf(NOWHERE), state: "pending", at: "interrupted" }] }));
  const out = publishWith(f);
  assert.equal(out.ok, true);
  const [entry] = filedOf(out);
  assert.equal(entry.state, "pending");
  assert.match(String(entry.reason), /"interrupted"/);
  assert.deepEqual(ghCallsOf(f, "issue-list"), []);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("gh issue create that exits 0 without an Issue URL makes the fingerprint created when the list finds its Issue, and leaves it pending when the list does not", () => {
  const found = accepted();
  inLastRound(found, "independent", [reported(NOWHERE, "preexisting")]);
  const created = publishWith(found, { issueCreateStdout: "created\n", issueLists: [[[ownIssue(NOWHERE)]]] });
  assert.deepEqual(filedOf(created).map(({ state, url }) => [state, url]), [["created", ISSUE_5]]);
  const missing = accepted();
  inLastRound(missing, "independent", [reported(NOWHERE, "preexisting")]);
  const pending = publishWith(missing, { issueCreateStdout: "created\n" });
  assert.deepEqual(filedOf(pending).map(({ state }) => state), ["pending"]);
  assert.match(String(filedOf(pending)[0].reason), /printed no Issue URL/);
  const [entry] = storedFiled(missing);
  const [list] = ghCallsOf(missing, "issue-list");
  const pendingSince = Date.parse(String(entry.pending_since));
  assert.equal(sinceOf(list.args), `since=${new Date(pendingSince - 10 * 60 * 1000).toISOString()}`);
});

test("a failing gh issue create makes the fingerprint created when the list finds its Issue, and stays pending with both stderrs when the list fails", () => {
  const found = accepted();
  inLastRound(found, "independent", [reported(NOWHERE, "preexisting")]);
  const created = publishWith(found, { failIssueCreate: [1], issueLists: [[[ownIssue(NOWHERE)]]] });
  assert.deepEqual(filedOf(created).map(({ state, url }) => [state, url]), [["created", ISSUE_5]]);
  const failing = accepted();
  inLastRound(failing, "independent", [reported(NOWHERE, "preexisting")]);
  const pending = publishWith(failing, { failIssueCreate: [1], failIssueList: [1] });
  const [entry] = filedOf(pending);
  assert.equal(entry.state, "pending");
  assert.match(String(entry.reason), /gh issue-create failed on purpose.*gh issue-list failed on purpose/);
});

test("the reason of a failing gh issue create omits the worktree's absolute path and quotes a mention as code", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  const out = publishWith(f, { failIssueCreate: [1], issueCreateStderr: `${worktreeOf(f)}/x.ts: @someone has no access\n` });
  const [entry] = filedOf(out);
  assert.equal(entry.state, "failed");
  assert.equal(entry.reason, "gh issue create exited 1: (internal path omitted) `@someone` has no access");
  assert.equal(storedFiled(f)[0].reason, entry.reason);
});

test("the reason of a failing gh issue create omits a path under HOME", () => {
  const f = accepted();
  const home = mkdtempSync(join(f.root, "home-"));
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  const out = publishWith(f, { failIssueCreate: [1], issueCreateStderr: `${home}/.config/gh/hosts.yml: unreadable\n` }, { HOME: home });
  const [entry] = filedOf(out);
  assert.equal(entry.state, "failed");
  assert.ok(!String(entry.reason).includes(`${home}/.config/gh/hosts.yml`), String(entry.reason));
  assert.ok(String(entry.reason).includes("(internal path omitted)"), String(entry.reason));
});

test("a failing gh issue create marks the fingerprint failed with its stderr, while publish stays ok and the pull request is published", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  const out = publishWith(f, { failIssueCreate: [1] });
  assert.equal(out.ok, true);
  assert.equal(publicationsOf(f).length, 1);
  assert.equal(ghCallsOf(f, "create").length, 1);
  const [entry] = filedOf(out);
  assert.equal(entry.state, "failed");
  assert.match(String(entry.reason), /on purpose/);
});

test("a failing gh issue create leaves published ok and the publication recorded", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  fakePublishGh(f, { failIssueCreate: [1] });
  onOrigin(f, headOf(f), { number: 9, body: bodyText(f) });
  const result = published(f);
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const out = outputOf(result);
  assert.equal(out.ok, true);
  assert.equal(publicationsOf(f).length, 1);
  assert.deepEqual(filedOf(out).map(({ state }) => state), ["failed"]);
});

test("a failing search marks the fingerprint failed and opens no Issue", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting")]);
  const out = publishWith(f, { failSearch: [1] });
  assert.equal(out.ok, true);
  const [entry] = filedOf(out);
  assert.equal(entry.state, "failed");
  assert.match(String(entry.reason), /on purpose/);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("base-unrunnable and unproven findings and findings without a proof are not candidates", () => {
  const f = accepted();
  inLastRound(f, "independent", [
    reported(NOWHERE, "base-unrunnable"),
    reported(CONSOLE_ONE, "unproven"),
    reported(NO_PROOF, "preexisting"),
  ]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out), []);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("the title starts with [Bug], fits in 120 characters, and the title and body hide internal paths and quote mentions and Issue numbers as code", () => {
  const f = accepted();
  const worktree = worktreeOf(f);
  const condition = `${worktree}/a.ts pings @someone about #12 ${"and keeps logging ".repeat(8)}on load. Second sentence.`;
  const fence = unitTest("fence.test.ts", 'const fence = "```";\ntest("fails", () => expect(double(-1)).toBe(2));');
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting", {}, condition), reported(fence, "preexisting")]);
  publishWith(f);
  const [first, second] = ghCallsOf(f, "issue-create");
  const title = titleOf(first.args);
  assert.ok(title.startsWith("[Bug] "), title);
  assert.equal([...title].length, 120);
  assert.ok(title.endsWith("…"), title);
  assert.ok(!title.includes("Second sentence"), title);
  for (const text of [title, String(first.body), String(second.body)]) {
    assert.ok(!text.includes(worktree), text);
    assert.ok(!text.includes(f.repo), text);
  }
  assert.ok(title.includes("`@someone`") && title.includes("`#12`"), title);
  assert.ok(String(first.body).includes("`@someone`") && String(first.body).includes("`#12`"), String(first.body));
  assert.ok(String(second.body).includes(`\`\`\`\`ts\n${fence.content}\`\`\`\``), String(second.body));
});

test("the title keeps a mention and an Issue number inside an existing code span, and escapes a stray backtick so that it cannot pair with the quotes of the mention and the Issue number after it", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting", {}, "Running `npm i @types/node` with ` before @owner and #7 logs.")]);
  publishWith(f);
  const [created] = ghCallsOf(f, "issue-create");
  assert.equal(titleOf(created.args), "[Bug] Running `npm i @types/node` with \\` before ``@owner`` and ``#7`` logs.");
});

test("the title separates a quoted mention from a code span it touches, and quotes an Issue number written with a backslash", () => {
  const f = accepted();
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting", {}, "Run `x`@owner and \\#9 now.")]);
  publishWith(f);
  const [created] = ghCallsOf(f, "issue-create");
  assert.equal(titleOf(created.args), "[Bug] Run `x` `@owner` and `#9` now.");
});

test("a proof whose rule holds the worktree's absolute path is not filed and becomes failed", () => {
  const f = accepted();
  const internal = astGrep(`console.log("${worktreeOf(f)}")`);
  inLastRound(f, "independent", [reported(internal, "preexisting")]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state, reason }) => [state, reason]), [["failed", "the proof contains an internal path"]]);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});

test("the Problem and Action lines of the Issue body hide the worktree path and quote mentions and Issue numbers as code", () => {
  const f = accepted();
  const worktree = worktreeOf(f);
  const entry = reported(NOWHERE, "preexisting");
  inLastRound(f, "independent", [
    {
      ...entry,
      finding: { ...entry.finding, problem: `p ${worktree}/a.ts pings @someone about #12`, action: `a ${worktree}/a.ts pings @someone about #12` },
    },
  ]);
  publishWith(f);
  const [issueBody] = createdBodies(f);
  const lines = issueBody.split("\n");
  assert.ok(lines.includes("- Problem: p (internal path omitted) pings `@someone` about `#12`"), issueBody);
  assert.ok(lines.includes("- Action: a (internal path omitted) pings `@someone` about `#12`"), issueBody);
  assert.ok(!issueBody.includes(worktree), issueBody);
});

test("a match line of the Issue body quotes the mentions and Issue numbers of the recorded match text as code", () => {
  const f = accepted();
  const current = { verdict: "fails", output: "", matches: [{ file: "z.ts", text: "@someone #12", line: 7, end_line: 7 }] };
  inLastRound(f, "independent", [reported(NOWHERE, "preexisting", { current })]);
  publishWith(f);
  const [issueBody] = createdBodies(f);
  assert.ok(issueBody.split("\n").includes('- z.ts:7: "`@someone` `#12`"'), issueBody);
});

test("a proof whose test content holds the worktree's absolute path is not filed and becomes failed", () => {
  const f = accepted();
  const internal = unitTest("internal.test.ts", `test("reads", () => expect("${worktreeOf(f)}/a.ts").toBe(""));`);
  inLastRound(f, "independent", [reported(internal, "preexisting")]);
  const out = publishWith(f);
  assert.deepEqual(filedOf(out).map(({ state, reason }) => [state, reason]), [["failed", "the proof contains an internal path"]]);
  assert.deepEqual(ghCallsOf(f, "search"), []);
  assert.deepEqual(ghCallsOf(f, "issue-create"), []);
});
