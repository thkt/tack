import type { Page } from "playwright";

type Attachment = { path: string; asset: string };

export type BuiltBody = { text: string; attachments: Map<string, Buffer> };

const ASSET =
  /^https:\/\/github\.com\/user-attachments\/assets\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;
const referenceOf = (path: string, url = path): string => `![${path}](${url})`;
const isVideo = (path: string): boolean => /\.(mp4|webm)$/i.test(path);

export const matchBody = ({ text, attachments }: BuiltBody, body: unknown) => {
  if (typeof body !== "string") return null;
  let actual = body;
  const missing = new Set<string>();
  const assets: Attachment[] = [];
  let from = 0;
  for (const match of text.matchAll(/!\[([^\]\n]+)\]\(\1\)/g)) {
    const [reference, path] = match;
    if (!attachments.has(path)) continue;
    const literal = text.slice(from, match.index);
    if (!actual.startsWith(literal)) return null;
    actual = actual.slice(literal.length);
    from = match.index + reference.length;
    if (actual.startsWith(reference)) {
      missing.add(path);
      actual = actual.slice(reference.length);
      continue;
    }
    const video = isVideo(path);
    const asset = ASSET.exec(
      video ? actual : actual.slice(`![${path}](`.length),
    )?.[0];
    if (!asset) return null;
    const attached = video ? asset : referenceOf(path, asset);
    if (!actual.startsWith(attached)) return null;
    assets.push({ path, asset });
    actual = actual.slice(attached.length);
  }
  if (actual !== text.slice(from)) return null;
  return {
    missing: [...missing],
    verifyMedia: assets.length
      ? (url: string) => verifyMedia(url, assets, attachments)
      : null,
  };
};

async function verifyMedia(
  url: string,
  assets: Attachment[],
  attachments: Map<string, Buffer>,
) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    const response = await page.goto(url, {
      waitUntil: "domcontentloaded",
      timeout: 15000,
    });
    if (!response?.ok() || page.url() !== url)
      throw Error("Cannot open the PR in Chromium");
    for (const attachment of assets) {
      await checkRenderedMedia(page, attachment);
      const { path, asset } = attachment;
      const file = await page.request.get(asset, { timeout: 15000 });
      if (!file.ok()) throw Error(`Cannot read attachment: ${path}`);
      if (!attachments.get(path)?.equals(await file.body())) return path;
    }
  } finally {
    await browser.close();
  }
}

export const mediaSection = (media: string[]): string[] =>
  media.length === 0
    ? []
    : [
        "## Media",
        ...media.flatMap((path) => [`\`${path}\``, referenceOf(path)]),
      ];

export async function checkRenderedMedia(
  page: Page,
  { path, asset }: Attachment,
) {
  const body = page.locator(".markdown-body").first();
  const id = asset.slice(asset.lastIndexOf("/") + 1);
  const element = body.locator(
    isVideo(path)
      ? `video[src*="${id}"], video:has(source[src*="${id}"])`
      : `img[src*="${id}"]`,
  );
  await element.waitFor({ state: "attached" });
  const rendered = await element.evaluate(async (node, id) => {
    node.scrollIntoView();
    const decoded = async () => {
      if (node instanceof HTMLImageElement) {
        await node.decode();
        return node.naturalWidth > 0;
      }
      if (!(node instanceof HTMLVideoElement)) return false;
      node.muted = true;
      const frame = new Promise((resolve) =>
        node.requestVideoFrameCallback(resolve),
      );
      await node.play();
      await frame;
      node.pause();
      return node.videoWidth > 0;
    };
    const ready = await Promise.race([
      decoded(),
      new Promise((resolve) => setTimeout(() => resolve(false), 10000)),
    ]);
    return (
      ready &&
      (node instanceof HTMLImageElement || node instanceof HTMLVideoElement) &&
      new URL(node.currentSrc).pathname.split("/").includes(id) &&
      node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    );
  }, id);
  if (!rendered || !(await element.isVisible()))
    throw Error("Attachment could not be displayed");
}
