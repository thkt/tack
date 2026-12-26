import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, resolve, join, posix } from "node:path";
import {
  gateLocation,
  git,
  LAUNCH_FILE,
  readJson,
  treeHash,
} from "../../_lib/gate_record.ts";
import { readBlobs } from "../../_lib/git-blobs.ts";
import { createTempDir, removeTempDir } from "../../_lib/sweep-temp-dirs.ts";
import {
  codexTurnOf,
  runCodexOnce,
} from "../../implement/scripts/codex-child.ts";
import { remoteHeadOf } from "../../implement/scripts/publish.ts";
import {
  isPositiveSafeInteger,
  launchOf,
  nonEmpty,
  objectOf,
  publishTargetOf,
  REMOTE,
  remoteProblem,
  sha256,
} from "../../implement/scripts/launch-state.ts";

declare const Bun: { YAML: { parse(input: string): unknown } };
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
type Trial = {
  prompt: string;
  expected: string[];
  model: string;
  path: string;
};
type Point = { line: number; column: number };
interface Target extends Example {
  start: Point;
  end: Point;
}
interface ValidExample extends Target {
  code: string;
}
interface StaticRule extends RuleDetails {
  method: "lint" | "ast-grep";
  count: { rules: { issue: string; prs: number[] }[] };
  items: {
    issue: string;
    rule: string;
    prs: { pr: number; before: Target; after: Target }[];
    valid: ValidExample[];
  };
  severity: "warning" | "error";
}
interface CodexRule extends RuleDetails {
  method: "codex";
  trial: Trial;
}
interface RuleDetails {
  kind: "rule";
  cause: string;
  incidents: Incident[];
  alternative: string;
  sideEffects: string;
  cost: string;
  unknowns: string;
  file: string;
}
export type Rule = StaticRule | CodexRule;
interface PlanContext {
  base: string;
  tree: string;
  repository: string;
  source: number;
}
interface StaticPlan extends StaticRule, PlanContext {}
interface CodexPlan extends CodexRule, PlanContext {}
type Plan = StaticPlan | CodexPlan;

const oid = /^[a-f0-9]{40}$/;
export const publicationLine = (s: unknown) =>
  nonEmpty(s) &&
  !/[\r\n]|<!--|file:\/\/|\/Users\/|\/private\/|\/home\//i.test(s);
const pathOK = (s: string) =>
  publicationLine(s) &&
  /^[\w.-]+(?:\/[\w.-]+)*$/.test(s) &&
  posix.normalize(s) === s &&
  !s.startsWith("../") &&
  !s.split("/").includes(".git");

export function publicationOrigin(
  root: string,
  plan: { repository: string; source: number; kind: string },
): string {
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    root,
  );
  const here = gateLocation(root);
  assert(common && here);
  const linked = join(common, "worktrees");
  const dirs = lstatSync(linked, { throwIfNoEntry: false })
    ? readdirSync(linked, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(linked, entry.name))
    : [];
  const parents = [];
  for (const dir of [common, ...dirs]) {
    const gate = join(dir, basename(here.dir));
    const file = join(gate, LAUNCH_FILE);
    if (!lstatSync(file, { throwIfNoEntry: false })) continue;
    const stored = objectOf(readJson(file));
    const launch = launchOf(stored);
    assert(stored && launch, "Unreadable launch permissions");
    if (launch.repository !== plan.repository || launch.issue !== plan.source) {
      assert(gate !== here.dir);
      continue;
    }
    assert(!launch.no_publish, "Parent forbids publication");
    const path: string | undefined =
      dir === common
        ? git(["worktree", "list", "--porcelain", "-z"], root)
            ?.split("\0")[0]
            .slice(9)
        : dirname(
            resolve(
              dir,
              readFileSync(join(dir, "gitdir"), "utf8").replace(/\n$/, ""),
            ),
          );
    assert(
      path && gateLocation(path)?.dir === gate,
      "Cannot check launch permissions",
    );
    if (plan.kind === "rule")
      assert.equal(git(["branch", "--show-current"], path), launch.branch);
    parents.push([gate, launch, stored.agreement_generation, stored.implement]);
  }
  if (plan.kind === "rule")
    assert.equal(parents.length, 1, "Need a unique parent launch");
  return sha256(JSON.stringify(parents));
}

