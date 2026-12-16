import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import pixelmatch from "pixelmatch";

type Image = { width: number; height: number; data: Buffer };
const { PNG } = createRequire(import.meta.url)("pngjs") as {
  PNG: { sync: { read(bytes: Buffer): Image } };
};

export type Rect = { x: number; y: number; width: number; height: number };
type FigmaSource = {
  url: string;
  version: string;
  nodeId: string;
  frameOrigin?: Pick<Rect, "x" | "y">;
  nodes: Record<string, Rect>;
};

export type Target = {
  id: string;
  state: string;
  viewportWidth: number;
  selector: string;
  reference: string;
  cssWidth: number;
  layoutTolerance?: number;
  threshold?: number;
  exclude?: Rect[];
  figma?: FigmaSource;
};

export type Shot = {
  image: Buffer;
  viewportWidth: number;
  box: Rect;
  clip: Rect;
  hidden?: Buffer;
  text?: boolean;
};

const validRect = (r: Rect) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite)
  && r.width > 0 && r.height > 0;

const scaleRect = (r: Rect, scale: number) => ({
  x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale,
});

function rgbaPixels(data: Buffer) {
  return new Uint32Array(data.buffer, data.byteOffset, data.byteLength / 4);
}

function resize(image: Image, width: number, height: number) {
  if (image.width === width && image.height === height) return image;
  const source = rgbaPixels(image.data);
  const resized = new Uint32Array(width * height);
  const columns = Uint32Array.from({ length: width }, (_, x) => Math.floor((x + 0.5) * image.width / width));
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y + 0.5) * image.height / height);
    for (let x = 0; x < width; x++) {
      resized[y * width + x] = source[row * image.width + columns[x]];
    }
  }
  return { width, height, data: Buffer.from(resized.buffer) };
}

function pixelBounds({ width, height }: Image, matches: (index: number, x: number, y: number) => boolean) {
  let left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!matches(y * width + x, x, y)) continue;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  return left < right ? { x: left, y: top, width: right - left, height: bottom - top } : null;
}

function pixels(reference: Image, actual: Image, exclude: Rect[], scale: number) {
  const { width, height } = actual;
  const mask = Buffer.alloc(width * height * 4);
  let changed = pixelmatch(reference.data, actual.data, mask, width, height, { diffMask: true, includeAA: true });
  let compared = width * height;
  const excluded = exclude.map(edges);
  const bounds = pixelBounds(actual, (index, x, y) => {
    const different = mask[index * 4 + 3] !== 0;
    if (!excluded.length) return different;
    const cx = (x + 0.5) / scale, cy = (y + 0.5) / scale;
    if (!excluded.some(r => cx >= r.left && cx < r.right && cy >= r.top && cy < r.bottom)) return different;
    compared--;
    if (different) changed--;
    return false;
  });
  if (!compared) throw Error("no comparison pixels");
  return { compared, changed, diffRatio: changed / compared, bounds: bounds && scaleRect(bounds, 1 / scale) };
}

const sides = ["left", "right", "top", "bottom"] as const;
const edges = (r: Rect) => ({ left: r.x, right: r.x + r.width, top: r.y, bottom: r.y + r.height });

function nearestBoundary(reference: Image, actual: Image, index: (position: number) => number, at: number, limit: number) {
  const before = index(at - 1) * 4;
  const after = index(at) * 4;
  const gradient = [0, 1, 2, 3].map(c => actual.data[after + c] - actual.data[before + c]);
  const aligned = (position: number) => {
    const left = index(position - 1) * 4;
    const right = index(position) * 4;
    return gradient.reduce((sum, change, c) =>
      sum + change * (reference.data[right + c] - reference.data[left + c]), 0) > 0;
  };
  for (let distance = 0; distance < limit; distance++) {
    if (at - distance > 0 && aligned(at - distance)) return at - distance;
    if (distance > 0 && at + distance < limit && aligned(at + distance)) return at + distance;
  }
}

