import type { Page } from "playwright";

export async function checkRenderedMedia(page: Page, asset: string, video: boolean) {
  const body = page.locator(".markdown-body").first();
  const id = asset.slice(asset.lastIndexOf("/") + 1);
  const element = body.locator(video ? `video[src*="${id}"], video:has(source[src*="${id}"])` : `img[src*="${id}"]`);
  await element.waitFor({ state: "attached" });
  const rendered = await element.evaluate(node => {
    node.scrollIntoView();
    const decoded = async () => {
      if (node instanceof HTMLImageElement) {
        await node.decode();
        return node.naturalWidth > 0;
      }
      if (!(node instanceof HTMLVideoElement)) return false;
      node.muted = true;
      const frame = new Promise(resolve => node.requestVideoFrameCallback(resolve));
      await node.play();
      await frame;
      node.pause();
      return node.videoWidth > 0;
    };
    return Promise.race([decoded(), new Promise(resolve => setTimeout(() => resolve(false), 10000))]);
  });
  if (!rendered || !await element.isVisible()) throw Error("Attachment could not be displayed");
}
