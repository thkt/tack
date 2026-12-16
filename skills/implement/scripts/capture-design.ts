import type { Page } from "playwright";
import { compareDesign, type Shot, type Target } from "./design-diff.ts";

export async function captureDesign(page: Page, target: Target): Promise<Shot> {
  const viewport = page.viewportSize();
  if (!viewport || viewport.width !== target.viewportWidth) throw Error("viewport mismatch");
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const elements = await page.locator(target.selector).elementHandles();
  if (elements.length !== 1) throw Error(`expected one element, found ${elements.length}`);
  const element = elements[0]!;
  const options = { scale: "css", animations: "disabled" } as const;
  const image = await page.screenshot(options);
  const geometry = await element.evaluate(el => {
    if (!(el instanceof Element)) throw Error("expected element");
    if (!el.isConnected) throw Error("detached element");
    const { x, y, width, height } = el.getBoundingClientRect();
    let left = 0, top = 0, right = innerWidth, bottom = innerHeight;
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      const rect = parent.getBoundingClientRect();
      if (style.overflowX !== "visible") {
        left = Math.max(left, rect.left + parent.clientLeft);
        right = Math.min(right, rect.left + parent.clientLeft + parent.clientWidth);
      }
      if (style.overflowY !== "visible") {
        top = Math.max(top, rect.top + parent.clientTop);
        bottom = Math.min(bottom, rect.top + parent.clientTop + parent.clientHeight);
      }
    }
    const style = getComputedStyle(el);
    const text = Boolean(el.textContent?.trim()) && style.backgroundColor === "rgba(0, 0, 0, 0)"
      && style.backgroundImage === "none" && !["Top", "Bottom", "Left", "Right"].some(side =>
        parseFloat(style.getPropertyValue(`border-${side.toLowerCase()}-width`)) > 0);
    return { box: { x, y, width, height }, clip: { x: left, y: top, width: right - left, height: bottom - top }, text };
  });
  const shot = { image, viewportWidth: viewport.width, ...geometry };
  if (target.figma) return shot;
  const original = await element.evaluate(el => {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) throw Error("unsupported element");
    const previous = el.getAttribute("style");
    el.style.setProperty("opacity", "0", "important");
    return previous;
  });
  try {
    return { ...shot, hidden: await page.screenshot(options) };
  } finally {
    await element.evaluate((el, previous) => {
      if (!(el instanceof Element)) throw Error("expected element");
      if (previous === null) el.removeAttribute("style");
      else el.setAttribute("style", previous);
    }, original);
  }
}

export async function measureDesign(page: Page, targets: Target[]) {
  const results = [];
  for (const target of targets) {
    const shot = await captureDesign(page, target).catch(error => new Error(String(error)));
    results.push(compareDesign(target, shot));
  }
  return results;
}
