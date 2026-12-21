/// <reference types="node" />
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runCli, withTempHome } from "../../_lib/tests/_cli-fixture.ts";

const script = join(import.meta.dirname, "../scripts/fetch.ts");
const url = "https://example.com/?a=1&b=2";

function fetchPage(
  home: string,
  output: string,
  code: number,
  ...flags: string[]
) {
  writeFileSync(
    join(home, "scout"),
    `#!/bin/sh
[ "$1" = fetch ] && [ "$2" = "${url}" ] && [ "$3" = --json ] || exit 64
printf '%s' "$4" >&2
printf '%s' "$OUTPUT"
exit "$CODE"
`,
    { mode: 0o755 },
  );
  return runCli(script, home, "", [url, ...flags], {
    env: { PATH: home, TMPDIR: home, OUTPUT: output, CODE: String(code) },
  });
}

test("preserves the full response and markdown across a partial result and a retry", () =>
  withTempHome((home) => {
    const markdown = "資料\n" + "x".repeat(100_100) + "\n\n| end |";
    const raw =
      JSON.stringify({ data: { markdown }, degraded_reasons: ["partial"] }) +
      "\n";
    const first = fetchPage(home, raw, 1, "--raw");
    assert.equal(first.status, 1);
    assert.equal(first.stderr, "--raw");
    const saved = JSON.parse(first.stdout);
    assert.equal(saved.partial, true);
    assert.deepEqual(saved.degraded_reasons, ["partial"]);
    const retry = fetchPage(home, '{"data":{"markdown":"retry"}}', 0, "--js");
    assert.equal(JSON.parse(retry.stdout).partial, false);
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(retry.stderr, "--js");
    assert.equal(
      readFileSync(JSON.parse(retry.stdout).markdown, "utf8"),
      "retry",
    );
    assert.equal(readFileSync(saved.json, "utf8"), raw);
    assert.equal(readFileSync(saved.markdown, "utf8"), markdown);
  }));

test("reports failed fetches and never presents malformed or blank responses as evidence", () =>
  withTempHome((home) => {
    for (const [output, status] of [
      ["", 66],
      ["invalid", 0],
      ['{"data":{}}', 0],
      ['{"data":{"markdown":" "}}', 1],
    ] as const) {
      const result = fetchPage(home, output, status);
      assert.equal(result.status, status || 65);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.trim());
    }
    assert.equal(fetchPage(home, "", 0, "--output").status, 64);
  }));
