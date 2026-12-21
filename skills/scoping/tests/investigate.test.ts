/// <reference types="node" />
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import {
  commitToBase,
  fakeGh,
  fixture,
  git,
  ISSUE_REPLY,
  launchEnv,
  REPO_REPLY,
  useLaunchFixture,
} from "../../implement/tests/_launch-fixture.ts";

useLaunchFixture();

const cli = join(import.meta.dirname, "../scripts/verify-issue.ts");

test("scoping fetches the default branch without requiring PR permissions", () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY, { ...REPO_REPLY, viewerPermission: "READ" });
  commitToBase(f, {
    "bun.lock": "",
    "package.json": JSON.stringify({
      scripts: { "check:feedback": "bun test" },
    }),
  });
  const result = JSON.parse(
    execFileSync(process.execPath, [cli, "--check"], {
      cwd: f.repo,
      env: launchEnv(f),
      encoding: "utf8",
    }),
  );
  assert.equal(result.base, git(f.origin, "rev-parse", "main"));
  assert.deepEqual(result.command, ["bun", "run", "check:feedback"]);
});

test("trace finds the introduction, files added together, linked PRs and literal references", () => {
  const f = fixture();
  const pulls = [
    {
      number: 23,
      html_url: "https://github.com/owner/repo/pull/23",
      body: "Closes #21",
    },
  ];
  fakeGh(
    f,
    { ...ISSUE_REPLY, closingIssuesReferences: [{ number: 21 }] },
    REPO_REPLY,
    { pulls: JSON.stringify(pulls) },
  );
  for (const name of ["old file.ts", "peer.ts"])
    writeFileSync(join(f.repo, name), "content");
  git(f.repo, "add", ".");
  git(f.repo, "commit", "-qm", "initial pair");
  const commit = git(f.repo, "rev-parse", "HEAD");
  git(f.repo, "mv", "old file.ts", "new file.ts");
  git(f.repo, "commit", "-qm", "rename");
  writeFileSync(join(f.repo, "README.md"), "a.b\naxb\n");
  const trace = (term: string) =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "--trace", "new file.ts", term], {
        cwd: f.repo,
        env: launchEnv(f),
        encoding: "utf8",
      }),
    );
  const found = trace("a.b");
  assert.equal(found.commit, commit);
  assert.deepEqual(found.added, ["old file.ts", "peer.ts"]);
  assert.deepEqual(found.references, ["README.md:1:a.b"]);
  assert.equal(found.pulls[0].body, "Closes #21");
  assert.deepEqual(found.pulls[0].issues, [{ number: 21 }]);
  const absent = trace("absent");
  assert.deepEqual(absent.references, []);
  assert.equal(absent.gap, undefined);
  git(f.repo, "rm", "-q", "new file.ts");
  const removed = trace("absent");
  assert.match(removed.gap, /known match/);
  assert.deepEqual(removed.pulls, found.pulls);
  fakeGh(f, ISSUE_REPLY, REPO_REPLY, { pulls: "malformed" });
  const incomplete = trace("absent");
  assert.match(incomplete.gap, /known match/);
  assert.match(incomplete.gap, /SyntaxError/);
});

test("package inspection separates installed and registry versions without installation", () => {
  const f = fixture();
  const metadata = {
    name: "@example/form",
    version: "2.0.0",
    license: "MIT",
    time: { "2.0.0": "2026-01-01" },
  };
  writeFileSync(
    join(f.bin, "npm"),
    `#!/bin/sh
[ "$1" = view ] || exit 1
echo '${JSON.stringify(metadata)}'
`,
    { mode: 0o755 },
  );
  const inspect = () =>
    JSON.parse(
      execFileSync(process.execPath, [cli, "--package", metadata.name], {
        cwd: f.repo,
        env: launchEnv(f),
        encoding: "utf8",
      }),
    );
  assert.equal(inspect().installed, null);
  const dir = join(f.repo, "node_modules", metadata.name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: metadata.name, version: "1.0.0" }),
  );
  assert.deepEqual(inspect(), {
    name: metadata.name,
    installed: "1.0.0",
    latest: "2.0.0",
    license: "MIT",
    released: "2026-01-01",
  });
});
