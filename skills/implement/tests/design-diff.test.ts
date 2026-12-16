import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright";
import { measureDesign } from "../scripts/capture-runner.ts";
import { compareDesign, type Shot, type Target } from "../scripts/design-diff.ts";

const { PNG } = createRequire(import.meta.url)("pngjs");
const dir = mkdtempSync(join(tmpdir(), "design-diff-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const reference = join(dir, "reference.png");
const clip = { x: 0, y: 0, width: 100, height: 100 };
const box = { x: 20, y: 20, width: 20, height: 20 };
const figma = { url: "https://www.figma.com/design/example/test", version: "v1", nodeId: "1:2", nodes: { "1:2": box } };
const target: Target = { id: "card", state: "open", selector: "div", viewportWidth: 100, cssWidth: 100, reference };

function image(x = 20, colorRows = 0, scale = 1) {
  const width = 100 * scale;
  const data = Buffer.alloc(width * width * 4, 255);
  for (let y = 20 * scale; y < 40 * scale; y++) {
    const start = (y * width + x * scale) * 4;
    const color = y < (20 + colorRows) * scale ? "ff0000ff" : "000000ff";
    data.fill(color, start, start + 20 * scale * 4, "hex");
  }
  return PNG.sync.write({ data, width, height: width }) as Buffer;
}
writeFileSync(reference, image(20, 0, 2));
const hidden = PNG.sync.write({ width: 100, height: 100, data: Buffer.alloc(40000, 255) });
const shot: Shot = { image: image(), hidden, box, clip, viewportWidth: 100 };

for (const source of [undefined, figma]) {
  const input = { ...target, figma: source };
  const mode = source ? "Figma" : "PNG";
  for (const [x, rows, error, ratio, status] of [
    [20, 0, 0, 0, "pass"],
    [21, 8, 1, 0.0192, "pass"],
    [23, 0, 3, 0.012, "exceeded"],
    [20, 20, 0, 0.04, "exceeded"],
    [20, 10, 0, 0.02, "pass"],
  ] as const) {
    test(`${mode} at x=${x} with ${rows} red rows measures ${error}px and ${ratio}`, () => {
      const result = compareDesign(input, { ...shot, box: { ...box, x }, image: image(x, rows) });
      assert.equal(result.status, status);
      assert.equal(result.layoutError, error);
      assert.equal(result.pixel?.diffRatio, ratio);
    });
  }
  test(`${mode} accepts exact limits and rejects even a small excess`, () => {
    const moved = { ...shot, box: { ...box, x: 21 }, image: image(21) };
    assert.equal(compareDesign({ ...input, threshold: 0.004 }, moved).status, "pass");
    assert.equal(compareDesign({ ...input, threshold: 0.003999 }, moved).status, "exceeded");
    assert.equal(compareDesign({ ...input, layoutTolerance: 0.99999 }, moved).status, "exceeded");
  });
  test(`${mode} counts overlapping exclusions once and refuses an empty sample`, () => {
    const red = { ...shot, image: image(20, 20) };
    const result = compareDesign({ ...input, exclude: [box, box] }, red);
    assert.equal(result.status, "pass");
    assert.deepEqual(result.pixel, { compared: 9600, changed: 0, diffRatio: 0, bounds: null });
    assert.deepEqual(compareDesign(input, red).pixel?.bounds, box);
    assert.equal(compareDesign({ ...input, exclude: [clip] }, red).status, "unmeasurable");
  });
}

test("reference CSS coordinates apply to dimensions, edges and masks", () => {
  const result = compareDesign({ ...target, cssWidth: 200, exclude: [{ x: 40, y: 40, width: 40, height: 40 }] },
    { ...shot, box: { ...box, x: 21 }, image: image(21) });
  assert.equal(result.layoutError, 2);
  assert.equal(result.pixel?.changed, 20);
  assert.equal(result.box?.width, 40);
  assert.equal(compareDesign({ ...target, figma: { ...figma, nodes: { "1:2": { ...box, width: 24 } } } }, shot).layoutError, 4);
});

test("missing inputs identify the target and never fall back to a different mode", () => {
  for (const input of [{ ...target, figma: { ...figma, nodes: {} } }, { ...target, reference: dir + "/absent" }]) {
    const result = compareDesign(input, shot);
    assert.equal(result.id, "card");
    assert.equal(result.status, "unmeasurable");
    assert.match(result.reason!, /missing Figma|ENOENT/);
  }
});

test("a PNG replay without visibility evidence cannot pass", () => {
  assert.equal(compareDesign(target, { ...shot, hidden: undefined }).status, "unmeasurable");
});

test("invisible and clipped edges cannot establish a match", () => {
  const result = compareDesign(target, { ...shot, hidden: shot.image, clip: { ...clip, x: 22, width: 78 } });
  assert.equal(result.status, "unmeasurable");
  assert.deepEqual(result.layout?.map(edge => "reason" in edge && edge.reason), ["clipped", "invisible", "invisible", "invisible"]);
});

test("the opposite side of a narrow overlap is not the matching boundary", () => {
  const result = compareDesign(target, { ...shot, image: image(35), box: { ...box, x: 35 } });
  assert.equal(result.layout?.[0]?.delta, -15);
});

test("capture measures a live page, restores styles and isolates selector failures", {
  timeout: 60000,
  skip: !existsSync(chromium.executablePath()),
}, async () => {
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ viewport: { width: 100, height: 100 } });
    await page.setContent('<main style="position:absolute;left:22px;top:20px;width:20px;height:20px;overflow:hidden"><div style="margin-left:-2px;background:black;width:20px;height:20px"></div></main>');
    const before = await page.content();
    const results = await measureDesign(page, ["span", "main, div", "div"].map(selector => ({ ...target, selector })));
    assert.deepEqual(results.map(r => r.status), ["unmeasurable", "unmeasurable", "pass"]);
    assert.match(results[0]!.reason!, /found 0/);
    assert.match(results[1]!.reason!, /found 2/);
    assert.deepEqual(results[2]!.layout?.[0], { side: "left", reason: "clipped" });
    assert.equal(await page.content(), before);
    await page.setContent('<div style="padding:10px;font:20px sans-serif">Test</div>');
    const textReference = join(dir, "text.png");
    await page.screenshot({ path: textReference });
    const [text] = await measureDesign(page, [{ ...target, reference: textReference }]);
    assert.equal(text!.status, "pass");
    assert.ok(text!.layout![0]!.actual! > text!.box!.x);
    await page.setContent('<div style="width:20px;height:20px"></div>');
    const [transparent] = await measureDesign(page, [target]);
    assert.equal(transparent!.reason, "no measurable edges");
    await page.close();
    const failed = await measureDesign(page, [target, { ...target, id: "other" }]);
    assert.deepEqual(failed.map(r => [r.id, r.status]), [["card", "unmeasurable"], ["other", "unmeasurable"]]);
  } finally {
    await browser.close();
  }
});

