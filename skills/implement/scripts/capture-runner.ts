import { writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Page } from "playwright";

const [script, output] = process.argv.slice(2);
if (!script || !output || !isAbsolute(script) || !isAbsolute(output)) {
  throw Error("Usage: bun capture-runner.ts ABSOLUTE_SCRIPT ABSOLUTE_OUTPUT");
}

function unavailable(error: unknown): never {
  console.error(error);
  process.exit(78);
}

const { chromium } = await import("playwright").catch(unavailable);
await using browser = await chromium.launch().catch(unavailable);
const { default: capture } = await import(script);

function reservePath(name: string, format: "png" | "webm") {
  if (typeof name !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw Error(
      "Invalid capture name: use lowercase words separated by hyphens",
    );
  const path = join(output, `${name}.${format}`);
  writeFileSync(path, "", { flag: "wx" });
  return path;
}

const screenshot = (page: Page, name: string) =>
  page.screenshot({ path: reservePath(name, "png") });

async function record(
  { screencast }: Page,
  name: string,
  actions: () => Promise<void>,
) {
  await screencast.start({ path: reservePath(name, "webm") });
  await Promise.try(actions).finally(() => screencast.stop());
}

await capture({ browser, screenshot, record });
