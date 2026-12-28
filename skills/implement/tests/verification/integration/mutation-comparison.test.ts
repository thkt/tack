import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { treeHash } from "../../../../_lib/gate_record.ts";
import {
  createTempDir,
  removeTempDir,
} from "../../../../_lib/sweep-temp-dirs.ts";
import { compareTests } from "../../../scripts/verification/mutation-comparison.ts";

test(
  "joined tests retain shared detections and each side's unique boundary",
  { timeout: 60000 },
  async () => {
    const root = createTempDir("joined-fixture-");
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
      git("init", "-q");
      for (const file of ["package.json", "bun.lock", ".gitignore"])
        copyFileSync(
          join(import.meta.dirname, "../../../../..", file),
          join(root, file),
        );
      const write = (name: string, text: string) =>
        writeFileSync(join(root, name), text);
      write(
        ".rein.json",
        JSON.stringify({ runner: "bun", testGlobs: ["*.test.ts"] }),
      );
      git("add", ".");
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "-qm",
        "base",
      );
      const source = "export const positive = (n: number) => n > 0;\n";
      write("value.ts", source);
      const check = (n: number) =>
        `import { test, expect } from "bun:test"; import { positive } from "./value"; test("check", () => expect(positive(${n})).toBe(${n > 0}));`;
      write("boundary.test.ts", check(0));
      write("positive.test.ts", check(1));
      write("other.test.ts", 'throw new Error(`from "./value"`)');
      const compare = () =>
        compareTests(root, "HEAD", treeHash(root), ["boundary.test.ts"]);
      const tree = treeHash(root);
      assert.ok(tree);
      const result: Awaited<ReturnType<typeof compareTests>> = JSON.parse(
        execFileSync(
          process.execPath,
          [
            join(
              import.meta.dirname,
              "../../../scripts/verification/mutation-comparison.ts",
            ),
            git("rev-parse", "HEAD"),
            tree,
            "boundary.test.ts",
          ],
          { cwd: root, encoding: "utf8" },
        ),
      );
      assert.equal(result.tree, tree);
      assert.ok(result.comparisons, JSON.stringify(result));
      assert.equal(result.comparisons.length, 1);
      assert.ok("mutations" in result.comparisons[0]);
      const rows = result.comparisons[0].mutations;
      assert.ok(rows, JSON.stringify(result));
      const verdicts = (replacement: string) => {
        const row = rows.find((item) => item.replacement === replacement);
        assert.ok(row);
        return [
          row.independent?.verdict,
          row.implementation?.verdict,
          row.combined?.verdict,
        ];
      };
      assert.deepEqual(verdicts("n >= 0"), ["killed", "survived", "killed"]);
      assert.deepEqual(verdicts("false"), ["survived", "killed", "killed"]);
      assert.deepEqual(verdicts("n <= 0"), ["killed", "killed", "killed"]);
      assert.equal(treeHash(root), result.tree);
      assert.equal(readFileSync(join(root, "value.ts"), "utf8"), source);
      write("value.ts", source.replace("> 0", ">= 0"));
      assert.match(
        String((await compare()).comparisons?.[0].skipped),
        /壊す前/,
      );
      write("value.ts", source);
      write(
        ".rein.json",
        JSON.stringify({
          runner: "bun",
          testGlobs: ["*.test.ts"],
          prepare: ["bun", "drift.ts"],
        }),
      );
      write(
        "drift.ts",
        'import { appendFileSync } from "node:fs"; appendFileSync("value.ts", " ");',
      );
      assert.match(
        String((await compare()).comparisons?.[0].skipped),
        /different implementation|Implementation changed/,
      );
      assert.equal(readFileSync(join(root, "value.ts"), "utf8"), source);
    } finally {
      removeTempDir(root);
    }
  },
);
