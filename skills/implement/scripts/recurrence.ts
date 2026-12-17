import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git, treeHash } from "../../_lib/gate_record.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import { codexReplyOf, runCodexOnce } from "./codex-child.ts";
import { isPositiveSafeInteger, nonEmpty, sha256 } from "./launch-state.ts";

type Example = { revision: string; path: string };
type Incident = {
  pr: number;
  issue: number;
  cause: string;
  confirmed: boolean;
  correction: string;
  before: Example;
  after: Example;
};
type Trial = { prompt: string; expected: string[]; model: string; path: string };
type Observation = { session: string; decisions: string[]; duration: number; tokens: number };
export type Rule = {
  kind: "rule";
  cause: string;
  incidents: Incident[];
  alternative: string;
  sideEffects: string;
  cost: string;
  unknowns: string;
  feedback: string;
  file: string;
} & ({
  method: "lint" | "ast-grep";
  count: { rules: { issue: string; prs: number[] }[] };
  items: { issue: string; rule: string; existing: number; prs: { pr: number; before: Example; after: Example }[]; valid: Example[] };
  severity: "warning" | "error";
} | {
  method: "codex";
  trial: Trial;
  runs: [Observation, Observation];
  experiment: string;
});

const oid = /^[a-f0-9]{40}$/;
export const publicationLine = (s: unknown) => nonEmpty(s) && !/[\r\n]|<!--|file:\/\/|\/Users\/|\/private\/|\/home\//i.test(s);

function instructions(root: string, version: string, path: string) {
  assert(oid.test(version) && publicationLine(path) && path.endsWith(".md"));
  const value = git(["show", version + ":" + path], root);
  assert(nonEmpty(value));
  return value;
}

async function compare(root: string, base: string, tree: string, trial: Trial) {
  const { model, prompt, path } = trial;
  assert(nonEmpty(prompt) && publicationLine(model));
  const cwd = createTempDir("rule-agent-");
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    const runs = [];
    for (const version of [base, tree]) {
      const result = await runCodexOnce({
        cwd, model, effort: undefined, timeoutMs: 300000,
        prompt: instructions(root, version, path) + "\n\n" + prompt,
        schema: { type: "object", additionalProperties: false, required: ["decisions"],
          properties: { decisions: { type: "array", items: { type: "string" } } } },
      });
      assert(result.code === 0 && !result.timedOut, result.stderr || "Codex comparison failed or timed out");
      const reply = codexReplyOf(result.stdout);
      assert(typeof reply !== "string", String(reply));
      const usage = reply.usage as { output_tokens: number };
      runs.push({ session: reply.session_id, decisions: (reply.structured_output as Observation).decisions,
        duration: result.durationMs, tokens: usage.output_tokens });
    }
    return { runs, experiment: sha256(JSON.stringify([base, tree, trial, runs])) };
  } finally {
    removeTempDir(cwd);
  }
}

function diagnose(root: string, rule: Extract<Rule, { method: "lint" | "ast-grep" }>, incidents: Incident[]) {
  const { count, items, severity } = rule;
  assert.equal(items.issue, rule.cause);
  assert(publicationLine(items.rule));
  const matches = count.rules.filter(r => r.issue === rule.cause);
  assert.equal(matches.length, 1);
  assert.deepEqual(new Set(matches[0].prs), new Set(incidents.map(i => i.pr)));
  for (const incident of incidents) {
    const pair = items.prs.find(p => p.pr === incident.pr);
    assert(pair);
    for (const key of ["before", "after"] as const) {
      assert.equal(pair[key].revision, incident[key].revision);
      assert.equal(pair[key].path, incident[key].path);
    }
  }
  const dir = createTempDir("rule-diagnose-");
  try {
    const source = join(dir, "count.json");
    const examples = join(dir, "items.json");
    writeFileSync(source, JSON.stringify(count));
    writeFileSync(examples, JSON.stringify(items));
    const run = spawnSync(join(import.meta.dirname, "../../../rein/bin/rein"),
      ["improve", "diagnose", source, "--items", examples], { cwd: root, encoding: "utf8" });
    assert.equal(run.status, 0, run.stdout || run.stderr || "rein diagnose failed");
    const result = JSON.parse(run.stdout);
    assert(["warning", "error"].includes(severity) && result.severity === severity);
    assert(result.report.split("\n").every(publicationLine));
    return result.report;
  } finally {
    removeTempDir(dir);
  }
}