test("Figma canvas coordinates are relative to the exported frame", () => {
  const source = {
    ...figma,
    frameOrigin: { x: -120, y: 80 },
    nodes: { "1:2": { ...box, x: -100, y: 100 } },
  };
  const result = compareDesign({ ...target, figma: source }, shot);
  assert.equal(result.status, "pass");
  assert.equal(result.layoutError, 0);
  assert.equal(source.nodes["1:2"].x, -100);
  const moved = compareDesign({ ...target, figma: source }, { ...shot, box: { ...box, x: 23 } });
  assert.equal(moved.layoutError, 3);
});

test("the runner sets the viewport before preparation and reports the saved screenshot", {
  skip: !existsSync(chromium.executablePath()),
  timeout: 60000,
}, () => {
  const script = join(dir, "capture.ts");
  writeFileSync(script, `
    export default async ({ measureDesign }) => measureDesign({
      state: "open", viewport: { width: 100, height: 100 },
      prepare: page => page.setContent('<div style="position:absolute;left:20vw;top:20vh;width:20px;height:20px;background:black"></div>'),
      targets: [{ id: "card", selector: "div", reference: ${JSON.stringify(reference)}, cssWidth: 100 }],
    });
  `);
  const run = spawnSync("bun", [join(import.meta.dirname, "../scripts/capture-runner.ts"), script, dir], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const [result] = JSON.parse(run.stdout);
  assert.equal(result.status, "pass");
  assert.equal(result.state, "open");
  assert.equal(result.viewportWidth, 100);
  assert.equal(compareDesign({ ...target, reference: join(dir, "open-100.png") }, shot).pixel?.changed, 0);
});
