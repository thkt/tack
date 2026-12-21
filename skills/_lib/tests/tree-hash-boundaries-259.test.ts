/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import test from "node:test";
import { git, treeHash } from "../gate_record.ts";
import { withTempRepo } from "./_git-repo.ts";

for (const stage of ["add", "update-index", "write-tree"]) {
  for (const fault of [
    "rename",
    "filename",
    ...(stage === "write-tree" ? ["intent", "namelen", "order"] : []),
  ]) {
    test(
      `259 rejects ${fault} of the private index at ${stage}`,
      { timeout: 60_000 },
      () =>
        withTempRepo((root) => {
          writeFileSync(join(root, "sample"), "safe0000");
          writeFileSync(join(root, "ignored"), "tracked");
          assert.equal(git(["add", "."], root), "");
          writeFileSync(join(root, ".gitignore"), "ignored\n");
          const index = readFileSync(join(root, ".git", "index"));
          const shim = join(root, ".git", "fault259");
          mkdirSync(shim);
          const realGit = spawnSync("/bin/sh", ["-c", "command -v git"], {
            encoding: "utf8",
          }).stdout.trim();
          const worker = join(shim, "worker.ts");
          writeFileSync(
            worker,
            `
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const args=process.argv.slice(2);
const operation=args.find(arg=>["add","update-index","write-tree"].includes(arg));
const mutate=()=>{
 const path=process.env.GIT_INDEX_FILE;
 if (${JSON.stringify(fault)}==='rename') renameSync(path,path+'.away');
 else {const bytes=readFileSync(path);
 if (${JSON.stringify(fault)}==='order') {let offset=12;const entries=[];for(let i=0;i<bytes.readUInt32BE(8);i++){const start=offset;const nul=bytes.indexOf(0,start+62);offset=start+Math.ceil((nul+1-start)/8)*8;entries.push(bytes.subarray(start,offset));}const last=entries.length-1;[entries[last-1],entries[last]]=[entries[last],entries[last-1]];writeFileSync(path,Buffer.concat([bytes.subarray(0,12),...entries,bytes.subarray(offset)]));return;}
 const at=bytes.indexOf(Buffer.from('sample'));if(at<0)throw Error('missing sample');
 if (${JSON.stringify(fault)}==='intent') bytes.writeUInt16BE(bytes.readUInt16BE(at-2)|0x2000,at-2);
 else if (${JSON.stringify(fault)}==='namelen') bytes.writeUInt16BE((bytes.readUInt16BE(at-2)&0xf000)|7,at-2);else bytes[at]=116;writeFileSync(path,bytes);}
};
if(operation===${JSON.stringify(stage)} && operation!=='add') mutate();
const result=spawnSync(${JSON.stringify(realGit)},args,{stdio:'inherit',env:process.env});
if (${JSON.stringify(fault)}==='intent' && operation==='add' && result.status===0) {const prepared=spawnSync(${JSON.stringify(realGit)},['update-index','--skip-worktree','sample'],{stdio:'inherit',env:process.env});if(prepared.status!==0)process.exit(1);}
if(operation===${JSON.stringify(stage)} && operation==='add' && result.status===0) mutate();
process.exit(result.status??1);
`,
          );
          const quote = (value: string) =>
            "'" + value.replaceAll("'", "'\\''") + "'";
          writeFileSync(
            join(shim, "git"),
            `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(worker)} "$@"\n`,
            { mode: 0o755 },
          );
          const module = process.env.TACK259_LEGACY
            ? "../benchmarks/legacy-tree-hash-259.ts"
            : "../gate_record.ts";
          const source = `import * as module from ${JSON.stringify(resolve(import.meta.dirname, module))}; const hash=module.treeHash??module.legacyTreeHash; console.log(JSON.stringify(hash(process.argv[1])));`;
          const result = spawnSync(process.execPath, ["-e", source, root], {
            encoding: "utf8",
            env: { ...process.env, PATH: shim + ":" + process.env.PATH },
          });
          assert.equal(result.status, 0, result.stderr);
          assert.equal(JSON.parse(result.stdout), null);
          assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
          assert.equal(readFileSync(join(root, "sample"), "utf8"), "safe0000");
          assert.ok(treeHash(root));
        }),
    );
  }
}

for (const format of ["sha1", "sha256"]) {
  test(`259 validates ${format} indexes without rewriting the user index`, () =>
    withTempRepo((parent) => {
      const root = join(parent, "repository");
      mkdirSync(root);
      assert.equal(git(["init", "-q", "--object-format=" + format], root), "");
      assert.equal(git(["config", "index.version", "4"], root), "");
      assert.equal(git(["config", "index.skipHash", "true"], root), "");
      writeFileSync(join(root, "sample"), "content");
      assert.equal(git(["add", "."], root), "");
      const expected = git(["write-tree"], root);
      const before = readFileSync(join(root, ".git", "index"));
      assert.equal(treeHash(root), expected);
      assert.deepEqual(readFileSync(join(root, ".git", "index")), before);
    }));
}

test("259 distinguishes a legitimate empty repository from a disappeared private index", () =>
  withTempRepo((root) => {
    const expected = git(
      ["hash-object", "-t", "tree", "--stdin"],
      root,
      process.env,
      "",
    );
    assert.ok(expected);
    assert.equal(existsSync(join(root, ".git", "index")), false);
    assert.equal(treeHash(root), expected);
    assert.equal(existsSync(join(root, ".git", "index")), false);
  }));

for (const setting of ["index.skipHash", "core.splitIndex"]) {
  test(`Git alias inherits ${setting} without changing the private index format`, () =>
    withTempRepo((root) => {
      writeFileSync(join(root, "sample"), "staged");
      assert.equal(git(["add", "sample"], root), "");
      writeFileSync(join(root, "sample"), "edited");
      writeFileSync(join(root, ".gitignore"), "sample\n");
      const index = readFileSync(join(root, ".git", "index"));
      const config = readFileSync(join(root, ".git", "config"));
      const source = join(root, ".git", "alias.ts");
      writeFileSync(
        source,
        `import {treeHash, git} from ${JSON.stringify(resolve(import.meta.dirname, "../gate_record.ts"))};
import {legacyTreeHash} from ${JSON.stringify(resolve(import.meta.dirname, "../benchmarks/legacy-tree-hash-259.ts"))};
const root = process.cwd();
console.log(JSON.stringify([git(["config","--get",${JSON.stringify(setting)}],root), legacyTreeHash(root), treeHash(root)]));`,
      );
      const result = git(
        [
          "-c",
          setting + "=true",
          "-c",
          "alias.test-hash=!bun .git/alias.ts",
          "test-hash",
        ],
        root,
      );
      assert.ok(result);
      const [inherited, legacy, current] = JSON.parse(result);
      assert.equal(inherited, "true");
      assert.ok(legacy);
      assert.equal(current, legacy);
      assert.deepEqual(readFileSync(join(root, ".git", "index")), index);
      assert.deepEqual(readFileSync(join(root, ".git", "config")), config);
    }));
}
