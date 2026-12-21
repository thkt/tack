#!/opt/homebrew/bin/bun
/// <reference types="node" />
import { readFileSync } from "node:fs";

const COMMAND_HEAD = String.raw`(?:^|[;&|(\n]|\s-(?:exec|execdir|ok|okdir)\s)\s*(?:(?:sudo|env|xargs|exec|command|time|nice|nohup)(?:\s+-\S+)*\s+|\w+=\S*\s+)*`;
const DELETE_VERB_TAIL = String.raw`(?:\S*/)?(?:rm|rmdir|unlink|shred)(?:\s|$)`;
const FIND_DELETE_TAIL = String.raw`(?:\S*/)?find(?=[ \t])[^;&|\n]*[ \t]-delete(?=[\s;&|)]|$)`;
const DELETE_VERB = new RegExp(COMMAND_HEAD + DELETE_VERB_TAIL);
const FIND_DELETE = new RegExp(COMMAND_HEAD + FIND_DELETE_TAIL);
const SHELL_SCRIPT = String.raw`(?:/[^\s;&|()]*/|/)?(?:bash|sh|zsh)(?:\s+(?:--norc|--noprofile|--login|--posix|-[a-bd-zA-Z]+))*\s+-[A-Za-z]*c[A-Za-z]*\s+''`;
const SHELL_TOKEN =
  /'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(^|[ \t;&|(<>\n])(?:\\\n)*#[^\n]*|\\[\s\S]/g;
const NESTED_SCRIPT = new RegExp(
  COMMAND_HEAD +
    String.raw`(?:${SHELL_SCRIPT}|eval\s+(?:--\s+)?(?:(?<find>${FIND_DELETE_TAIL})|(?<verb>${DELETE_VERB_TAIL})|''))`,
  "g",
);
const FIND_DELETE_REASON =
  "rm-to-trash: find -delete はファイルを消す。`find ... -exec trash {} +` に置き換える。";
const TRASH_REASON = "rm-to-trash: 削除は `trash <path>` でゴミ箱へ移す。";

function unquote(text: string): {
  unquoted: string;
  quotedAt: Map<number, string>;
} {
  const quotedAt = new Map<number, string>();
  let unquoted = "";
  let last = 0;
  for (const match of text.matchAll(SHELL_TOKEN)) {
    unquoted += text.slice(last, match.index);
    if (match[1] !== undefined) unquoted += match[1];
    else if (match[0].startsWith("\\")) {
      const escaped = match[0][1];
      if (escaped !== "\n") unquoted += /[\w./-]/.test(escaped) ? escaped : "_";
    } else {
      quotedAt.set(unquoted.length, match[0].slice(1, -1));
      unquoted += "''";
    }
    last = match.index + match[0].length;
  }
  return { unquoted: unquoted + text.slice(last), quotedAt };
}

function deleteReason(unquoted: string): string | null {
  return FIND_DELETE.test(unquoted)
    ? FIND_DELETE_REASON
    : DELETE_VERB.test(unquoted)
      ? TRASH_REASON
      : null;
}

export function denyReason(command: string): string | null {
  const { unquoted, quotedAt } = unquote(command);
  const reason = deleteReason(unquoted);
  if (reason) return reason;
  for (const match of unquoted.matchAll(NESTED_SCRIPT)) {
    if (match.groups?.find) return FIND_DELETE_REASON;
    if (match.groups?.verb) return TRASH_REASON;
    const script = quotedAt.get(match.index + match[0].length - 2) ?? "";
    const nestedReason = denyReason(script);
    if (nestedReason) return nestedReason;
  }
  return null;
}

if (import.meta.main) {
  const payload = JSON.parse(readFileSync(0, "utf8")) as {
    tool_input?: { command?: unknown };
  };
  const command = payload.tool_input?.command;
  const reason = typeof command === "string" && denyReason(command);
  if (reason) {
    const hookSpecificOutput = {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason,
    };
    process.stdout.write(JSON.stringify({ hookSpecificOutput }));
  }
}
