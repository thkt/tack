import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { chromium } from "playwright";
import { designOf, type Scene } from "../scripts/design-plan.ts";
import { assertStopped, assertSucceeded, CLEAN_REVIEWS, fakeGh, fakeRounds, fixture, IMPLEMENTED, fakeCapture, bodyText, writeBody, originBranchOf, roundCalls,
  ISSUE_REPLY, launchPathOf, launchRecord, planCapture, prepare, REPAIRED, run, runLaunch,
  useLaunchFixture, worktreeOf, type Fixture } from "./_launch-fixture.ts";

useLaunchFixture();

const { PNG } = createRequire(import.meta.url)("pngjs");
const target = { id: "card", selector: "div", reference: "card.png", version: "v1", cssWidth: 100 };
const scene = {
  state: "open", viewport: { width: 100, height: 100 }, actions: "Open card", origins: [], publish: true,
  targets: [target, { ...target, id: "label", selector: "#card" }],
};
const designBlock = (scenes: unknown) => "\n\n```design\n" + JSON.stringify(scenes) + "\n```";
const body = (scenes: unknown) => ISSUE_REPLY.body + designBlock(scenes);
const live = { skip: !existsSync(chromium.executablePath()) };
const env = { LAUNCH_CAPTURE_ADAPTER: "" };
const execute = (f: Fixture) => runLaunch(f, {}, env);
const assets = (f: Fixture) => join(dirname(launchPathOf(f)), "design");
const planDesign = (f: Fixture, source: string) => writeFileSync(join(dirname(launchPathOf(f)), "design-capture.ts"), source);
const stored = (f: Fixture) => launchRecord(worktreeOf(f));
const last = (f: Fixture) => (stored(f).captures as { output: string; outcome: string }[]).at(-1)!;

function image(x: number) {
  const data = Buffer.alloc(40000, 255);
  for (let y = 20; y < 40; y++) data.fill("000000ff", (100 * y + x) * 4, (100 * y + x + 20) * 4, "hex");
  return PNG.sync.write({ width: 100, height: 100, data });
}

const script = (x: string, id = "card") => `
import { existsSync } from "node:fs";
export default async ({page}) => {
  await page.setContent('<div id="${id}" style="position:absolute;top:20px;left:' + (${x}) + 'px;width:20px;height:20px;background:black"></div>');
};`;

function setup(source: string, scenes: Scene[] = [scene]) {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: body(scenes) });
  assertSucceeded(prepare(f, { restrictions: { no_publish: true } }));
  planDesign(f, source);
  mkdirSync(assets(f));
  writeFileSync(join(assets(f), "card.png"), image(20));
  const files = { "screen.html": "<div></div>", "package.json": JSON.stringify({ scripts: { "check:feedback": "echo checked" } }), "bun.lock": "{}" };
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, files }], continue: [{ ...REPAIRED, files: { "fixed.txt": "done" } }, REPAIRED, REPAIRED], ...CLEAN_REVIEWS });
  return f;
}

test("a design block opts in regardless of heading", () => {
  const block = designBlock([scene]);
  assert.deepEqual(designOf(block), [scene]);
  assert.deepEqual(designOf("## 検証" + block), [scene]);
  assert.deepEqual(designOf("## 必要媒体" + block), [scene]);
  assert.equal(designOf("## 必要媒体\n- screenshot"), undefined);
  assert.equal(designOf("````md" + block + "\n````"), undefined);
  assert.throws(() => designOf(block + "\n## 検証" + block));
  assert.throws(() => designOf(block.slice(0, -3)));
});

test("design scenes and targets must be valid and unique", () => {
  assert.throws(() => designOf(body([scene, scene])));
  assert.throws(() => designOf(body([{ ...scene, targets: [{ ...target, reference: "notes.txt" }] }])));
  assert.throws(() => designOf(body([{ ...scene, targets: [{ ...target, externalSource: {} }] }])));
  assert.throws(() => designOf(body([{ ...scene, targets: [{ ...target, threshold: 2 }] }])));
  assert.throws(() => designOf(body([{ ...scene, targets: [{ ...target, exclude: [{}] }] }])));
  assert.throws(() => designOf(body([{ ...scene, targets: [target, target] }])));
  assert.throws(() => designOf(body([{ ...scene, origins: ["https://user:pass@example.com"] }])));
});