function blobs(root: string, rev: string, files: Set<string>) {
  assert(oid.test(rev) && [...files].every(pathOK));
  if (!files.size) return new Map<string, string>();
  const list = git(
    ["--literal-pathspecs", "ls-tree", "-lz", rev, "--", ...files],
    root,
  );
  assert(list);
  const result = new Map<string, string>();
  for (const row of list.split("\0").filter(Boolean)) {
    const match = /^100644 blob ([0-9a-f]+) +(\d+)\t(.+)$/.exec(row);
    assert(
      match && files.has(match[3]) && Number(match[2]) <= 16 * 1024 * 1024,
    );
    result.set(match[3], match[1]);
  }
  assert.equal(result.size, files.size);
  const contents = readBlobs(root, new Set(result.values()));
  for (const [file, id] of result) result.set(file, contents.get(id)!);
  return result;
}

function blob(root: string, rev: string, file: string) {
  return blobs(root, rev, new Set([file])).get(file)!;
}

function pull(root: string, repository: string, number: number) {
  assert(isPositiveSafeInteger(number));
  const data = JSON.parse(
    execFileSync(
      "gh",
      [
        "pr",
        "view",
        String(number),
        "--repo",
        repository,
        "--json",
        "number,url,title,body,reviews,mergedAt,mergeCommit,baseRefName,commits,closingIssuesReferences",
      ],
      { cwd: root, encoding: "utf8" },
    ),
  );
  assert(
    data.number === number &&
      data.url === "https://github.com/" + repository + "/pull/" + number &&
      data.mergedAt &&
      oid.test(data.mergeCommit.oid),
  );
  return data;
}

function reversals(root: string, base: string) {
  const log = git(
    [
      "log",
      "--format=%H%x00%B%x00",
      "-i",
      "--grep=^Revert",
      "--grep=This reverts commit",
      base,
    ],
    root,
  );
  assert(
    log !== null &&
      git(["rev-parse", "--is-shallow-repository"], root) === "false",
  );
  const parts = log.split("\0");
  const records = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const body = parts[i + 1];
    const reverted = /This reverts commit ([a-f0-9]{7,40})/i.exec(body)?.[1];
    if (reverted || /^Revert\b/im.test(body))
      records.push({ commit: parts[i].trim(), reverted, body });
  }
  return records;
}

type IncidentReader = (revision: string, path: string) => string;

function incidentReader(root: string): IncidentReader {
  const contents = new Map<string, string>();
  return (revision: string, path: string) =>
    contents.getOrInsertComputed(revision + ":" + path, () =>
      blob(root, revision, path),
    );
}

