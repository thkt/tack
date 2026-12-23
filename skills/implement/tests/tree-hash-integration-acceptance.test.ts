import assert from "node:assert/strict";
import {
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../_lib/gate_record.ts";
import {
  committed,
  commitToBase,
  continueWork,
  fakeClaude,
  fakeContinuer,
  fixture,
  git,
  headOf,
  implementAt,
  launchRecord,
  outputOf,
  prepare,
  publishable,
  SESSION_CHANGE,
  SESSION_REPLY,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

for (const firstExit of [0, 1])
  test(`a check-time edit is checked on resume before a success can authorize the edited tree: first exit ${firstExit}`, () => {
    const f = fixture();
    commitToBase(f, {
      "package.json": JSON.stringify({
        name: "target",
        private: true,
        scripts: { "check:feedback": "echo checked" },
      }),
      "package-lock.json": "{}\n",
      "watched.txt": "safe0000\n",
    });
    writeFileSync(
      join(f.logs, "editor.ts"),
      `import {appendFileSync,existsSync,readFileSync,statSync,utimesSync,writeFileSync} from "node:fs";
appendFileSync(process.env.LOGS+"/check-inputs",JSON.stringify(readFileSync("watched.txt","utf8"))+"\\n");
if (!existsSync(process.env.LOGS+"/edited")) {
const before=statSync("watched.txt"); writeFileSync("watched.txt","safe1111\\n"); utimesSync("watched.txt",before.atime,before.mtime);
writeFileSync(process.env.LOGS+"/edited","yes");
process.exit(${firstExit});
}`,
    );
    writeFileSync(
      join(f.bin, "npm"),
      `#!/bin/sh
[ "$1" = ci ] && exit 0
exec '${process.execPath}' "$LOGS/editor.ts"
`,
      { mode: 0o755 },
    );
    assert.equal(prepare(f).status, 0);
    const originalHead = headOf(f);
    fakeClaude(
      f,
      "touch -t 202601010000 watched.txt\n" + SESSION_CHANGE + SESSION_REPLY,
    );
    fakeContinuer(f, SESSION_REPLY);
    const first = implementAt(f);
    const root = worktreeOf(f),
      current = treeHash(root);
    assert.equal(readFileSync(join(root, "watched.txt"), "utf8"), "safe1111\n");
    const inputs = () =>
      readFileSync(join(f.logs, "check-inputs"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    assert.equal(inputs()[0], "safe0000\n");
    const checks = () =>
      launchRecord(root).checks as { tree: string; outcome: string }[];
    console.log(
      JSON.stringify({
        firstExit,
        first: outputOf(first),
        currentTree: current,
        inputs: inputs(),
        checks: checks(),
      }),
    );
    if (outputOf(first).ok !== true) {
      assert.equal(headOf(f), originalHead);
      for (const check of checks())
        if (check.outcome === "passed")
          assert.ok(check.tree !== current || inputs().at(-1) === "safe1111\n");
      const resumed = continueWork(f);
      if (outputOf(resumed).ok === true) {
        assert.equal(inputs().at(-1), "safe1111\n");
        assert.equal(checks().at(-1)?.tree, treeHash(root));
      } else {
        assert.equal(headOf(f), originalHead);
        for (const check of checks())
          if (check.outcome === "passed" && check.tree === current)
            assert.equal(inputs().at(-1), "safe1111\n");
      }
      console.log(
        JSON.stringify({
          first: outputOf(first),
          resumed: outputOf(resumed),
          inputs: inputs(),
          checks: checks(),
        }),
      );
    } else {
      assert.equal(inputs().at(-1), "safe1111\n");
      assert.equal(checks().at(-1)?.tree, treeHash(root));
    }
  });

for (const edit of [
  "untracked addition",
  "deletion",
  "equal size restored mtime",
] as const) {
  test(`publication rechecks reviewed content after ${edit}`, () => {
    const f = committed();
    const root = worktreeOf(f),
      path = join(root, "README.md");
    const stamp = new Date("2026-01-01T00:00:00Z");
    if (edit === "equal size restored mtime") utimesSync(path, stamp, stamp);
    const oldTree = treeHash(root),
      originalHead = headOf(f);
    if (edit === "untracked addition")
      writeFileSync(join(root, "later.txt"), "later\n");
    else if (edit === "deletion") rmSync(path);
    else {
      const before = statSync(path),
        content = readFileSync(path);
      content[0] = content[0] === 120 ? 121 : 120;
      writeFileSync(path, content);
      utimesSync(path, before.atime, before.mtime);
      assert.equal(statSync(path).size, before.size);
      assert.equal(statSync(path).mtimeMs, before.mtimeMs);
    }
    const index = git(root, "ls-files", "--stage"),
      current = treeHash(root);
    assert.notEqual(current, oldTree);
    const result = publishable(f);
    assert.notEqual(
      outputOf(result).ok,
      true,
      JSON.stringify(outputOf(result)),
    );
    assert.equal(headOf(f), originalHead);
    assert.equal(git(root, "ls-files", "--stage"), index);
    assert.equal(treeHash(root), current);
  });
}

for (const phase of ["installation", "tests"] as const) {
  for (const boundary of ["independent", "implementation", "joined"] as const) {
    test(`real integration stops successful ${phase} edits inside the ${boundary} copy`, () => {
      const f = fixture();
      commitToBase(f, {
        "package.json": JSON.stringify({ name: "copy-edit", private: true }),
        "package-lock.json": "{}\n",
        "watched.txt": "safe0000\n",
        "branch.test.ts":
          'import {test,expect} from "bun:test";test("branch content",()=>expect(2+2).toBe(4));\n',
      });
      assert.equal(prepare(f).status, 0);
      const root = worktreeOf(f);
      const runPath = join(f.logs, "copy-edit-driver.ts");
      const editorPath = join(f.logs, "copy-editor.ts");
      const active = join(f.logs, "integration-active");
      const event = join(f.logs, "copy-edit-event");
      writeFileSync(
        editorPath,
        `import {existsSync,readFileSync,writeFileSync,statSync,utimesSync} from "node:fs";
const active=${JSON.stringify(active)};
if(existsSync(active)&&process.argv[2]===${JSON.stringify(phase)}){
const copy=existsSync(".git/implementation.patch")?"joined":existsSync("independent.test.ts")?"independent":"implementation";
if(copy===${JSON.stringify(boundary)}&&!existsSync(${JSON.stringify(event)})){
const before=statSync("watched.txt");writeFileSync("watched.txt","safe1111\\n");utimesSync("watched.txt",before.atime,before.mtime);
writeFileSync(${JSON.stringify(event)},JSON.stringify({root:process.cwd(),phase:process.argv[2],content:readFileSync("watched.txt","utf8")}));
}
}`,
      );
      writeFileSync(
        join(f.bin, "npm"),
        `#!/bin/sh
if [ "$1" = ci ]; then
  '${process.execPath}' '${editorPath}' installation || exit $?
  exit 0
fi
if [ "$1" = test ]; then
  '${process.execPath}' '${editorPath}' tests || exit $?
  shift
  [ "$1" = -- ] && shift
  exec '${process.execPath}' test "$@"
fi
exit 93
`,
        { mode: 0o755 },
      );
      const scripts = join(import.meta.dirname, "../scripts");
      writeFileSync(
        runPath,
        `import assert from "node:assert/strict";
import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {join} from "node:path";
import {preparedAt,writeLaunch} from ${JSON.stringify(join(scripts, "launch-state.ts"))};
import {verify} from ${JSON.stringify(join(scripts, "verification.ts"))};
import {integrateCopy} from ${JSON.stringify(join(scripts, "integration.ts"))};
import {git,treeHash} from ${JSON.stringify(join(import.meta.dirname, "../../_lib/gate_record.ts"))};
const p=preparedAt(${JSON.stringify(root)});
p.stored.verification={base:p.launch.base,body:"copy content",issue_digest:p.launch.issue_digest};writeLaunch(p.launchPath,p.stored);
let request=0;
assert.equal(await verify(p,"copy content",async dir=>{
if(++request===1){
writeFileSync(join(dir,"independent.test.ts"),'import {test,expect} from "bun:test";test("independent content",()=>expect(1+1).toBe(2));\\n');
return {session_id:"copy-verifier",result:JSON.stringify({expected:"content assertions execute",findings:[]})};
}
return {session_id:"copy-comparator",result:JSON.stringify({reason:"independent assertion",findings:[]})};
}),null);
const before=treeHash(p.gate.root),head=git(["rev-parse","HEAD"],p.gate.root);
const index=git(["rev-parse","--path-format=absolute","--git-path","index"],p.gate.root),bytes=readFileSync(index);
writeFileSync(${JSON.stringify(active)},"yes");
let mapped=false;
const problem=await integrateCopy(p,"copy-implementer",async()=>{mapped=true;throw new Error("altered copy reached authorization");},()=>null);
assert.ok(existsSync(${JSON.stringify(event)}),"edit must actually execute: "+JSON.stringify(problem));
const event=JSON.parse(readFileSync(${JSON.stringify(event)},"utf8"));
assert.notEqual(event.root,p.gate.root);
assert.equal(event.content,"safe1111\\n");
assert.ok(problem,"successful process edit must stop integration");
assert.equal(problem.reason,"verification-technical");
assert.ok(problem.detail.endsWith(${JSON.stringify(phase === "installation" ? "Installation changed the copy." : "Tests changed the copy.")}),problem.detail);
assert.equal(mapped,false);
assert.equal(p.stored.integration,undefined);
assert.equal(treeHash(p.gate.root),before);
assert.equal(git(["rev-parse","HEAD"],p.gate.root),head);
assert.deepEqual(readFileSync(index),bytes);
assert.equal(readFileSync(join(p.gate.root,"watched.txt"),"utf8"),"safe0000\\n");
console.log(JSON.stringify({phase:${JSON.stringify(phase)},boundary:${JSON.stringify(boundary)},edit:event,stopped:true}));
`,
      );
      const { spawnSync } =
        require("node:child_process") as typeof import("node:child_process");
      const { launchEnv, assertSucceeded } =
        require("./_launch-fixture.ts") as typeof import("./_launch-fixture.ts");
      const ran = spawnSync(process.execPath, [runPath], {
        env: launchEnv(f),
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      assertSucceeded(ran);
      console.log(ran.stdout.trim());
    });
  }
}
