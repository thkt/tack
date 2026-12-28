import assert from "node:assert/strict";
import {
  existsSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../scripts/launch-state.ts";
import {
  comparisonCopies,
  joinTests,
  verify,
} from "../../scripts/verification/verify.ts";
import {
  assertSucceeded,
  checkedPackage,
  interceptGit,
  logLines,
  launchPathOf,
  IMPLEMENTED,
  prepareVerification,
  assertStopped,
  commitToBase,
  fakeRounds,
  fakeGh,
  fixture,
  git,
  ISSUE_REPLY,
  replayFixture,
  implementAt,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

test("verification fetches the base once and isolates each checkout and its Git metadata", () => {
  const f = fixture();
  symlinkSync("base.txt", join(f.repo, "link"));
  git(f.repo, "add", "link");
  git(f.repo, "commit", "-qm", "relative link");
  const base = git(f.repo, "rev-parse", "HEAD");
  const source = join(f.root, "source-link");
  symlinkSync(f.repo, source);
  using copies = comparisonCopies({ root: source, dir: f.root }, base);
  const firstCopy = copies.checkout();
  assert.ok("dir" in firstCopy);
  const { dir: first } = firstCopy;
  unlinkSync(source);
  writeFileSync(join(first, "extra"), "private");
  writeFileSync(join(first, "base.txt"), "modified");
  writeFileSync(join(first, ".git", "index"), "damaged");
  git(first, "remote", "add", "private", f.repo);
  const secondCopy = copies.checkout();
  assert.ok("dir" in secondCopy);
  const { dir: second } = secondCopy;
  assert.notEqual(first, second);
  assert.equal(
    git(second, "rev-parse", "HEAD", "HEAD^{tree}"),
    `${base}\n${secondCopy.tree}`,
  );
  assert.equal(git(second, "status", "--porcelain"), "");
  assert.equal(git(second, "remote"), "");
  assert.equal(readlinkSync(join(second, "link")), "base.txt");
  assert.equal(readFileSync(join(second, "link"), "utf8"), "base\n");
  assert.ok(!existsSync(join(second, "extra")));
});

test("implementation fetches one base for verification and integration but installs in each private checkout", () => {
  const f = fixture();
  const files = checkedPackage("exit 0");
  const manifest = JSON.parse(files["package.json"]);
  delete manifest.scripts;
  commitToBase(f, {
    ...files,
    "package.json": JSON.stringify(manifest),
    "control/index.js": "module.exports=42;",
    ".gitignore": "node_modules/\n",
  });
  fakeGh(f, ISSUE_REPLY);
  prepareVerification(f);
  fakeRounds(f, { implement: [IMPLEMENTED] });
  interceptGit(
    f,
    `if [ "$1" = fetch ]; then case "$PWD" in */tack-integration-*) echo "$PWD" >> "$LOGS/seeds";; esac; fi
 if [ "$1" = checkout ]; then echo "$PWD" >> "$LOGS/checkouts"; fi`,
  );
  writeFileSync(
    join(f.bin, "bun"),
    `#!/bin/sh
 if [ "$1" = install ]; then
  case "$PWD" in */verification-*)
    echo "$PWD $*" >> "$LOGS/installs"
    '${process.execPath}' "$@" || exit $?
    ln node_modules/control/index.js "$LOGS/\${PWD##*/}-dep"
    exit $?;;
  esac
 fi
 exec '${process.execPath}' "$@"
 `,
    { mode: 0o755 },
  );
  assertSucceeded(implementAt(f));
  const gate = dirname(launchPathOf(f));
  const copies = readdirSync(gate)
    .filter((name) => name.startsWith("verification-"))
    .map((name) => join(gate, name));
  const seeds = logLines(f, "seeds");
  assert.equal(seeds.length, 1);
  assert.deepEqual(logLines(f, "checkouts"), seeds);
  assert.equal(existsSync(seeds[0]), false);
  const installs = logLines(f, "installs");
  assert.ok(copies.length > 0);
  assert.equal(installs.length, copies.length);
  const inodes = new Set<number>();
  for (const dir of copies) {
    const install = installs.find((line) => line.startsWith(dir + " "));
    assert.ok(
      install?.includes("--prefer-offline") &&
        install.includes("--frozen-lockfile") &&
        install.includes("--ignore-scripts"),
    );
    const dep = join(f.logs, basename(dir) + "-dep");
    assert.equal(readFileSync(dep, "utf8"), "module.exports=42;");
    inodes.add(statSync(dep).ino);
    assert.ok(!existsSync(join(dir, "node_modules")));
    assert.equal(
      readFileSync(join(dir, "control", "index.js"), "utf8"),
      "module.exports=42;",
    );
  }
  assert.equal(inodes.size, copies.length);
  assert.ok(
    existsSync(join(worktreeOf(f), "node_modules", "control", "index.js")),
  );
});

const agreement =
  "同じ合意が連続する期間内で同じ行の新しい反例を3巡数えると停止する。比較元失敗と実行不能は別集計し、成功は除く。初めて検証済みかつ修正可能になった時点で初出巡に計上する。";
const summary = "連続する3巡に反例があると停止する。";
const file = "settling.test.ts";
const source = (stop: boolean) => `import assert from "node:assert/strict";
import { stops } from "./settling";
assert.equal(stops(["fails", "fails", "passes", "fails"]), ${stop});
`;

const interruptedDraft = (body: string) => {
  const f = fixture();
  commitToBase(f, {
    "settling.ts":
      'export const stops = (rounds: string[]) => rounds.filter(r => r === "fails").length >= 3;\n',
  });
  fakeGh(f, { ...ISSUE_REPLY, body });
  prepareVerification(f);
  fakeRounds(f, { verify: [{ exit: 1 }] });
  assertStopped(implementAt(f, {}, { TMPDIR: f.root }), "verification-failed");
  assert.deepEqual(
    readdirSync(f.root).filter((name) => name.startsWith("tack-integration-")),
    [],
  );
  return f;
};

const agreedBody = "## 範囲\n\n- " + agreement;
const replayDraft = replayFixture(() => interruptedDraft(agreedBody));

const setup = (rule?: string) => {
  const body = rule === undefined ? agreedBody : "## 範囲\n\n- " + rule;
  const root = worktreeOf(
    rule === undefined ? replayDraft() : interruptedDraft(body),
  );
  const state = () => {
    const prepared = preparedAt(root);
    assert.ok(prepared);
    return prepared;
  };
  return { body, root, state };
};

const interrupt = async (stop: boolean) => {
  const context = setup();
  const { body, root, state } = context;
  const prepared = state();
  let checkout = "";
  const requests: { cwd: string; prompt: string }[] = [];
  const problem = await verify(prepared, body, async (cwd, prompt) => {
    requests.push({ cwd, prompt });
    if (requests.length > 1) return "comparison interrupted";
    checkout = cwd;
    assert.notEqual(cwd, root);
    assert.equal(git(cwd, "rev-parse", "HEAD"), prepared.launch.base);
    assert.ok(prompt.includes(JSON.stringify(body)));
    writeFileSync(join(cwd, file), source(stop));
    return {
      session_id: "author",
      result: JSON.stringify({ expected: summary }),
    };
  });
  assert.ok(problem);
  assert.equal(requests.length, 2);
  assert.equal(existsSync(join(root, file)), false);
  assert.equal(readFileSync(join(checkout, file), "utf8"), source(stop));
  return { ...context, checkout, comparison: requests[1]! };
};

for (const stop of [true, false]) {
  test(`comparison can inspect the actual assertion (stop=${stop}) despite identical incomplete summaries`, async () => {
    const {
      comparison: { cwd, prompt },
      checkout,
      body,
    } = await interrupt(stop);
    assert.ok(prompt.includes(JSON.stringify(body)) || prompt.includes(body));
    const path = join(cwd, file);
    const accessible =
      existsSync(path) && readFileSync(path, "utf8") === source(stop);
    const assertion = source(stop).trim().split("\n").at(-1)!;
    assert.ok(
      accessible ||
        prompt.includes(checkout) ||
        prompt.includes(assertion) ||
        prompt.includes(JSON.stringify(assertion).slice(1, -1)),
      "The comparison needs the independent evidence even when the summary is identical",
    );
  });
}

test("resuming an interrupted comparison keeps completed verification and blocks an unresolved join", async () => {
  const { state, body, checkout, root } = await interrupt(true);
  const requests: string[] = [];
  const problem = await verify(state(), body, async (cwd, prompt) => {
    requests.push(cwd + prompt);
    return "comparison interrupted again";
  });
  assert.ok(problem);
  assert.equal(requests.length, 1);
  assert.ok(
    requests[0]!.includes(checkout) ||
      requests[0]!.includes("assert.equal(stops("),
  );
  assert.ok("reason" in joinTests(state(), "implementation"));
  assert.equal(existsSync(join(root, file)), false);
  assert.equal(readFileSync(join(checkout, file), "utf8"), source(true));
});

for (const [rule, example] of [
  [
    "反例のない巡を挟む場合は未決定。",
    "第1・2・4巡だけ反例なら停止と続行に分かれる",
  ],
  ["入力7を受理する。同順位で入力7を拒否する。", "入力7で受理と拒否に分かれる"],
  [
    "V1 成功した証明への require の扱いは未決定。",
    "成功時に require を保存するか拒否するか",
  ],
  [
    "V9 同じ違反が続く場合の require 後の waive は未決定。",
    "同じ違反の waive を保存するか拒否するか",
  ],
] as const) {
  test(`pre-test doubt reaches independent assessment before disposition: ${example}`, async () => {
    const { state, body, root } = setup(
      "比較元失敗が3巡続けば停止する。\n- " + rule,
    );
    const requests: string[] = [];
    const problem = await verify(state(), body, async (cwd, prompt) => {
      requests.push(prompt);
      if (requests.length > 1) return "assessment interrupted";
      writeFileSync(join(cwd, file), source(true).replace(' "passes",', ""));
      return {
        session_id: "author",
        result: JSON.stringify({ conflict: rule + example }),
      };
    });
    assert.ok(problem);
    assert.ok(
      requests
        .slice(1)
        .some((prompt) => prompt.includes(example) && prompt.includes(rule)),
    );
    assert.ok("reason" in joinTests(state(), "implementation"));
    assert.equal(existsSync(join(root, file)), false);
  });
}

test("an interrupted assessment retains independent evidence without overwriting a competing edit", async () => {
  const { root, state, checkout } = await interrupt(true);
  writeFileSync(join(root, file), source(false));
  assert.ok("reason" in joinTests(state(), "implementation"));
  assert.equal(readFileSync(join(root, file), "utf8"), source(false));
  assert.equal(readFileSync(join(checkout, file), "utf8"), source(true));
});