function origins(
  root: string,
  plan: Plan,
  branch: string,
  read = incidentReader(root),
): string[] {
  const { repository, incidents, base, cause } = plan;
  assert(
    incidents.length >= 2 &&
      incidents.length === new Set(incidents.map((i) => i.pr)).size,
  );
  const current = blobs(
    root,
    base,
    new Set(incidents.map((i) => i.after.path)),
  );
  const reverts = reversals(root, base);
  const seen = new Set<string>();
  return incidents.map(
    ({ pr, issue, cause: reason, confirmed, correction, before, after }) => {
      assert(
        isPositiveSafeInteger(issue) &&
          confirmed === true &&
          reason === cause &&
          publicationLine(correction),
      );
      const data = pull(root, repository, pr);
      const merge = data.mergeCommit.oid;
      assert.equal(data.baseRefName, branch, "Unexpected PR base");
      assert(
        data.closingIssuesReferences.some(
          (v: { url: string }) =>
            v.url === "https://github.com/" + repository + "/issues/" + issue,
        ),
      );
      assert(
        oid.test(before.revision) &&
          oid.test(after.revision) &&
          before.path === after.path,
      );
      const commits = data.commits.map((c: { oid: string }) => c.oid);
      assert(
        commits.length &&
          commits.length < 100 &&
          commits.every((id: string) => oid.test(id)),
      );
      const at = commits.indexOf(after.revision);
      const start = commits.indexOf(before.revision);
      assert(
        at >= 0 &&
          (start >= 0
            ? start < at
            : git(["rev-parse", commits[0] + "^"], root) === before.revision),
      );
      assert.equal(
        git(
          ["merge-base", "--is-ancestor", before.revision, after.revision],
          root,
        ),
        "",
      );
      assert.equal(git(["merge-base", "--is-ancestor", merge, base], root), "");
      if (after.revision !== merge)
        assert.equal(
          git(["merge-base", "--is-ancestor", after.revision, merge], root),
          "",
        );
      assert(
        !seen.has(merge) && !seen.has(after.revision),
        "Duplicate correction",
      );
      seen.add(merge).add(after.revision);
      const old = read(before.revision, before.path);
      const fixed = read(after.revision, after.path);
      const pair = sha256(JSON.stringify([before.path, old, fixed]));
      assert(!seen.has(pair), "Duplicate correction");
      seen.add(pair);
      assert(
        old !== fixed &&
          fixed === read(merge, after.path) &&
          old !== current.get(after.path),
      );
      for (const r of reverts) {
        if (git(["merge-base", "--is-ancestor", merge, r.commit], root) !== "")
          continue;
        const reverted = r.reverted;
        assert(
          !(
            reverted &&
            [merge, ...commits].some((id) => id.startsWith(reverted))
          ) &&
            !r.body.match(new RegExp("#" + pr + "\\b")) &&
            (reverted || !r.body.includes(data.title)),
          "Reverted PR",
        );
      }
      return (
        "Issue #" +
        issue +
        " PR #" +
        pr +
        " " +
        before.revision +
        ":" +
        before.path +
        " → " +
        after.revision +
        ":" +
        after.path +
        " " +
        correction
      );
    },
  );
}

interface TrialRun {
  session: string;
  decisions: string[];
  duration: number;
  tokens: number;
}

async function compare(
  root: string,
  plan: CodexPlan,
): Promise<{ runs: TrialRun[]; report: string }> {
  const { trial, file, base, tree, incidents } = plan;
  const { model, prompt, expected } = trial;
  assert(
    file === "AGENTS.md" &&
      trial.path === file &&
      nonEmpty(prompt) &&
      publicationLine(model),
  );
  assert(
    expected.length === incidents.length + 1 && expected.every(publicationLine),
  );
  const cwd = createTempDir("rule-agent-");
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    const runs = [];
    for (const version of [base, tree]) {
      const text = blob(root, version, file);
      assert(nonEmpty(text) && Buffer.byteLength(text) <= 32768);
      writeFileSync(join(cwd, file), text);
      const result = await runCodexOnce({
        cwd,
        model,
        effort: undefined,
        timeoutMs: 300000,
        prompt,
        schema: {
          type: "object",
          additionalProperties: false,
          required: ["decisions"],
          properties: {
            decisions: { type: "array", items: { type: "string" } },
          },
        },
      });
      assert(
        result.code === 0 && !result.timedOut,
        result.stderr || "Codex comparison failed or timed out",
      );
      const { parsed: reply } = codexTurnOf(result);
      if (typeof reply === "string") assert.fail(reply);
      const tokens = reply.usage.output_tokens;
      const decisions = (reply.structured_output as { decisions: string[] })
        .decisions;
      assert(
        nonEmpty(reply.session_id) &&
          isPositiveSafeInteger(result.durationMs) &&
          isPositiveSafeInteger(tokens),
      );
      assert(
        decisions.length === expected.length &&
          decisions.every(publicationLine),
      );
      runs.push({
        session: reply.session_id,
        decisions,
        duration: result.durationMs,
        tokens,
      });
    }
    const [before, after] = runs;
    assert.notEqual(before.session, after.session);
    assert.deepEqual(after.decisions, expected);
    assert.equal(before.decisions.at(-1), expected.at(-1));
    assert.notDeepEqual(before.decisions, after.decisions);
    return {
      runs,
      report:
        model +
        " " +
        runs
          .map(
            (r) =>
              JSON.stringify(r.decisions) +
              " " +
              r.duration +
              " ms " +
              r.tokens +
              " output tokens",
          )
          .join(" → "),
    };
  } finally {
    removeTempDir(cwd);
  }
}

