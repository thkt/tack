import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";

test(
  "capture runner writes distinct PNG screenshots and a WebM recording without overwriting files",
  { skip: !existsSync(chromium.executablePath()), timeout: 60_000 },
  (t) => {
    const dir = mkdtempSync(join(tmpdir(), "tack-media-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "capture.ts");
    const output = mkdtempSync(join(dir, "media-"));
    writeFileSync(join(output, "existing.webm"), "original");
    writeFileSync(
      script,
      `
      import assert from "node:assert/strict";
      export default async function ({ browser, screenshot, record, output }) {
        if (output !== undefined) throw Error("Unexpected output path");
        console.log("progress");
        const page = await browser.newPage();
        await page.setContent("<button>Before</button>");
        await assert.rejects(() => record(page, "existing", async () => {}), { code: "EEXIST" });
        await screenshot(page, "beforeView");
        await assert.rejects(() => record(page, "../escape", async () => {}), /Invalid capture name/);
        for (const name of [undefined, "", "beforeView.png", "../escape", "a/b", "a]b", "a b"]) {
          await assert.rejects(async () => screenshot(page, name), /Invalid capture name/);
        }
        await record(page, "checkout_flow-v2", async () => {
          await page.click("button");
          await page.setContent("<h1>After</h1>");
          await assert.rejects(async () => screenshot(page, "beforeView"), { code: "EEXIST" });
          await screenshot(page, "after");
        });
      }
    `,
    );
    const stdout = execFileSync(process.execPath, [
      join(import.meta.dirname, "../../scripts/capture/runner.ts"),
      script,
      output,
    ]);
    assert.equal(stdout.toString().trim(), "progress");
    assert.deepEqual(JSON.parse(readFileSync(output + ".json", "utf8")), [
      "beforeView.png",
      "after.png",
      "checkout_flow-v2.webm",
    ]);
    assert.deepEqual(readdirSync(output).sort(), [
      "after.png",
      "beforeView.png",
      "checkout_flow-v2.webm",
      "existing.webm",
    ]);
    assert.equal(
      readFileSync(join(output, "existing.webm"), "utf8"),
      "original",
    );
    const png = readFileSync(join(output, "beforeView.png"));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.notDeepEqual(png, readFileSync(join(output, "after.png")));
    const webm = readFileSync(join(output, "checkout_flow-v2.webm"));
    assert.equal(webm.toString("hex", 0, 4), "1a45dfa3");
  },
);