test("review requires every result and publishes only approved implementation images", live, () => {
  const f = setup(script("20"), [scene, { ...scene, state: "private", publish: false }]);
  assert.equal(assertSucceeded(execute(f)).verdict, "accepted");
  const { output } = last(f);
  assert.deepEqual(readdirSync(output), ["open-100.png"]);
  const path = join(output + "-design", "results.json");
  const results = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(results.length, 4);
  const review = () => run(f, { action: "review", worktree: worktreeOf(f) });
  for (const invalid of [results.slice(1), [results[0], results[0], ...results.slice(2)]]) {
    writeFileSync(path, JSON.stringify(invalid));
    assertStopped(review(), "not-captured");
  }
  writeFileSync(path, JSON.stringify(results));
  writeFileSync(join(assets(f), "card.png"), image(23));
  assertStopped(review(), "not-captured");
  assertStopped(execute(f), "design-limit");
});

test("one exceeded target repairs once then checks, captures and reviews", live, () => {
  const f = setup(script('existsSync("fixed.txt") ? 20 : 23'), [{ ...scene, targets: [{ ...target, layoutTolerance: 4 }, scene.targets[1]] }]);
  const result = assertSucceeded(execute(f));
  assert.deepEqual((result.steps as { action: string }[]).map(s => s.action), ["implement", "capture", "continue", "capture", "review"]);
  assert.equal(stored(f).design_fixes, 1);
  assert.deepEqual((stored(f).checks as { outcome: string }[]).map(c => c.outcome), ["passed", "passed"]);
  assert.equal(result.verdict, "accepted");
});

test("a missing target takes priority over excess and recovery remeasures", live, () => {
  const f = setup(script("23", "other"));
  assert.match(String(assertStopped(execute(f), "design-unavailable").detail), /label/);
  assert.equal(stored(f).design_fixes, undefined);
  assert.equal(stored(f).reviews, undefined);
  planDesign(f, script("20"));
  assert.equal(assertSucceeded(execute(f)).verdict, "accepted");
});

test("three completed repairs survive resume and a capture failure consumes none", live, () => {
  const f = setup('export default async ({page}) => page.goto("https://denied.invalid/")');
  assert.match(String(assertStopped(execute(f), "design-unavailable").detail), /denied.invalid/);
  assert.equal(stored(f).design_fixes, undefined);
  planDesign(f, script("23"));
  assert.match(String(assertStopped(execute(f), "design-limit").detail), /layoutError/);
  assertStopped(execute(f), "design-limit");
  assert.equal(stored(f).design_fixes, 3);
  assert.equal(stored(f).reviews, undefined);
  assert.equal((stored(f).captures as unknown[]).length, 5);
});

test("ordinary local capture still uses browser and output without design inputs", live, () => {
  const f = fixture();
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(prepare(f, { restrictions: { no_publish: true, capture_required: true } }));
  planCapture(f, `export default async ({ browser, output }) => {
    const page = await browser.newPage();
    await page.setContent("<button>Open</button>");
    await page.screenshot({ path: output + "/ordinary.png" });
  }`);
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, files: { "screen.html": "<div></div>" } }], ...CLEAN_REVIEWS });
  assert.equal(assertSucceeded(execute(f)).verdict, "accepted");
  assert.deepEqual(readdirSync(last(f).output), ["ordinary.png"]);
  assert.equal(existsSync(last(f).output + "-design"), false);
});

test("start and agreement enable comparison without --capture, with no publication", live, () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: body([{ ...scene, targets: [target], publish: false }]) });
  const args = (result: Record<string, unknown>) => (result.next as { args: string[] }).args;
  const plan = assertSucceeded(run(f, ["start", "42", "--repo", f.repo, "--no-publish"]));
  const pause = assertSucceeded(run(f, args(plan)));
  assert.equal(pause.capture_script, join(dirname(launchPathOf(f)), "design-capture.ts"));
  planDesign(f, script("20"));
  mkdirSync(assets(f));
  writeFileSync(join(assets(f), "card.png"), image(20));
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, files: { "screen.html": "<div></div>" } }], ...CLEAN_REVIEWS });
  const result = assertSucceeded(run(f, args(pause), env));
  assert.equal(result.verdict, "accepted");
  assert.equal(result.body, undefined);
  assert.equal(originBranchOf(f), null);
  assert.deepEqual(readdirSync(last(f).output), []);
});

function adapter(f: Fixture, status: "pass" | "exceeded" | "unmeasurable") {
  const results = scene.targets.map(({ id }) => ({
    state: scene.state, viewportWidth: 100, id, status, layoutError: status === "pass" ? 0 : 3,
    layoutTolerance: 1, threshold: 0.02, pixel: { diffRatio: 0, compared: 10000, changed: 0 },
  }));
  fakeCapture(f, `cp "$LOGS/card.png" "$last/open-100.png"
echo '${JSON.stringify(results)}' > "$last/results.json"`);
  writeFileSync(join(f.logs, "card.png"), image(20));
}