interface EffectiveLint {
  baseline: string;
  previous: "allow" | "warn" | undefined;
  id: string;
}

export function effectiveLint(
  dir: string,
  root: string,
  rule: string,
  severity: StaticPlan["severity"],
  baseline: string,
  content: string,
): EffectiveLint {
  const old = JSON.parse(readFileSync(baseline, "utf8"));
  const next = JSON.parse(content);
  const level = severity === "warning" ? "warn" : "error";
  const keys = Object.keys(next.rules).filter(
    (key) => next.rules[key] === level && old.rules?.[key] !== level,
  );
  assert.equal(keys.length, 1);
  const [key] = keys;
  assert([undefined, "off", "warn"].includes(old.rules?.[key]));
  assert.deepEqual(next, { ...old, rules: { ...old.rules, [key]: level } });
  assert(!next.extends && !next.jsPlugins);

  const print = (file: string) => {
    const config = JSON.parse(
      execFileSync(
        process.execPath,
        ["lint", "--no-script", "-c", file, "--print-config"],
        { cwd: root, encoding: "utf8" },
      ),
    );
    assert(
      objectOf(config.rules) &&
        (config.overrides === undefined || Array.isArray(config.overrides)),
    );
    return config;
  };
  const before = print(baseline);
  const after = print(join(root, ".oxlintrc.json"));
  const probe = join(dir, "rule.json");
  const resolvedRules = (names: string[], plugins = after.plugins) => {
    const rules = Object.fromEntries(names.map((name) => [name, "error"]));
    writeFileSync(
      probe,
      JSON.stringify({ plugins, categories: { correctness: "off" }, rules }),
    );
    return print(probe).rules;
  };
  const rules = resolvedRules([rule]);
  const [id] = Object.keys(rules);
  assert(nonEmpty(id));
  assert.deepEqual(rules, { [id]: "deny" });
  const previous = before.rules[id];
  assert(
    previous === undefined ||
      previous === "allow" ||
      (previous === "warn" && level === "error"),
    "Expected an effective increase",
  );
  assert.deepEqual(after, {
    ...before,
    rules: { ...before.rules, [id]: level === "error" ? "deny" : "warn" },
  });
  assert.equal(after.overrides?.length ?? 0, next.overrides?.length ?? 0);
  for (const override of after.overrides ?? []) {
    assert(objectOf(override.rules));
    const plugins = [
      ...new Set([...after.plugins, ...(override.plugins ?? [])]),
    ];
    const overridden = resolvedRules(Object.keys(override.rules), plugins);
    assert(!Object.hasOwn(overridden, id), "Overridden rule");
  }
  return { baseline, previous, id };
}

function configuration(
  root: string,
  plan: StaticPlan,
  dir: string,
  saveBaseline: (content: string) => string,
): EffectiveLint | undefined {
  const {
    base,
    tree,
    file,
    items: { rule },
    severity,
  } = plan;
  assert(publicationLine(rule) && ["warning", "error"].includes(severity));
  const content = blob(root, tree, file);
  const existing = git(["ls-tree", base, "--", file], root);
  if (plan.method === "lint") {
    assert.equal(file, ".oxlintrc.json");
    const baseline = saveBaseline(existing ? blob(root, base, file) : "{}");
    return effectiveLint(dir, root, rule, severity, baseline, content);
  }
  assert(plan.method === "ast-grep" && !existing && /\.ya?ml$/.test(file));
  const config = Bun.YAML.parse(blob(root, base, "sgconfig.yml")) as {
    ruleDirs: string[];
  };
  assert(
    Array.isArray(config.ruleDirs) && config.ruleDirs.includes(dirname(file)),
  );
  const previous = git(
    ["ls-tree", "-r", "--name-only", "-z", base, "--", ...config.ruleDirs],
    root,
  );
  assert(previous !== null);
  const paths = new Set(previous.split("\0").filter((p) => /\.ya?ml$/.test(p)));
  for (const text of blobs(root, base, paths).values()) {
    const prior = Bun.YAML.parse(text) as { id: string };
    assert(nonEmpty(prior.id));
    assert.notEqual(prior.id, rule, "Duplicate rule ID");
  }
  const next = Bun.YAML.parse(content) as {
    id: string;
    severity: string;
    language: string;
  };
  assert(
    !("files" in next || "ignores" in next),
    "Rule must cover every example and existing file",
  );
  assert(
    next.id === rule &&
      next.severity === severity &&
      next.language === "TypeScript",
  );
}

