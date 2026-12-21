#!/usr/bin/env bun
/// <reference types="node" />
import { spawnSync } from "node:child_process";
import {
  closeSync,
  mkdtempSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [url, ...flags] = process.argv.slice(2);
if (
  !/^https?:\/\//i.test(url ?? "") ||
  flags.some((flag) => flag !== "--raw" && flag !== "--js")
) {
  console.error("Usage: bun scripts/fetch.ts URL [--raw] [--js]");
  process.exit(64);
}

const dir = mkdtempSync(join(tmpdir(), "scout-"));
const json = join(dir, "response.json");
const markdown = join(dir, "page.md");
const fd = openSync(json, "wx");
try {
  const result = spawnSync("scout", ["fetch", url, "--json", ...flags], {
    stdio: ["ignore", fd, "inherit"],
  });
  process.exitCode = result.status ?? 1;
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`Scout stopped (${result.signal ?? result.status}).`);
  const { data, degraded_reasons } = JSON.parse(readFileSync(json, "utf8"));
  if (typeof data?.markdown !== "string" || !data.markdown.trim())
    throw new Error("No Markdown in response.");
  writeFileSync(markdown, data.markdown);
  console.log(
    JSON.stringify({
      url,
      json,
      markdown,
      partial: result.status === 1,
      degraded_reasons,
    }),
  );
} catch (error) {
  console.error(`Cannot extract ${json}.`, String(error));
  process.exitCode ||= 65;
} finally {
  closeSync(fd);
}
