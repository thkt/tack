#!/opt/homebrew/bin/bun
/// <reference types="node" />
import { readFileSync } from "node:fs";

const COMMAND_HEAD = String.raw`(?:^|[;&|(\n]|\s-(?:exec|execdir|ok|okdir)\s)\s*(?:(?:sudo|env|xargs|exec|command|time|nice|nohup)(?:\s+-\S+)*\s+|\w+=\S*\s+)*`;
const DELETE_VERB = new RegExp(COMMAND_HEAD + String.raw`(?:\S*/)?(?:rm|rmdir|unlink|shred)(?:\s|$)`);
const FIND_DELETE = new RegExp(COMMAND_HEAD + String.raw`find\s[^;&|\n]*\s-delete(?:\s|$)`);
const QUOTED = /'[^']*'|"(?:\\.|[^"\\])*"/g;

const payload = JSON.parse(readFileSync(0, "utf8")) as { tool_input?: { command?: unknown } };
const command = payload.tool_input?.command;
if (typeof command === "string") {
  const unquoted = command.replace(QUOTED, "''");
  const reason = FIND_DELETE.test(unquoted)
    ? "rm-to-trash: find -delete はファイルを消す。`find ... -exec trash {} +` に置き換える。"
    : DELETE_VERB.test(unquoted)
      ? "rm-to-trash: 削除は `trash <path>` でゴミ箱へ移す。"
      : null;
  if (reason) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      }),
    );
  }
}
