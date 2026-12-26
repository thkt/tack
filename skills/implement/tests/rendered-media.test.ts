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
import { chromium, errors } from "playwright";
import { checkRenderedMedia } from "../scripts/rendered-media.ts";

const asset =
  "https://github.com/user-attachments/assets/0123abcd-4567-89ab-cdef-0123456789ab";

test(
  "only visible decoded images and playing video frames of the selected attachment in the PR body count",
  { skip: !existsSync(chromium.executablePath()), timeout: 60_000 },
  async (t) => {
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
        const page = await browser.newPage();
        await page.setContent("<button>Before</button>");
        await assert.rejects(() => record(page, "existing", async () => {}), { code: "EEXIST" });
        await screenshot(page, "before");
        await assert.rejects(() => record(page, "../escape", async () => {}), /Invalid capture name/);
        for (const name of [undefined, "", "before.png", "../escape"]) {
          await assert.rejects(async () => screenshot(page, name), /Invalid capture name/);
        }
        await record(page, "checkout-flow", async () => {
          await page.click("button");
          await page.setContent("<h1>After</h1>");
          await assert.rejects(async () => screenshot(page, "before"), { code: "EEXIST" });
          await screenshot(page, "after");
        });
      }
    `,
    );
    execFileSync(process.execPath, [
      join(import.meta.dirname, "../scripts/capture-runner.ts"),
      script,
      output,
    ]);
    assert.deepEqual(readdirSync(output).sort(), [
      "after.png",
      "before.png",
      "checkout-flow.webm",
      "existing.webm",
    ]);
    assert.equal(
      readFileSync(join(output, "existing.webm"), "utf8"),
      "original",
    );
    const png = readFileSync(join(output, "before.png"));
    assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a");
    assert.notDeepEqual(png, readFileSync(join(output, "after.png")));
    const webm = readFileSync(join(output, "checkout-flow.webm"));
    assert.equal(webm.toString("hex", 0, 4), "1a45dfa3");
    await using browser = await chromium.launch();
    const page = await browser.newPage();
    page.setDefaultTimeout(1500);
    await page.route("**/*", (route) =>
      route.fulfill(
        route.request().resourceType() === "media"
          ? { body: webm, contentType: "video/webm" }
          : { body: png, contentType: "image/png" },
      ),
    );
    const image = `<img src="${asset}">`;
    const check = () =>
      checkRenderedMedia(page, { path: "capture.png", asset });
    await page.setContent('<div class="markdown-body"></div>');
    await page.evaluate((html) => {
      setTimeout(() => {
        document.querySelector(".markdown-body")!.innerHTML = html;
      }, 80);
    }, image);
    await check();
    for (const html of [
      `<div style="opacity:0">${image}</div>`,
      `<img src="${asset}-other">`,
      `<img src="${asset}" srcset="${asset.replace("0123", "9876")} 1x">`,
    ]) {
      await page.setContent(`<div class="markdown-body">${html}</div>`);
      await assert.rejects(check(), /Attachment could not be displayed/, html);
    }
    await page.setContent(
      `<div class="markdown-body"><img src="data:image/png,broken#${asset}"></div>`,
    );
    await assert.rejects(check(), /EncodingError|cannot be decoded/);
    await page.setContent(
      `<div class="markdown-body" hidden>${image}</div><div class="markdown-body">${image}</div>`,
    );
    await assert.rejects(check(), /Attachment could not be displayed/);
    page.setDefaultTimeout(250);
    await assert.rejects(
      checkRenderedMedia(page, {
        path: "capture.png",
        asset: asset.replace("0123", "9876"),
      }),
      errors.TimeoutError,
    );
    for (const html of ["Login", "", image.replace("0123", "9876")]) {
      await page.setContent(
        `<div class="markdown-body">${html}</div><div class="markdown-body">${image}</div>`,
      );
      await assert.rejects(check(), errors.TimeoutError);
    }
    page.setDefaultTimeout(1500);
    const video = () =>
      checkRenderedMedia(page, { path: "capture.webm", asset });
    await page.setContent(
      `<div class="markdown-body"><video><source src="${asset}?v=1"></video></div>`,
    );
    await video();
    await page.setContent(
      `<div class="markdown-body"><video src="${asset}-other"><source src="${asset}"></video></div>`,
    );
    await assert.rejects(video(), /Attachment could not be displayed/);
  },
);