test("a completed repair survives a stop for remeasurement without spending a retry", () => {
  const f = setup(script("23"));
  adapter(f, "exceeded");
  assertSucceeded(run(f, { action: "implement", worktree: worktreeOf(f) }));
  fakeGh(f, { ...ISSUE_REPLY, body: body([{ ...scene, actions: "Different action" }]) });
  assertStopped(run(f, { action: "capture", worktree: worktreeOf(f) }), "requirements-changed");
  fakeGh(f, { ...ISSUE_REPLY, body: body([scene]) });
  const exceeded = assertStopped(run(f, { action: "capture", worktree: worktreeOf(f) }), "design-exceeded");
  assertStopped(run(f, { action: "review", worktree: worktreeOf(f) }), "not-captured");
  assertSucceeded(run(f, { action: "continue", worktree: worktreeOf(f) }));
  assert.equal(stored(f).design_fixes, 1);
  const prompt = readFileSync(join(f.logs, "continue-0-stdin"), "utf8");
  const data = prompt.match(/DESIGN_DIFF_BEGIN\n(.*)\nDESIGN_DIFF_END/)?.[1];
  assert.ok(data);
  assert.deepEqual(JSON.parse(data), JSON.parse(String(exceeded.detail)));
  adapter(f, "unmeasurable");
  assertStopped(runLaunch(f), "design-unavailable");
  assert.equal(stored(f).design_fixes, 1);
  adapter(f, "exceeded");
  assertStopped(runLaunch(f), "design-limit");
  assert.equal(stored(f).design_fixes, 3);
  assert.deepEqual(roundCalls(f).map(c => c.role), ["implement", "continue", "continue", "continue"]);
});

test("draft body uses only approved media and refuses changed evidence", () => {
  const f = fixture();
  fakeGh(f, { ...ISSUE_REPLY, body: body([scene]) });
  assertSucceeded(prepare(f));
  planDesign(f, script("20"));
  mkdirSync(assets(f));
  writeFileSync(join(assets(f), "card.png"), image(20));
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, files: { "screen.html": "<div></div>" } }], ...CLEAN_REVIEWS });
  adapter(f, "pass");
  assert.equal(assertSucceeded(runLaunch(f)).verdict, "accepted");
  const draft = bodyText(f);
  assert.match(draft, /open-100.png/);
  assert.doesNotMatch(draft, /card.png|results.json|inputs.json/);
  const path = join(last(f).output + "-design", "results.json");
  const original = readFileSync(path);
  writeFileSync(path, "[]");
  assertStopped(writeBody(f), "not-accepted");
  writeFileSync(path, original);
  writeFileSync(join(assets(f), "card.png"), image(22));
  assertStopped(writeBody(f), "not-accepted");
  assert.equal(originBranchOf(f), null);
});

test("a design agreement cannot start comparison or review for a CLI-only change", () => {
  const f = setup(script("20"));
  fakeRounds(f, { implement: [{ ...IMPLEMENTED, files: { "cli.ts": "export {}" } }], ...CLEAN_REVIEWS });
  adapter(f, "pass");
  assertStopped(runLaunch(f), "design-no-screen");
  assert.equal(stored(f).captures, undefined);
  assert.equal(stored(f).reviews, undefined);
});

test("withdrawing design leaves CLI work free of old capture requirements and scripts", () => {
  const f = setup(script("20"));
  fakeGh(f, ISSUE_REPLY);
  assertSucceeded(run(f, { action: "agree", worktree: worktreeOf(f) }));
  fakeRounds(f, { implement: [IMPLEMENTED], ...CLEAN_REVIEWS });
  const result = assertSucceeded(runLaunch(f));
  assert.equal(result.verdict, "accepted");
  assert.equal(stored(f).captures, undefined);
});

test("missing design references stop a screen change before browser launch", () => {
  const f = setup(script("20"), [{ ...scene, targets: [{ ...target, reference: "missing.png" }] }]);
  assert.match(String(assertStopped(runLaunch(f), "design-unavailable").detail), /missing.png/);
  assert.equal(stored(f).captures, undefined);
});

test("a renamed text file cannot serve as a design PNG", () => {
  const f = setup(script("20"));
  writeFileSync(join(assets(f), "card.png"), "this is not a PNG file");
  adapter(f, "pass");
  assert.match(String(assertStopped(runLaunch(f), "design-unavailable").detail), /Invalid reference PNG/);
  assert.equal(stored(f).captures, undefined);
});
