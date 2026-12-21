import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import test from "node:test";
import { chromium, errors } from "playwright";
import { checkRenderedMedia } from "../scripts/rendered-media.ts";

const asset =
  "https://github.com/user-attachments/assets/0123abcd-4567-89ab-cdef-0123456789ab";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
  "base64",
);

const webm = Buffer.from(
  "GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAIEEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggEMTbuMU6uEHFO7a1OsggHu7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECPQAAAAAAAFlSua8GuAQAAAAAAADjXgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhA7msoDgibCBELqBEJqBAhJUw2fRc3POY8CLY8WIAAAAAAAAAAFnyJhFo4dFTkNPREVSRIeLTGF2YyBsaWJ2cHhnyKJFo4hEVVJBVElPTkSHlDAwOjAwOjAxLjAwMDAwMDAwMAAAH0O2dUCG54EAo7yBAACAsAIAnQEqEAAQAABHCIWFiIWEiAICAnWqA/gCDP0oAP7/TRL//FhX8WFfxYV/8WFf/PzO7cX85gCjlYEA+gCxAQAFEKwAGAAYWC/0AAgAAKOVgQH0ALEBAAUQrAAYABhYL/QACAAAo5WBAu4AsQEABRCsABgAGFgv9AAIAAAcU7trkbuPs4EAt4r3gQHxggFi8IED",
  "base64",
);

test(
  "only visible decoded images and playing video frames of the selected attachment in the PR body count",
  { skip: !existsSync(chromium.executablePath()), timeout: 60_000 },
  async () => {
    const browser = await chromium.launch();
    try {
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
        await assert.rejects(
          check(),
          /Attachment could not be displayed/,
          html,
        );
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
    } finally {
      await browser.close();
    }
  },
);
