import { hash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closingFenceOf } from "../../_lib/issue.ts";
import { isCaptureMedia } from "./media.ts";
import type { Rect, Target, compareDesign } from "./design-diff.ts";

export const designContext = "The coordinator provides references outside the checkout. Compare the entire viewport screenshot with the entire reference. cssWidth is the full reference width in CSS pixels. The selector identifies an element for layout measurement, never a crop. publish controls PR attachments only.";

type Input = Omit<Target, "state" | "viewportWidth" | "figma"> & {
  version: string;
  figma?: Omit<NonNullable<Target["figma"]>, "nodes" | "version"> & { nodes: string };
};

export type Scene = {
  state: string;
  viewport: { width: number; height: number };
  actions: string;
  origins: string[];
  publish: boolean;
  targets: Input[];
};

const name = (value: unknown) => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value);
const text = (value: unknown) => typeof value === "string" && value.trim().length > 0;
export const screenName = ({ state, viewport }: Pick<Scene, "state" | "viewport">) => `${state}-${viewport.width}.png`;
export const fingerprint = (value: unknown) => hash("sha256", JSON.stringify(value));

export const validRect = (r: Rect) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite)
  && r.width > 0 && r.height > 0;

export const limitsOf = ({ layoutTolerance = 1, threshold = 0.02 }: Pick<Target, "layoutTolerance" | "threshold">) =>
  ({ layoutTolerance, threshold });

export const designStatus = (layoutError: number, diffRatio: number, limits: ReturnType<typeof limitsOf>) =>
  layoutError <= limits.layoutTolerance && diffRatio <= limits.threshold ? "pass" : "exceeded";

function validTarget(target: Input) {
  const { id, reference, selector, version, cssWidth, figma, exclude = [] } = target;
  const { layoutTolerance, threshold } = limitsOf(target);
  return [id, selector, version].every(text) && name(reference) && reference.toLowerCase().endsWith(".png")
    && [cssWidth, layoutTolerance, threshold].every(Number.isFinite) && cssWidth > 0
    && layoutTolerance >= 0 && threshold >= 0 && threshold <= 1
    && Array.isArray(exclude) && exclude.every(validRect)
    && (figma === undefined || (name(figma?.nodes) && text(figma.url) && text(figma.nodeId)));
}

function validOrigin(origin: string) {
  const url = URL.parse(origin);
  return url !== null && url.origin === origin && ["http:", "https:", "ws:", "wss:"].includes(url.protocol);
}

function validateScene({ state, viewport, actions, origins, publish, targets }: Scene) {
  if (!name(state) || ![viewport?.width, viewport?.height].every(n => Number.isSafeInteger(n) && n > 0)
    || !text(actions) || typeof publish !== "boolean") throw Error("Invalid design scene");
  if (!Array.isArray(origins) || !origins.every(validOrigin)) throw Error("Invalid origins in " + state);
  if (!Array.isArray(targets) || !targets.length || !targets.every(validTarget)
    || new Set(targets.map(t => t.id)).size !== targets.length) throw Error("Invalid or duplicate design target in " + state);
}

