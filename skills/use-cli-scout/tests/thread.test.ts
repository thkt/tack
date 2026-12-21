/// <reference types="node" />
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { runCli, withTempHome } from "../../_lib/tests/_cli-fixture.ts";

const script = join(import.meta.dirname, "../scripts/thread.ts");
const select = (target: string, input: string) =>
  withTempHome((home) => runCli(script, home, input, [target]));
const id = "1901234567890123457";
const url = `https://x.com/alice/status/${id}`;
const thread = `- {id: "1901234567890123456", author: "@bob", text: "unrelated"}
- {id: "2", author: "@alice", text: "before", time: "2020"}
- {id: "${id}", author: "@alice", url: "${url}", text: "requested"}
- {id: "4", author: "@bob", text: "reply"}
- {id: "5", author: "@alice", text: "after https://t.co/x", time: "2026"}
`;

test("selects the requested author across replies and gaps, preserving order and metadata", () => {
  for (const target of [
    id,
    url + "?s=20",
    `https://x.com/i/web/status/${id}`,
    `https://mobile.twitter.com/a/statuses/${id}/photo/1`,
    url,
  ]) {
    const input =
      target === url ? thread.replace(`id: "${id}"`, "id: null") : thread;
    const result = select(target, input);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [
      { id: "2", author: "@alice", text: "before", time: "2020" },
      {
        id: target === url ? null : id,
        author: "@alice",
        url,
        text: "requested",
      },
      { id: "5", author: "@alice", text: "after https://t.co/x", time: "2026" },
    ]);
  }
});

test("never substitutes another author for a missing or unreadable post", () => {
  for (const [input, target] of [
    ["", id],
    ["[", id],
    [thread, ""],
    [thread, "42"],
    [thread, "https://example.org/status/2"],
    ['- id: "42"', "42"],
    [
      '- id: "42"\n  author: "@unknown"\n  url: "https://x.com/i/web/status/42"',
      "42",
    ],
  ]) {
    const result = select(target, input);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /^Cannot select post/);
  }
});