function pngLayout(reference: Image, actual: Image, shot: Shot, scale: number) {
  const { width, height } = actual;
  if (!shot.hidden) throw Error("missing hidden screenshot");
  const hidden = PNG.sync.read(shot.hidden);
  if (hidden.width !== width || hidden.height !== height) throw Error("hidden image size mismatch");
  const foreground = rgbaPixels(actual.data);
  const background = rgbaPixels(hidden.data);
  const painted = (index: number) => foreground[index] !== background[index];
  const visible = edges(shot.clip);
  const box = edges(shot.box);
  const bounds = shot.text ? pixelBounds(actual, painted) : shot.box;
  const ink = bounds && edges(bounds);
  return sides.map(side => {
    if (!ink) return { side, reason: "invisible" };
    const horizontal = side === "top" || side === "bottom";
    const start = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
    const leading = side === "left" || side === "top";
    const position = ink[side];
    const limit = horizontal ? height : width;
    const at = Math.round(position);
    const clipped = leading ? box[side] < visible[side] : box[side] > visible[side];
    if (clipped || at <= 0 || at >= limit) {
      return { side, reason: "clipped" };
    }
    const offsets: number[] = [];
    let visibleBoundary = false;
    const from = Math.max(0, Math.ceil(Math.max(ink[start], visible[start])));
    const to = Math.min(horizontal ? width : height, Math.floor(Math.min(ink[end], visible[end])));
    for (let p = from; p < to; p++) {
      const index = (n: number) => horizontal ? n * width + p : p * width + n;
      if (!painted(index(leading ? at : at - 1)) || foreground[index(at - 1)] === foreground[index(at)]) continue;
      visibleBoundary = true;
      const match = nearestBoundary(reference, actual, index, at, limit);
      if (match !== undefined) offsets.push(match / scale - position / scale);
    }
    if (!offsets.length) return { side, reason: visibleBoundary ? "no reference boundary" : "invisible" };
    offsets.sort((a, b) => Math.abs(a) - Math.abs(b));
    const delta = offsets[Math.floor(offsets.length / 2)]!;
    return { side, actual: position / scale, reference: position / scale + delta, delta };
  });
}

function figmaLayout(figma: FigmaSource, box: Rect) {
  const bounds = figma.nodes?.[figma.nodeId];
  const { x, y } = figma.frameOrigin ?? { x: 0, y: 0 };
  if (!figma.url?.trim() || !figma.version?.trim() || !figma.nodeId?.trim() || !validRect(bounds)
    || !Number.isFinite(x) || !Number.isFinite(y)) {
    throw Error("missing Figma source or node");
  }
  const node = { ...bounds, x: bounds.x - x, y: bounds.y - y };
  return (["x", "y", "width", "height"] as const).map(side =>
    ({ side, reference: node[side], actual: box[side], delta: box[side] - node[side] }));
}

type Result = Pick<Target, "id" | "state" | "viewportWidth" | "selector" | "reference" | "cssWidth"> & {
  figma?: Pick<FigmaSource, "url" | "version" | "nodeId">;
  layoutTolerance: number;
  threshold: number;
  status: "pass" | "exceeded" | "unmeasurable";
  reason?: string;
  pixel?: ReturnType<typeof pixels>;
  box?: Rect;
  layout?: { side: string; actual?: number; reference?: number; delta?: number; reason?: string }[];
  layoutError?: number;
};

export function compareDesign(target: Target, capture: Shot | Error): Result {
  const { state, id, viewportWidth, selector, figma, cssWidth, layoutTolerance = 1, threshold = 0.02, exclude = [] } = target;
  const context = {
    state, id, viewportWidth, selector, reference: target.reference, cssWidth, layoutTolerance, threshold,
    figma: figma && { url: figma.url, version: figma.version, nodeId: figma.nodeId },
  };
  try {
    if (capture instanceof Error) throw capture;
    if (![state, id, selector, target.reference].every(s => typeof s === "string" && s.trim())
      || ![viewportWidth, cssWidth, layoutTolerance, threshold].every(Number.isFinite)
      || viewportWidth <= 0 || cssWidth <= 0 || viewportWidth !== capture.viewportWidth
      || layoutTolerance < 0 || threshold < 0 || threshold > 1 || !Array.isArray(exclude) || !exclude.every(validRect)
      || !validRect(capture.box) || !validRect(capture.clip)) throw Error("invalid target or geometry");
    const actual = PNG.sync.read(capture.image);
    if (actual.width !== viewportWidth) throw Error("expected CSS pixel screenshot");
    const reference = PNG.sync.read(readFileSync(target.reference));
    if (Math.round(reference.height * actual.width / reference.width) !== actual.height) throw Error("image aspect ratio mismatch");
    const normalized = resize(reference, actual.width, actual.height);
    const scale = viewportWidth / cssWidth;
    const pixel = pixels(normalized, actual, exclude, scale);
    const box = scaleRect(capture.box, 1 / scale);
    const layout = figma === undefined
      ? pngLayout(normalized, actual, capture, scale)
      : figmaLayout(figma, box);
    const measured = layout.map(edge => edge.delta).filter(delta => delta !== undefined);
    if (!measured.length) return { ...context, pixel, box, layout, status: "unmeasurable", reason: "no measurable edges" };
    const layoutError = Math.max(...measured.map(Math.abs));
    const status = layoutError <= layoutTolerance && pixel.diffRatio <= threshold ? "pass" : "exceeded";
    return { ...context, pixel, box, layout, layoutError, status };
  } catch (error) {
    return { ...context, status: "unmeasurable", reason: String(error) };
  }
}