export function designOf(body: string): Scene[] | undefined {
  const lines = body.split(/\r?\n/);
  let media = false;
  let scenes: Scene[] | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^ {0,3}#{1,2}(?:\s|$)/.test(line)) media = /^ {0,3}##\s+必要媒体(?:\s+#+)?\s*$/.test(line);
    const close = closingFenceOf(line);
    if (!close) continue;
    const start = ++i;
    while (i < lines.length && !close.test(lines[i])) i++;
    if (!media || !/^(`{3,}|~{3,})\s*design\s*$/.test(line.trim())) continue;
    if (scenes || i === lines.length) throw Error("Expected one closed design block under 必要媒体");
    scenes = JSON.parse(lines.slice(start, i).join("\n"));
    if (!Array.isArray(scenes) || !scenes.length) throw Error("Missing design scenes");
    scenes.forEach(validateScene);
    if (new Set(scenes.map(screenName)).size !== scenes.length) throw Error("Duplicate design scene");
  }
  return scenes;
}

export type Job = Omit<Scene, "targets"> & { targets: Target[] };

function designInputs(dir: string, scenes: Scene[]) {
  const root = join(dir, "design");
  if (!lstatSync(root).isDirectory()) throw Error("Expected a local design directory");
  const files = new Map<string, string>();
  const read = (file: string) => {
    const path = join(root, file);
    if (!lstatSync(path).isFile()) throw Error(`Invalid design input: ${file}`);
    const data = readFileSync(path);
    files.set(file, hash("sha256", data));
    return data;
  };
  const jobs: Job[] = scenes.map(scene => ({
    ...scene,
    targets: scene.targets.map(({ reference, figma, version, ...target }) => {
      if (!isCaptureMedia(reference, read(reference))) throw Error("Invalid reference PNG: " + reference);
      const nodes = figma && JSON.parse(read(figma.nodes).toString());
      if (figma && nodes.version !== version) throw Error(`Node version mismatch: ${target.id}`);
      return {
        ...target, state: scene.state, viewportWidth: scene.viewport.width, reference: join(root, reference),
        figma: figma && { ...figma, version, nodes: nodes.nodes },
      };
    }),
  }));
  return { jobs, digest: fingerprint([scenes, [...files]]) };
}

export function startDesign(dir: string, output: string, scenes: Scene[]) {
  const input = designInputs(dir, scenes);
  const folder = output + "-design";
  mkdirSync(folder);
  writeFileSync(join(folder, "inputs.json"), JSON.stringify(input));
  return folder;
}

export function designReport(dir: string, output: string, scenes: Scene[]) {
  const folder = output + "-design";
  const input = designInputs(dir, scenes);
  if (JSON.stringify(input) !== readFileSync(join(folder, "inputs.json"), "utf8")) throw Error("Design inputs changed");
  const results: ReturnType<typeof compareDesign>[] = JSON.parse(readFileSync(join(folder, "results.json"), "utf8"));
  const targets = input.jobs.flatMap(scene => scene.targets);
  if (!Array.isArray(results) || results.length !== targets.length || targets.some(({ state, viewportWidth, id }, i) => {
    const result = results[i];
    return result?.state !== state || result.viewportWidth !== viewportWidth || result.id !== id;
  })) throw Error("Missing, duplicated or unexpected design results");
  const missing = results.filter(r => r.status !== "pass" && r.status !== "exceeded");
  if (missing.length) throw Error(JSON.stringify(missing.map(({ state, viewportWidth, id, reason }) => ({ state, viewportWidth, id, reason }))));
  for (const [i, result] of results.entries()) {
    const limits = limitsOf(targets[i]);
    const { layoutError, pixel } = result;
    if (result.layoutTolerance !== limits.layoutTolerance || result.threshold !== limits.threshold
      || layoutError === undefined || !Number.isFinite(layoutError) || !pixel || !(pixel.compared > 0)
      || !Number.isFinite(pixel.diffRatio) || result.status !== designStatus(layoutError, pixel.diffRatio, limits)) {
      throw Error(`Invalid measurement for ${result.state}/${result.viewportWidth}/${result.id}`);
    }
  }
  const exceeded = results.filter(r => r.status === "exceeded").map(r => ({
    state: r.state, viewportWidth: r.viewportWidth, id: r.id, selector: r.selector,
    layout: r.layout, layoutError: r.layoutError, layoutTolerance: r.layoutTolerance, pixel: r.pixel, threshold: r.threshold,
  }));
  const images = scenes.map(scene => {
    const file = join(folder, screenName(scene));
    if (!lstatSync(file).isFile()) throw Error("Missing implementation screenshot");
    return hash("sha256", readFileSync(file));
  });
  return { digest: fingerprint([input.digest, results, images]), exceeded };
}
