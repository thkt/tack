const { spawnSync } = require("node:child_process");
const { existsSync, readFileSync } = require("node:fs");
const home = process.argv[1];
const input = readFileSync(0, "utf8");
const event = JSON.parse(input);
const command = event.tool_input?.command ?? event.toolCall?.args?.CommandLine;
const agy = !!event.toolCall;
const pre = (event.hook_event_name ?? event.hookEventName) === "PreToolUse";
const result =
  existsSync(home + "/hooks/dispatch.cjs") &&
  spawnSync(home + "/bin/rein", ["--hook"], { input, encoding: "utf8" });
if (result && result.status === 0) {
  process.stdout.write(result.stdout);
} else {
  const reason =
    (result && (result.stderr || result.error?.message)) ||
    "固定版 Rein の hook が使えません。対応ブランチで再登録し、対象で check:feedback を手動実行してください";
  if (
    pre &&
    (typeof command !== "string" || /\bgit\b[\s\S]*\bcommit\b/.test(command))
  ) {
    if (agy) console.log(JSON.stringify({ decision: "deny", reason }));
    else {
      console.error(reason);
      process.exitCode = 2;
    }
  } else if (!pre) {
    console.log(
      JSON.stringify(
        agy
          ? { overwriteResult: (event.result ?? "") + "\n" + reason }
          : { systemMessage: reason },
      ),
    );
  }
}
