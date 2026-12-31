import { spawn } from "node:child_process";
import { once } from "node:events";
import { statSync } from "node:fs";
import { join } from "node:path";

const files = process.argv.slice(2);
if (
  !files.length ||
  files.some((file) => !statSync(file, { throwIfNoEntry: false })?.isFile())
) {
  console.error("Usage: bun run check:edit <file> ...");
  process.exit(2);
}

async function check(command: string, args: string[], paths: string[]) {
  const child = spawn(command, [...args, "--", ...paths], { stdio: "inherit" });
  const [code] = await once(child, "close");
  if (code !== 0) process.exitCode = 1;
}

const ts = files.filter((file) => file.endsWith(".ts"));
const bun = process.execPath;
const checks = [
  check(
    bun,
    [
      "--config=bunfig.lint.toml",
      "lint",
      "--no-script",
      "--type-aware",
      "--max-warnings=0",
    ],
    files,
  ),
  check(
    bun,
    ["--config=bunfig.style.toml", "lint", "--no-script", "--format=unix"],
    files,
  ),
];
if (ts.length)
  checks.push(
    check(bun, ["check", "--no-script", "--no-follow-imports"], ts),
    check(
      join(import.meta.dirname, "../node_modules/.bin/ast-grep"),
      ["scan"],
      ts,
    ),
  );
await Promise.all(checks);
