/// <reference types="node" />
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { runCli, withTempHome } from "../../_lib/tests/_cli-fixture.ts";

const script = join(import.meta.dirname, "../scripts/verify-issue.ts");

test("issue readback checks the repository, URL, title and exact draft through gh issue view", () => {
  withTempHome((home) => {
    const url = "https://github.com/owner/repo/issues/12";
    const title = "[Docs] 日本語の題";
    const body = "First line\n\n本文\n";
    const file = join(home, "issue body.md");
    writeFileSync(file, body);
    writeFileSync(join(home, "gh"), `#!/bin/sh
[ "$#" = 5 ] && [ "$1" = issue ] && [ "$2" = view ] && [ "$3" = "$ISSUE_URL" ] && [ "$4" = --json ] && [ "$5" = url,title,body,state ] || exit 2
printf '%s' "$REPLY"
exit "$GH_STATUS"
`, { mode: 0o755 });
    const issue = { url, title, body, state: "CLOSED" };
    const run = (reply: typeof issue, repository = "owner/repo", status = "0") =>
      runCli(script, home, "", [repository, url, title, file], {
        env: { PATH: home, ISSUE_URL: url, REPLY: JSON.stringify(reply), GH_STATUS: status },
      });
    for (const state of ["OPEN", "CLOSED"]) {
      const result = run({ ...issue, state });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), { url, state });
    }
    for (const failure of [
      run(issue, "owner/other"),
      run({ ...issue, state: "UNKNOWN" }),
      run({ ...issue, url: url.replace("/12", "/21") }),
      run({ ...issue, title: "Other" }),
      run({ ...issue, body: body.trimEnd() }),
      run(issue, "owner/repo", "1"),
    ]) {
      assert.notEqual(failure.status, 0);
      assert.equal(failure.stdout, "");
    }
  });
});

test("draft checks the Issue type and body locally without gh", () => {
  withTempHome((home) => {
    const file = join(home, "draft.md");
    const draft = (title: string) => runCli(script, home, "", ["--draft", title, file]);
    writeFileSync(file, "本文");
    for (const type of ["Bug", "Feature", "Docs", "Chore"]) {
      const result = draft(`[${type}] 題`);
      assert.equal(result.status, 0, result.stderr);
    }
    for (const title of ["", "題", "[Idea] 題", "[constructor] 題"]) assert.notEqual(draft(title).status, 0);
    writeFileSync(file, " \n");
    assert.notEqual(draft("[Docs] 題").status, 0);
  });
});

test("raw Issue Markdown allows examples but rejects an outer fence before draft", () => {
  withTempHome(home => {
    const body = "合意済み\n\n## 範囲\n- Form\n";
    const write = (text: string) => writeFileSync(join(home, "draft.md"), text);
    const draft = () => runCli(script, home, "", ["--draft", "[Feature] Form", join(home, "draft.md")]);
    for (const [fence, newline] of [["```", "\r\n"], ["~~~~", "\r"], ["````", "\n"]]) {
      write([fence + "markdown", body.trim().replaceAll("\n", newline), fence, ""].join(newline));
      const result = draft();
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /outer fence/);
      write(fence + "ts\nexample\n" + fence + "\n" + body + fence + "\noutput\n" + fence);
      assert.equal(draft().status, 0);
    }
  });
});