export function diagnosticLocator(code: string): (offset: number) => Point {
  const bytes = Buffer.from(code);
  const starts = [0];
  let newline = bytes.indexOf(10);
  return (offset: number) => {
    assert(Number.isSafeInteger(offset) && offset >= 0);
    while (newline >= 0 && newline < offset) {
      starts.push(newline + 1);
      newline = bytes.indexOf(10, newline + 1);
    }
    let low = 0,
      high = starts.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (starts[mid] <= offset) low = mid;
      else high = mid;
    }
    return {
      line: low + 1,
      column: bytes.toString("utf8", starts[low], offset).length + 1,
    };
  };
}

interface Diagnostic extends Point {
  path: string;
  rule: string;
}
interface MeasuredExample extends Target {
  source: string;
  rule: string;
  command: string;
  status: "ok";
  diagnostics: Diagnostic[];
}
interface Diagnosis {
  measured: {
    issue: string;
    rule: string;
    existing: number;
    prs: { pr: number; before: MeasuredExample; after: MeasuredExample }[];
    valid: MeasuredExample[];
  };
  report: string;
}

function diagnose(root: string, plan: StaticPlan, branch: string) {
  const { count, items, severity, incidents, method, file } = plan;
  const { rule } = items;
  assert.equal(items.issue, plan.cause);
  const matches = count.rules.filter((r) => r.issue === plan.cause);
  assert.equal(matches.length, 1);
  assert.deepEqual(
    new Set(matches[0].prs),
    new Set(incidents.map((i) => i.pr)),
  );
  const dir = createTempDir("rule-diagnose-");
  const lint = method === "lint";
  const exe = lint
    ? process.execPath
    : join(import.meta.dirname, "../../../node_modules/.bin/ast-grep");
  const diagnosticsFor = (cwd: string, path: string, config: string) => {
    const args = lint
      ? ["lint", "--no-script", "-c", config, "-f", "json"]
      : ["scan", "-r", config, "--json=compact"];
    const run = spawnSync(exe, [...args, "--", path], {
      cwd,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    const output = JSON.parse(run.stdout);
    if (lint) assert(output.number_of_files > 0);
    const diagnostics = lint ? output.diagnostics : output;
    assert(Array.isArray(diagnostics));
    assert.equal(
      run.status,
      diagnostics.some((d) => d.severity === "error") ? 1 : 0,
      run.stderr,
    );
    return diagnostics;
  };
  let baseline: string | undefined;
  try {
    const effective = configuration(root, plan, dir, (original) => {
      const path = join(root, ".oxlint-before-" + randomUUID() + ".json");
      const fd = openSync(path, "wx", 0o600);
      baseline = path;
      try {
        writeFileSync(fd, original);
      } finally {
        closeSync(fd);
      }
      return path;
    });
    const read = incidentReader(root);
    const history = origins(root, plan, branch, read);
    const scan = (cwd: string, path: string, code?: string) => {
      const targets = (config: string) =>
        diagnosticsFor(cwd, path, config).filter((d) => {
          const id = lint ? d.code : d.ruleId;
          assert(nonEmpty(id));
          if (!effective) return id === rule;
          return (
            id
              .replace(/^([^()]+)\(([^()]+)\)$/, "$1/$2")
              .replace(/^eslint\//, "") === effective.id
          );
        });
      const diagnostics = targets(join(root, file));
      if (effective) {
        const before = targets(effective.baseline);
        if (effective.previous === "warn") {
          const locations = (items: typeof before, expected: string) =>
            items
              .map((d) => {
                assert.equal(d.severity, expected);
                return JSON.stringify([d.filename, d.labels[0].span]);
              })
              .sort();
          assert.deepEqual(
            locations(before, "warning"),
            locations(diagnostics, severity),
          );
        } else assert.equal(before.length, 0);
      }
      if (!diagnostics.length) return [];
      const locate = diagnosticLocator(code ?? "");
      return diagnostics.map((d) => {
        assert.equal(d.severity, severity);
        const offset = lint
          ? d.labels[0].span.offset
          : d.range.byteOffset.start;
        return { path, rule, ...locate(offset) };
      });
    };
    const existing = scan(root, ".").length;
    const examples = new Set<string>();
    const measure = (
      target: Target,
      code: string,
      source: string,
    ): MeasuredExample => {
      const { path, revision, start, end } = target;
      assert(
        nonEmpty(code) &&
          pathOK(path) &&
          !path.startsWith("-") &&
          path.endsWith(".ts"),
      );
      const lines = code.split("\n");
      for (const p of [start, end])
        assert(
          isPositiveSafeInteger(p.line) &&
            isPositiveSafeInteger(p.column) &&
            p.column <= lines[p.line - 1].length + 1,
        );
      const fragment = lines
        .slice(start.line - 1, end.line)
        .join("\n")
        .slice(
          start.column - 1,
          lines
            .slice(start.line - 1, end.line - 1)
            .reduce((n, s) => n + s.length + 1, 0) +
            end.column -
            1,
        )
        .trim();
      assert(fragment);
      if (source === "自作")
        assert(
          !examples.has(fragment) &&
            !examples.has(code.trim()) &&
            revision === sha256(code),
        );
      examples.add(fragment).add(code.trim());
      const cwd = join(dir, revision);
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), code);
      return {
        source,
        revision,
        path,
        start,
        end,
        rule,
        command:
          (lint ? "bun lint --no-script -c " : "ast-grep scan -r ") +
          file +
          " " +
          path,
        status: "ok",
        diagnostics: scan(cwd, path, code),
      };
    };
    const prs = items.prs.map((pair) => {
      const incident = incidents.find((i) => i.pr === pair.pr);
      assert(incident);
      const check = (key: "before" | "after") => {
        const { revision, path } = incident[key];
        assert(pair[key].revision === revision && pair[key].path === path);
        return measure(pair[key], read(revision, path), "#" + pair.pr);
      };
      return { pr: pair.pr, before: check("before"), after: check("after") };
    });
    const valid = items.valid.map((v) => measure(v, v.code, "自作"));
    const measured = { issue: items.issue, rule, existing, prs, valid };
    const source = join(dir, "count.json");
    const results = join(dir, "items.json");
    writeFileSync(source, JSON.stringify(count));
    writeFileSync(results, JSON.stringify(measured));
    const run = spawnSync(
      join(import.meta.dirname, "../../../rein/bin/rein"),
      ["improve", "diagnose", source, "--items", results],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(
      run.status,
      0,
      run.stdout || run.stderr || "rein diagnose failed",
    );
    const result = JSON.parse(run.stdout);
    assert.equal(result.severity, severity, result.report);
    assert(result.report.split("\n").every(publicationLine));
    return { history, result: { measured, report: result.report } };
  } finally {
    if (baseline) unlinkSync(baseline);
    removeTempDir(dir);
  }
}

function receipt(root: string, plan: Plan): string {
  const common = git(
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    root,
  );
  assert(common);
  const key = sha256(
    JSON.stringify([
      publicationOrigin(root, plan),
      plan,
      sha256(readFileSync(import.meta.filename)),
    ]),
  );
  return join(common, "tack-follow-ups", "measurements", key);
}

async function verify(
  root: string,
  plan: Plan,
): Promise<Diagnosis | { runs: TrialRun[]; report: string }> {
  assert(
    plan.kind === "rule" &&
      oid.test(plan.base) &&
      oid.test(plan.tree) &&
      /^[\w.-]+\/[\w.-]+$/.test(plan.repository),
  );
  const path = receipt(root, plan);
  const { tree, base, file } = plan;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify({ pending: true }), { mode: 0o600 });
  assert(!remoteProblem(root, plan.repository));
  assert.equal(git(["rev-parse", "HEAD"], root), base);
  assert.equal(treeHash(root), tree);
  assert.equal(
    git(["diff", "--name-only", "--no-renames", "-z", base, tree], root),
    file + "\0",
  );
  const target = publishTargetOf(plan.repository, root);
  assert("defaultBranch" in target);
  const upstream = remoteHeadOf(root, REMOTE, target.defaultBranch);
  assert(
    "sha" in upstream && upstream.sha === base,
    "Reverify against the remote base",
  );
  const { history, result } =
    plan.method === "codex"
      ? {
          history: origins(root, plan, target.defaultBranch),
          result: await compare(root, plan),
        }
      : diagnose(root, plan, target.defaultBranch);
  execFileSync("bun", ["run", "check:feedback"], {
    cwd: root,
    stdio: ["ignore", "inherit", "inherit"],
  });
  assert.equal(treeHash(root), tree);
  assert.equal(path, receipt(root, plan));
  writeFileSync(
    path,
    JSON.stringify({ history, result, tree, base, key: sha256(path) }),
    { mode: 0o600 },
  );
  return result;
}

export function ruleEvidence(
  root: string,
  plan: Plan,
  branch?: string,
): string {
  const { cause, alternative, sideEffects, cost, unknowns, base, tree, file } =
    plan;
  assert(
    [cause, alternative, sideEffects, cost, unknowns, file].every(
      publicationLine,
    ),
  );
  const history = branch ? origins(root, plan, branch) : undefined;
  const path = receipt(root, plan);
  const record = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(record.key, sha256(path));
  assert(
    record.tree === tree &&
      record.base === base &&
      nonEmpty(record.result.report),
  );
  if (history) assert.deepEqual(record.history, history);
  return [
    "Cause: " + cause,
    ...record.history,
    file + " " + record.result.report,
    "Alternative: " + alternative,
    "Side effects: " + sideEffects,
    "Cost: " + cost,
    "Unknowns: " + unknowns,
    "check:feedback passed " + tree,
  ].join("\n");
}

if (import.meta.main) {
  const [, , action, input] = process.argv;
  const root = process.cwd();
  if (action === "history") {
    assert(/^[\w.-]+\/[\w.-]+$/.test(input));
    const pullRequests = JSON.parse(
      execFileSync(
        "gh",
        [
          "pr",
          "list",
          "--state",
          "merged",
          "--limit",
          "100",
          "--repo",
          input,
          "--json",
          "number,title,url,closingIssuesReferences,body,reviews,mergedAt,mergeCommit",
        ],
        { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      ),
    );
    assert(Array.isArray(pullRequests));
    for (const number of process.argv.slice(4)) {
      assert(
        /^[1-9]\d*$/.test(number) && isPositiveSafeInteger(Number(number)),
      );
      if (!pullRequests.some((p) => p.number === Number(number)))
        pullRequests.push(pull(root, input, Number(number)));
    }
    const reverts = reversals(root, "HEAD").map((r) => ({
      ...r,
      pullRequests: pullRequests
        .filter(
          (p) =>
            (r.reverted && p.mergeCommit?.oid.startsWith(r.reverted)) ||
            r.body.includes("#" + p.number),
        )
        .map((p) => p.number),
    }));
    console.log(JSON.stringify({ pullRequests, reverts }));
  } else {
    assert.equal(action, "verify");
    console.log(
      JSON.stringify(
        await verify(root, JSON.parse(readFileSync(input, "utf8"))),
      ),
    );
  }
}
