import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  assertSucceeded,
  commitToBase,
  fixture,
  git,
  interceptGit,
  launchEnv,
  launchRecord,
  prepare,
  reused,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

const measurementFixture = reused("tree-hash-measurement", () => {
  const f = fixture();
  const files = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [
      `tracked-${i}`,
      `${i}${"a".repeat(1024)}\n`,
    ]),
  );
  commitToBase(f, files);
  assertSucceeded(prepare(f));
  return f;
});

const scenarios: {
  change: "unchanged" | "small" | "bulk";
  driftAt?: number;
  edit?: "addition" | "deletion" | "same mtime";
}[] = [
  { change: "unchanged" },
  { change: "small" },
  { change: "bulk" },
  ...[1, 2, 3].flatMap((driftAt) =>
    (["addition", "deletion", "same mtime"] as const).map((edit) => ({
      change: "unchanged" as const,
      driftAt,
      edit,
    })),
  ),
];

for (const { change, driftAt, edit } of scenarios) {
  const title = driftAt
    ? `real integration rejects original drift ${edit} during ${driftAt === 1 ? "independent execution" : driftAt === 2 ? "joined execution" : "original application"}`
    : `real integration measures treeHash calls, cumulative time and temporary indexes: ${change}`;
  test(title, () => {
    const f = measurementFixture();
    const edits = Object.fromEntries(
      Array.from(
        { length: change === "bulk" ? 100 : change === "small" ? 1 : 0 },
        (_, i) => [`tracked-${i}`, `${i}${"b".repeat(1024)}\n`],
      ),
    );
    const untracked = Object.fromEntries(
      Array.from({ length: 100 }, (_, i) => [
        `new-${i}`,
        `${i}${"u".repeat(1024)}\n`,
      ]),
    );
    const gateDir = git(
      worktreeOf(f),
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "agent-gate",
    );
    const preload = join(f.logs, "observe.ts");
    const module = resolve(import.meta.dirname, "../../_lib/gate_record.ts");
    writeFileSync(
      preload,
      `import {mock} from "bun:test";
import {appendFileSync,lstatSync,readdirSync} from "node:fs";
import {join} from "node:path";
import * as gate from ${JSON.stringify(module)};
const original={...gate};
const bytes=path=>{const s=lstatSync(path);return s.isDirectory()?readdirSync(path).reduce((n,name)=>n+bytes(join(path,name)),0):s.size;};
mock.module(${JSON.stringify(module)},()=>({...original,treeHash(root,paths){
const start=performance.now(); const tree=original.treeHash(root,paths);
const ms=performance.now()-start;
appendFileSync(process.env.LOGS+"/hash-measurements",JSON.stringify({root,tree,ms,gateBytes:bytes(${JSON.stringify(gateDir)})})+"\\n"); return tree;
}}));`,
    );
    const applicationEditor = join(f.logs, "application-editor.ts");
    writeFileSync(
      applicationEditor,
      `import {readFileSync,rmSync,statSync,utimesSync,writeFileSync} from "node:fs";
const path=${JSON.stringify(join(worktreeOf(f), "tracked-0"))};
${edit === "addition" ? `writeFileSync(${JSON.stringify(join(worktreeOf(f), "late-addition"))},"late\\n");` : edit === "deletion" ? "rmSync(path);" : "const before=statSync(path);const bytes=readFileSync(path);bytes[0]=120;writeFileSync(path,bytes);utimesSync(path,before.atime,before.mtime);"}
writeFileSync(${JSON.stringify(join(f.logs, "application-edit-observed"))},"yes");`,
    );
    interceptGit(
      f,
      `${
        driftAt === 3
          ? `if [ "$PWD" = "${worktreeOf(f)}" ] && [ "$1" = apply ] && [ "$2" = --whitespace=nowarn ]; then
'${process.execPath}' '${applicationEditor}' || exit 92
fi`
          : ""
      }
if [ -f "$LOGS/integration-started" ]; then
  if [ "$1" = fetch ]; then echo "$PWD" >> "$LOGS/fetches"; fi
  if [ "$1" = checkout ]; then
    [ ! -e .git/checkout-marker ] && [ ! -e tracked-0 ] || exit 93
    echo "$PWD" > .git/checkout-marker
    echo "$PWD" >> "$LOGS/checkouts"
  fi
fi
if echo " $* " | grep -q " write-tree " && [ -n "$GIT_INDEX_FILE" ]; then
bytes=$(wc -c < "$GIT_INDEX_FILE") || exit 91
printf '%s\\t%s\\n' "$bytes" "$GIT_INDEX_FILE" >> "$LOGS/index-measurements"
fi`,
    );
    const driver = join(f.logs, "integrate.ts");
    writeFileSync(
      driver,
      `import assert from "node:assert/strict";
import {existsSync,readFileSync,rmSync,statSync,utimesSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {preparedAt,writeLaunch} from ${JSON.stringify(resolve(import.meta.dirname, "../scripts/launch-state.ts"))};
import {verify} from ${JSON.stringify(resolve(import.meta.dirname, "../scripts/verification.ts"))};
import {integrateCopy} from ${JSON.stringify(resolve(import.meta.dirname, "../scripts/integration.ts"))};
import {git,treeHash} from ${JSON.stringify(module)};
const p=preparedAt(${JSON.stringify(worktreeOf(f))});
p.stored.verification={base:p.launch.base,body:"fixture content",issue_digest:p.launch.issue_digest};
writeLaunch(p.launchPath,p.stored);
let requests=0;
const driftAt=${JSON.stringify(driftAt ?? 0)},edit=${JSON.stringify(edit ?? "")};
const testSource='import {test,expect} from "bun:test"; import {existsSync,readFileSync,writeFileSync,rmSync,statSync,utimesSync} from "node:fs"; test("fixture content",()=>{expect(1+1).toBe(2);'+
${JSON.stringify(driftAt ? `const marker=${JSON.stringify(join(f.logs, "integration-started"))}; const counter=${JSON.stringify(join(f.logs, "test-counter"))}; if(existsSync(marker)){const n=(existsSync(counter)?Number(readFileSync(counter,"utf8")):0)+1;writeFileSync(counter,String(n));if(n===${driftAt}){const path=${JSON.stringify(join(worktreeOf(f), "tracked-0"))};${edit === "addition" ? `writeFileSync(${JSON.stringify(join(worktreeOf(f), "late-addition"))},"late\\n");` : edit === "deletion" ? "rmSync(path);" : "const before=statSync(path);const bytes=readFileSync(path);bytes[0]=120;writeFileSync(path,bytes);utimesSync(path,before.atime,before.mtime);"} }}` : "")}+'});\\n';
assert.equal(await verify(p,"fixture content",async dir=>{
requests++;
if(requests===1) {
writeFileSync(join(dir,"independent.test.ts"),testSource);
return {session_id:"measurement-verifier",result:JSON.stringify({expected:"fixture executes",findings:[]})};
}
return {session_id:"measurement-comparator",result:JSON.stringify({reason:"fixture assertion",findings:[]})};
}),null);
for(const [name,content] of Object.entries(${JSON.stringify({ ...untracked, ...edits })}))writeFileSync(join(p.gate.root,name),content);
if(edit==="same mtime"){const stamp=new Date("2026-01-01T00:00:00Z");utimesSync(join(p.gate.root,"tracked-0"),stamp,stamp);}
const beforeTree=driftAt?treeHash(p.gate.root):null;
const indexPath=git(["rev-parse","--path-format=absolute","--git-path","index"],p.gate.root);
const beforeIndex=readFileSync(indexPath);
writeFileSync(${JSON.stringify(join(f.logs, "integration-started"))},"yes");
const problem=await integrateCopy(p,"measurement-implementer",async()=>({session_id:"measurement-mapper",result:JSON.stringify({effective:true,evidence:"fixture content assertion executed",targets:[{path:"independent.test.ts",name:"fixture content",clause:"fixture content",input:"1+1",expected:"2"}],findings:[]})}),()=>null);
if(driftAt){assert.ok(problem);if(driftAt<3)assert.equal(existsSync(join(p.gate.root,"independent.test.ts")),false);assert.equal(p.stored.integration,undefined);if(driftAt===3)assert.equal(existsSync(${JSON.stringify(join(f.logs, "application-edit-observed"))}),true);else assert.ok(Number(readFileSync(${JSON.stringify(join(f.logs, "test-counter"))},"utf8"))>=driftAt);assert.equal(git(["rev-parse","HEAD"],p.gate.root),p.launch.base);assert.deepEqual(readFileSync(indexPath),beforeIndex);assert.notEqual(treeHash(p.gate.root),beforeTree);if(edit==="addition")assert.equal(readFileSync(join(p.gate.root,"late-addition"),"utf8"),"late\\n");if(edit==="deletion")assert.equal(existsSync(join(p.gate.root,"tracked-0")),false);if(edit==="same mtime"){assert.equal(readFileSync(join(p.gate.root,"tracked-0"))[0],120);assert.equal(statSync(join(p.gate.root,"tracked-0")).mtimeMs,new Date("2026-01-01T00:00:00Z").getTime());}}
else assert.equal(problem,null);
console.log(JSON.stringify({ok:true}));`,
    );
    const result = spawnSync(process.execPath, ["--preload", preload, driver], {
      env: launchEnv(f),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    assertSucceeded(result);
    const locations = (name: string) =>
      readFileSync(join(f.logs, name), "utf8").trimEnd().split("\n");
    const seeds = locations("fetches");
    assert.equal(seeds.length, 1);
    assert.equal(existsSync(seeds[0]), false);
    const copies = locations("checkouts");
    assert.equal(new Set(copies).size, 3);
    for (const dir of copies) {
      assert.equal(
        readFileSync(join(dir, ".git", "checkout-marker"), "utf8"),
        dir + "\n",
      );
      assert.equal(
        existsSync(join(dir, ".git", "objects", "info", "alternates")),
        false,
      );
    }
    if (driftAt) {
      assert.equal(launchRecord(worktreeOf(f)).integration, undefined);
      return;
    }
    const receipt = launchRecord(worktreeOf(f)).integration as {
      passed: boolean;
      dir: string;
      files: { path: string }[];
    };
    assert.equal(receipt.passed, true);
    assert.ok(
      receipt.files.some((item) => item.path === "independent.test.ts"),
    );
    const hashLog = join(f.logs, "hash-measurements");
    const hashes = (
      existsSync(hashLog)
        ? readFileSync(hashLog, "utf8").trim().split("\n")
        : []
    ).map(
      (line) =>
        JSON.parse(line) as {
          root: string;
          tree: string;
          ms: number;
          gateBytes: number;
        },
    );
    const indexLog = join(f.logs, "index-measurements");
    const indexes = (
      existsSync(indexLog)
        ? readFileSync(indexLog, "utf8").trim().split("\n")
        : []
    ).map((line) => {
      const [bytes, path] = line.split("\t");
      return { bytes: Number(bytes), path: path! };
    });
    assert.ok(
      hashes.every(
        (item) => /^[0-9a-f]{40,64}$/.test(item.tree) && item.ms >= 0,
      ),
    );
    assert.ok(indexes.length > 0 && indexes.every((item) => item.bytes > 0));
    const retainedIndexBytes = [
      ...new Set(indexes.map((item) => item.path)),
    ].reduce((n, path) => n + (existsSync(path) ? statSync(path).size : 0), 0);
    const { independentDir, branchDir } = JSON.parse(
      readFileSync(join(receipt.dir, ".git", "original.json"), "utf8"),
    );
    assert.equal(hashes.filter((h) => h.root === independentDir).length, 2);
    assert.equal(hashes.filter((h) => h.root === branchDir).length, 1);
    const joined = hashes.filter((h) => h.root === receipt.dir);
    const row = {
      change,
      calls: hashes.length,
      cumulativeMs: hashes.reduce((n, h) => n + h.ms, 0),
      temporaryIndexSamples: indexes.length,
      cumulativeIndexBytes: indexes.reduce((n, h) => n + h.bytes, 0),
      maxIndexBytes: Math.max(0, ...indexes.map((h) => h.bytes)),
      retainedIndexBytes,
      sampledMaxGateBytes: Math.max(0, ...hashes.map((h) => h.gateBytes)),
      lastSampleGateBytes: hashes.at(-1)?.gateBytes,
      joinedCalls: joined.length,
      joinedMs: joined.reduce((n, h) => n + h.ms, 0),
    };
    assert.ok(
      hashes.some((h) => h.root === worktreeOf(f)) && joined.length > 0,
      JSON.stringify(row),
    );
    assert.ok(Number.isFinite(row.cumulativeMs) && row.cumulativeMs >= 0);
    assert.ok(Number.isFinite(row.joinedMs) && row.joinedMs >= 0);
    console.log(JSON.stringify(row));
    console.log(JSON.stringify({ observationCompleteness: row }));
  });
}

test("integration measurement covers all input sizes", () => {
  const inputs = scenarios.filter((s) => !s.driftAt).map((s) => s.change);
  assert.deepEqual(inputs.toSorted(), ["bulk", "small", "unchanged"]);
});
