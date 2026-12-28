import { writeFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import type { Page } from "playwright";

const [script, output] = process.argv.slice(2);
if (!script || !output || !isAbsolute(script) || !isAbsolute(output)) {
  throw Error("Usage: bun capture/runner.ts ABSOLUTE_SCRIPT ABSOLUTE_OUTPUT");
}

function unavailable(error: unknown): never {
  console.error(error);
  process.exit(78);
}

const { chromium } = await import("playwright").catch(unavailable);
await using browser = await chromium.launch().catch(unavailable);
const { default: capture } = await import(script);

const files: string[] = [];

function reservePath(name: string, format: "png" | "webm") {
  if (typeof name !== "string" || !/^[\w-]+$/.test(name))
    throw Error("Invalid capture name");
  const path = join(output, `${name}.${format}`);
  writeFileSync(path, "", { flag: "wx" });
  return path;
}

async function screenshot(page: Page, name: string) {
  const path = reservePath(name, "png");
  const image = await page.screenshot({ path });
  files.push(basename(path));
  return image;
}

async function record(
  { screencast }: Page,
  name: string,
  actions: () => Promise<void>,
) {
  const path = reservePath(name, "webm");
  await screencast.start({ path });
  await Promise.try(actions).finally(() => screencast.stop());
  files.push(basename(path));
}

await capture({ browser, screenshot, record });
writeFileSync(output + ".json", JSON.stringify(files), { flag: "wx" });
