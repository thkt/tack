import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { readBlobs } from "../git-blobs.ts";
import { withTempRepo } from "./fixtures/repository.ts";

test("Git batch preserves large multibyte blobs, embedded NULs and empty files", () =>
  withTempRepo((root) => {
    const blobs = new Map(
      ["あ".repeat(1024 * 1024) + "\0end", "", "last"].map(
        (text) =>
          [
            execFileSync("git", ["hash-object", "-w", "--stdin"], {
              cwd: root,
              input: text,
              encoding: "utf8",
            }).trim(),
            text,
          ] as const,
      ),
    );
    assert.deepEqual(readBlobs(root, new Set(blobs.keys())), blobs);
  }));

test("Git batch rejects failed, incomplete, mismatched and surplus records", () =>
  withTempRepo((root) => {
    writeFileSync(join(root, "git"), "#!/bin/sh\ncat response\n", {
      mode: 0o755,
    });
    const script = `
import {readBlobs} from ${JSON.stringify(join(import.meta.dirname, "../git-blobs.ts"))};
import {writeFileSync} from "node:fs";
import assert from "node:assert/strict";
const ids = new Set(["a","b","c"]);
const [a,b,c] = [...ids].map(id => id+" blob 1\\0"+id+"\\0");
assert.throws(() => readBlobs(".",ids), /Cannot read Git blobs/);
for (const broken of ["a missing\\0", "a blob", b+a+c, b+c, a+c, a+b, a+b+c.slice(0,-2), a+b+c.slice(0,-1), a+b+c+"extra"]) {
  writeFileSync("response", broken);
  assert.throws(() => readBlobs(".",ids), /Invalid Git blob batch/);
}
writeFileSync("response", a+b+c);
assert.deepEqual([...readBlobs(".",ids).values()],[...ids]);
`;
    execFileSync(process.execPath, ["-e", script], {
      cwd: root,
      env: { ...process.env, PATH: root + ":" + process.env.PATH },
      stdio: "pipe",
    });
  }));
