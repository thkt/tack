import { hash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { closingFenceOf } from "../../_lib/issue.ts";
import type { Target, compareDesign } from "./design-diff.ts";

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
    const names = new Set<string>();
    for (const scene of scenes) {
      const { state, viewport, actions, origins, publish, targets } = scene;
      if (!name(state) || ![viewport?.width, viewport?.height].every(n => Number.isSafeInteger(n) && n > 0)
        || !text(actions) || typeof publish !== "boolean" || !Array.isArray(origins)
        || !origins.every(origin => /^(https?|wss?):\/\//.test(origin) && new URL(origin).origin === origin)
        || !Array.isArray(targets) || !targets.length || names.has(screenName(scene))) throw Error("Invalid or duplicate design scene");
      names.add(screenName(scene));
      const ids = new Set<string>();
      for (const target of targets) {
        const { id, reference, selector, version, cssWidth, figma, layoutTolerance = 1, threshold = 0.02, exclude = [] } = target;
        if (!text(id) || ids.has(id) || !name(reference) || !text(selector) || !text(version)
          || ![cssWidth, layoutTolerance, threshold].every(Number.isFinite) || cssWidth <= 0
          || layoutTolerance < 0 || threshold < 0 || threshold > 1
          || !Array.isArray(exclude) || !exclude.every(r => r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.width > 0 && r.height > 0)
          || (figma !== undefined && (!name(figma?.nodes) || !text(figma.url) || !text(figma.nodeId)))) {
          throw Error(`Invalid or duplicate design target in ${state}: ${id}`);
        }
        ids.add(id);
      }
    }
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
      read(reference);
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
    const { layoutTolerance = 1, threshold = 0.02 } = targets[i];
    const { layoutError, pixel } = result;
    if (result.layoutTolerance !== layoutTolerance || result.threshold !== threshold
      || layoutError === undefined || !Number.isFinite(layoutError) || !pixel || !(pixel.compared > 0)
      || !Number.isFinite(pixel.diffRatio) || (result.status === "pass") !== (layoutError <= layoutTolerance && pixel.diffRatio <= threshold)) {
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