export function ruleEvidence(root: string, rule: Rule & { base: string; tree: string }) {
  const { cause, incidents, alternative, sideEffects, cost, unknowns, base, tree, file } = rule;
  assert([cause, alternative, sideEffects, cost, unknowns, file].every(publicationLine));
  assert.equal(rule.feedback, tree);
  assert.equal(git(["cat-file", "-t", tree], root), "tree");
  assert.equal(git(["diff", "--name-only", "--no-renames", "-z", base, tree], root), file + "\0");
  assert(git(["--literal-pathspecs", "ls-tree", tree, "--", file], root)?.startsWith("100644 blob "));
  assert(incidents.length >= 2 && incidents.length === new Set(incidents.map(i => i.pr)).size);
  const details = incidents.map(({ pr, issue, cause: reason, confirmed, correction, before, after }) => {
    assert(isPositiveSafeInteger(pr) && isPositiveSafeInteger(issue) && confirmed === true && reason === cause && publicationLine(correction));
    assert(before.revision !== after.revision);
    const sources = [before, after].map(({ revision, path }) => {
      assert(oid.test(revision) && publicationLine(path) && git(["cat-file", "-t", revision + ":" + path], root) === "blob");
      return revision + ":" + path;
    });
    assert.equal(git(["merge-base", "--is-ancestor", before.revision, after.revision], root), "");
    assert(git(["rev-parse", sources[0]], root) !== git(["rev-parse", sources[1]], root));
    return "Issue #" + issue + " PR #" + pr + " " + sources.join(" → ") + " " + correction;
  });
  if (rule.method === "codex") {
    const { trial, runs, experiment } = rule;
    assert.equal(trial.path, file);
    assert.notEqual(instructions(root, base, file), instructions(root, tree, file));
    assert(publicationLine(trial.model) && nonEmpty(trial.prompt));
    assert.equal(experiment, sha256(JSON.stringify([base, tree, trial, runs])));
    const [before, after] = runs;
    assert(runs.length === 2 && before.session !== after.session);
    assert(trial.expected.length === incidents.length + 1 && trial.expected.every(publicationLine));
    for (const run of runs) {
      assert(nonEmpty(run.session) && isPositiveSafeInteger(run.duration) && isPositiveSafeInteger(run.tokens));
      assert(run.decisions.length === trial.expected.length && run.decisions.every(publicationLine));
    }
    assert.deepEqual(after.decisions, trial.expected);
    assert.equal(before.decisions.at(-1), trial.expected.at(-1));
    assert.notDeepEqual(before.decisions, after.decisions);
    details.push(trial.model + " " + runs.map(r => JSON.stringify(r.decisions) + " " + r.duration + " ms " + r.tokens + " output tokens").join(" → "));
  } else {
    assert(["lint", "ast-grep"].includes(rule.method));
    assert(/\.(jsonc?|ya?ml|[cm]?[jt]s)$/.test(file));
    details.push(diagnose(root, rule, incidents));
  }
  return ["Cause: " + cause, ...details, "Alternative: " + alternative, "Side effects: " + sideEffects,
    "Cost: " + cost, "Unknowns: " + unknowns, "check:feedback passed " + tree].join("\n");
}

if (import.meta.main) {
  const [, , action, input] = process.argv;
  const root = process.cwd();
  if (action === "history") {
    assert(/^[\w.-]+\/[\w.-]+$/.test(input));
    const read = (args: string[]) => JSON.parse(execFileSync("gh", ["pr", ...args, "--repo", input,
      "--json", "number,title,url,closingIssuesReferences,body,reviews,mergedAt"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
    const pullRequests = read(["list", "--state", "merged", "--limit", "100"]);
    assert(Array.isArray(pullRequests));
    for (const number of process.argv.slice(4)) {
      assert(/^[1-9]\d*$/.test(number) && isPositiveSafeInteger(Number(number)));
      if (pullRequests.some(p => p.number === Number(number))) continue;
      const pr = read(["view", number]);
      assert(pr.number === Number(number) && pr.mergedAt);
      pullRequests.push(pr);
    }
    console.log(JSON.stringify({ pullRequests, reverts: [] }));
  } else if (action === "feedback") {
    const feedback = treeHash(root);
    assert(feedback);
    execFileSync("bun", ["run", "check:feedback"], { stdio: ["ignore", "inherit", "inherit"] });
    assert.equal(treeHash(root), feedback);
    console.log(JSON.stringify({ feedback }));
  } else {
    assert.equal(action, "compare");
    const { base, tree, trial } = JSON.parse(readFileSync(input, "utf8"));
    console.log(JSON.stringify(await compare(root, base, tree, trial)));
  }
}
