import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = join(import.meta.dirname, "..");
const cli = join(home, "bin/rein");
const host = process.argv[2];
assert(
  host === "claude" || host === "codex" || host === "agy",
  "Usage: bun hooks/rein.ts <claude|codex|agy>\nMerge the output into .claude/settings.local.json, .codex/hooks.json or .agents/hooks.json, then approve it in the host.",
);
execFileSync(cli, ["--doctor"], { cwd: home, stdio: ["ignore", 2, 2] });

const user = homedir();
const codex = process.env.CODEX_HOME || join(user, ".codex");
const files = {
  claude: [
    join(
      process.env.CLAUDE_CONFIG_DIR || join(user, ".claude"),
      "settings.json",
    ),
    join(home, ".claude/settings.json"),
    join(home, ".claude/settings.local.json"),
  ],
  codex: [codex, join(home, ".codex")].flatMap((dir) => [
    join(dir, "config.toml"),
    join(dir, "hooks.json"),
  ]),
  agy: [
    join(user, ".gemini/config/hooks.json"),
    join(home, ".agents/hooks.json"),
  ],
};
for (const file of files[host]) {
  if (
    existsSync(file) &&
    /rein@rein|commit-hook\.ts|bin\/rein.*--hook|tack-rein|check:feedback/.test(
      readFileSync(file, "utf8"),
    )
  ) {
    console.error(`重複候補: ${file} のプラグイン・hook を確認してください`);
  }
}

const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
const node = execFileSync("node", ["-p", "process.execPath"], {
  encoding: "utf8",
}).trimEnd();
const dispatch = readFileSync(
  join(import.meta.dirname, "dispatch.cjs"),
  "utf8",
);
const command = `${quote(node)} -e ${quote(dispatch)} ${quote(home)} || exit 2`;
const events = ["PreToolUse", "PostToolUse"];
if (host === "claude") events.push("PostToolUseFailure");
const handler = {
  type: "command",
  command,
  timeout: 600,
  onFailure: host === "agy" ? undefined : "block",
};
const matcher = host === "agy" ? "run_command" : "Bash";
const hooks = Object.fromEntries(
  events.map((event) => [event, [{ matcher, hooks: [handler] }]]),
);
const enabledPlugins =
  host === "claude"
    ? { "setup-rein@rein": false, "rein@rein": false }
    : undefined;
console.log(
  JSON.stringify(
    host === "agy" ? { "tack-rein": hooks } : { hooks, enabledPlugins },
    null,
    2,
  ),
);
