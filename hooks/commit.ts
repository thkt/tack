import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const input = JSON.parse(readFileSync(0, "utf8"));
const { cwd, session_id, tool_use_id, hook_event_name, tool_input } = input;
assert(typeof cwd === "string" && isAbsolute(cwd), "cwd が不明です。対象で check:feedback を手動実行してください");
const command = tool_input?.command;
function inspect(payload: unknown) {
  return execFileSync(process.execPath, ["--no-env-file", "rein/src/commit-hook.ts"], {
    input: JSON.stringify(payload), encoding: "utf8", stdio: ["pipe", "pipe", "inherit"],
  });
}

function missingCursor() {
  const top = spawnSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" });
  if (top.status !== 0) return;
  const root = realpathSync(top.stdout.trimEnd());
  const key = createHash("sha256").update(JSON.stringify([session_id, root, "cursor"])).digest("hex");
  const path = join(tmpdir(), "rein-commit-hook", key);
  if (!existsSync(path)) return { root, path };
}

function after(start: string | undefined) {
  if (start === cwd) return inspect(input);
  const missing = missingCursor();
  const original = start && inspect({ ...input, cwd: start });
  const observed = inspect({ ...input, tool_input: { ...tool_input, command: "" } });
  const results = [original, observed].flatMap(output => output ? [JSON.parse(output)] : []);
  if (missing && existsSync(missing.path)) {
    results.push({ reason: `${missing.root} の reflog に比較元がなく、commit の有無は未確認です。commit した場合は対象で check:feedback を手動実行してください。` });
  }
  if (!results.length) return "";
  const combine = (field: string) => results.map(result => result[field]).filter(Boolean).join("\n") || undefined;
  const reason = combine("reason");
  return JSON.stringify({ decision: reason ? "block" : undefined, reason, systemMessage: combine("systemMessage") });
}

function run() {
  if (typeof command !== "string" || !/\bcd\b/.test(command) || !session_id || !tool_use_id) return inspect(input);
  const key = createHash("sha256").update(JSON.stringify([session_id, tool_use_id, command])).digest("hex");
  const dir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trimEnd();
  const path = join(dir, "tack-rein-" + key);
  if (hook_event_name === "PostToolUse" || hook_event_name === "PostToolUseFailure") {
    if (!existsSync(path)) return after(undefined);
    const start = readFileSync(path, "utf8");
    unlinkSync(path);
    return after(start);
  }
  const output = inspect(input);
  if (hook_event_name === "PreToolUse" && (!output || JSON.parse(output).hookSpecificOutput?.permissionDecision !== "deny")) {
    writeFileSync(path, cwd, { mode: 0o600 });
  }
  return output;
}

process.stdout.write(run());
