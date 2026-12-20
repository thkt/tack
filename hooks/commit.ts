import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8"));
const { cwd, session_id, tool_use_id, hook_event_name, tool_input } = input;
assert(typeof cwd === "string" && isAbsolute(cwd), "cwd が不明です。対象で check:feedback を手動実行してください");
const command = tool_input?.command;
if (typeof command === "string" && /\bcd\b/.test(command) && session_id && tool_use_id) {
  const key = createHash("sha256").update(JSON.stringify([session_id, tool_use_id, command])).digest("hex");
  const dir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trimEnd();
  const path = join(dir, "tack-rein-" + key);
  if (hook_event_name === "PreToolUse") {
    writeFileSync(path, cwd, { mode: 0o600 });
  } else if (hook_event_name === "PostToolUse" || hook_event_name === "PostToolUseFailure") {
    input.cwd = readFileSync(path, "utf8");
    unlinkSync(path);
  }
}
execFileSync(process.execPath, ["--no-env-file", "rein/src/commit-hook.ts"], {
  input: JSON.stringify(input), stdio: ["pipe", "inherit", "inherit"],
});
