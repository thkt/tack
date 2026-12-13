import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium } from "playwright";
import { checkRenderedMedia } from "../scripts/rendered-media.ts";

const asset = "https://github.com/user-attachments/assets/0123abcd-4567-89ab-cdef-0123456789ab";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");

test("only a visible decoded image in the PR body counts, not a reply, broken file or login page", { skip: !existsSync(chromium.executablePath()), timeout: 20_000 }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(500);
    await page.route("**/*", route => route.fulfill({ body: png, contentType: "image/png" }));
    const image = `<img src="${asset}">`;
    const check = () => checkRenderedMedia(page, { path: "capture.png", asset });
    await page.setContent('<div class="markdown-body"></div>');
    await page.evaluate(html => { setTimeout(() => { document.querySelector(".markdown-body")!.innerHTML = html; }, 80); }, image);
    await check();
    for (const html of ["Login", "", image, `<div hidden>${image}</div>`, '<img src="data:image/png,broken">']) {
      await page.setContent(`<div class="markdown-body">${html}</div><div class="markdown-body">${image}</div>`);
      if (html === image) await assert.rejects(checkRenderedMedia(page, { path: "capture.png", asset: asset.replace("0123", "9876") }));
      else await assert.rejects(check());
    }
  } finally {
    await browser.close();
  }
});
