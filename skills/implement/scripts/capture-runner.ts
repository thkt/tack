import { readFileSync, writeFileSync } from "node:fs";
import { screenName, type Job } from "./design-plan.ts";
import { isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Browser, Page } from "playwright";
import type { Shot, Target } from "./design-diff.ts";

const screenshotOptions = { scale: "css", animations: "disabled" } as const;

async function screenshot(page: Page, path?: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    await nextFrame();
    await nextFrame();
  });
  return page.screenshot({ ...screenshotOptions, path });
}

function elementGeometry(el: Node) {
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
  const borders = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
  const text = Boolean(el.textContent?.trim())
    && style.backgroundColor === "rgba(0, 0, 0, 0)"
    && style.backgroundImage === "none"
    && !borders.some(value => Number.parseFloat(value) > 0);
  return {
    box: { x, y, width, height },
    clip: { x: left, y: top, width: right - left, height: bottom - top },
    text,
  };
}

export async function captureDesign(page: Page, target: Target, image?: Buffer): Promise<Shot> {
  const viewport = page.viewportSize();
  if (!viewport || viewport.width !== target.viewportWidth) throw Error("viewport mismatch");
  image ??= await screenshot(page);
  const elements = await page.locator(target.selector).elementHandles();
  if (elements.length !== 1) throw Error(`expected one element, found ${elements.length}`);
  const element = elements[0]!;
  const geometry = await element.evaluate(elementGeometry);
  const shot = { image, viewportWidth: viewport.width, ...geometry };
  if (target.figma) return shot;
  const original = await element.evaluate(el => {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) throw Error("unsupported element");
    const previous = el.getAttribute("style");
    el.style.setProperty("opacity", "0", "important");
    return previous;
  });
  try {
    return { ...shot, hidden: await page.screenshot(screenshotOptions) };
  } finally {
    await element.evaluate((el, previous) => {
      if (!(el instanceof Element)) throw Error("expected element");
      if (previous === null) el.removeAttribute("style");
      else el.setAttribute("style", previous);
    }, original);
  }
}

export async function measureDesign(page: Page, targets: Target[], path?: string) {
  const { compareDesign } = await import("./design-diff.ts");
  const image = await screenshot(page, path).catch(error => new Error(String(error)));
  if (image instanceof Error) return targets.map(target => compareDesign(target, image));
  const results = [];
  for (const target of targets) {
    const shot = await captureDesign(page, target, image).catch(error => new Error(String(error)));
    results.push(compareDesign(target, shot));
  }
  return results;
}

export type DesignScene = {
  state: string;
  viewport: { width: number; height: number };
  prepare: (page: Page) => Promise<unknown>;
  targets: Omit<Target, "state" | "viewportWidth">[];
};

async function measureScene(browser: Browser, output: string, scene: DesignScene) {
  const { state, viewport, prepare, targets } = scene;
  const page = await browser.newPage({ viewport });
  try {
    await prepare(page);
    const path = join(output, `${encodeURIComponent(state)}-${viewport.width}.png`);
    const inputs = targets.map(target => ({ ...target, state, viewportWidth: viewport.width }));
    const results = await measureDesign(page, inputs, path);
    console.log(JSON.stringify(results));
    return results;
  } finally {
    await page.close();
  }
}

async function runDesign(browser: Browser, folder: string, prepare: (input: Pick<Job, "state" | "viewport" | "actions"> & { page: Page }) => Promise<void>) {
  const { jobs }: { jobs: Job[] } = JSON.parse(readFileSync(join(folder, "inputs.json"), "utf8"));
  const results = [];
  for (const job of jobs) {
    const { state, viewport, origins, actions, targets } = job;
    const context = await browser.newContext({ viewport, serviceWorkers: "block" });
    const denied = new Set<string>();
    try {
      await context.route("**/*", async route => {
        const url = new URL(route.request().url());
        if (!origins.includes(url.origin)) {
          denied.add(url.origin);
          return route.abort();
        }
        const response = await route.fetch({ maxRedirects: 0 });
        const location = response.headers().location;
        if (location && response.status() >= 300 && response.status() < 400) {
          const destination = new URL(location, url).origin;
          if (!origins.includes(destination)) {
            denied.add(destination);
            return route.abort();
          }
        }
        await route.fulfill({ response });
      });
      await context.routeWebSocket("**/*", socket => {
        const origin = new URL(socket.url()).origin;
        if (origins.includes(origin)) socket.connectToServer();
        else {
          denied.add(origin);
          void socket.close();
        }
      });
      const page = await context.newPage();
      await prepare({ page, state, viewport, actions });
      const actual = page.viewportSize();
      if (actual?.width !== viewport.width || actual.height !== viewport.height) throw Error("Viewport changed");
      results.push(...await measureDesign(page, targets, join(folder, screenName(job))));
    } catch {
      if (!denied.size) {
        writeFileSync(join(folder, "failure.json"), JSON.stringify({ state, width: viewport.width, reason: "Could not prepare or capture this screen" }));
        throw Error("Design capture failed");
      }
    } finally {
      await context.close();
    }
    if (denied.size) {
      writeFileSync(join(folder, "failure.json"), JSON.stringify({ state, width: viewport.width, denied: [...denied] }));
      throw Error("Unapproved origin");
    }
  }
  writeFileSync(join(folder, "results.json"), JSON.stringify(results));
}

if (import.meta.main) {
  const [script, output, folder] = process.argv.slice(2);
  if (!script || !output || !isAbsolute(script) || !isAbsolute(output)) {
    throw Error("Usage: bun capture-runner.ts ABSOLUTE_SCRIPT ABSOLUTE_OUTPUT");
  }

  const browser = await import("playwright")
    .then(({ chromium }) => chromium.launch())
    .catch((error) => {
      console.error(error);
      process.exit(78);
    });

  try {
    const capture = await import(pathToFileURL(script).href);
    if (folder) await runDesign(browser, folder, capture.default);
    else await capture.default({ browser, output, measureDesign: measureScene.bind(null, browser, output) });
  } finally {
    await browser.close();
  }
}
