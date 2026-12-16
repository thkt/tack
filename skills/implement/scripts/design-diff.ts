import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import pixelmatch from "pixelmatch";

type Image = { width: number; height: number; data: Buffer };
const { PNG } = createRequire(import.meta.url)("pngjs") as {
  PNG: { sync: { read(bytes: Buffer): Image } };
};

export type Rect = { x: number; y: number; width: number; height: number };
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
  figma?: { url: string; version: string; nodeId: string; frameOrigin?: Pick<Rect, "x" | "y">; nodes: Record<string, Rect> };
};

export type Shot = {
  image: Buffer;
  viewportWidth: number;
  box: Rect;
  clip: Rect;
  hidden?: Buffer;
  text?: boolean;
};

const valid = (r: Rect) => r && [r.x, r.y, r.width, r.height].every(Number.isFinite)
  && r.width > 0 && r.height > 0;

const scaleRect = (r: Rect, scale: number) => ({
  x: r.x * scale, y: r.y * scale, width: r.width * scale, height: r.height * scale,
});

function resize(image: Image, width: number, height: number) {
  if (image.width === width && image.height === height) return image;
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const row = Math.floor((y + 0.5) * image.height / height);
    for (let x = 0; x < width; x++) {
      const col = Math.floor((x + 0.5) * image.width / width);
      data.writeUInt32LE(image.data.readUInt32LE((row * image.width + col) * 4), (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

function pixels(reference: Image, actual: Image, exclude: Rect[], scale: number) {
  const { width, height } = actual;
  const mask = Buffer.alloc(width * height * 4);
  pixelmatch(reference.data, actual.data, mask, width, height, { diffMask: true, includeAA: true });
  let compared = 0, changed = 0, left = width, top = height, right = 0, bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cx = (x + 0.5) / scale, cy = (y + 0.5) / scale;
      if (exclude.some(r => cx >= r.x && cx < r.x + r.width && cy >= r.y && cy < r.y + r.height)) continue;
      compared++;
      if (!mask[(y * width + x) * 4 + 3]) continue;
      changed++;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (!compared) throw Error("no comparison pixels");
  const bounds = changed ? scaleRect({ x: left, y: top, width: right - left, height: bottom - top }, 1 / scale) : null;
  return { compared, changed, diffRatio: changed / compared, bounds };
}

const sides = ["left", "right", "top", "bottom"] as const;
const edges = (r: Rect) => ({ left: r.x, right: r.x + r.width, top: r.y, bottom: r.y + r.height });

function pngLayout(reference: Image, actual: Image, shot: Shot, scale: number) {
  const { width, height } = actual;
  if (!shot.hidden) throw Error("missing hidden screenshot");
  const hidden = PNG.sync.read(shot.hidden);
  if (hidden.width !== width || hidden.height !== height) throw Error("hidden image size mismatch");
  const painted = (i: number) => actual.data.readUInt32LE(i * 4) !== hidden.data.readUInt32LE(i * 4);
  const visible = edges(shot.clip);
  const box = edges(shot.box);
  const ink = { ...box };
  if (shot.text) {
    ink.left = width;
    ink.top = height;
    ink.right = ink.bottom = 0;
    for (let i = 0; i < width * height; i++) {
      if (!painted(i)) continue;
      const x = i % width, y = Math.floor(i / width);
      ink.left = Math.min(ink.left, x);
      ink.top = Math.min(ink.top, y);
      ink.right = Math.max(ink.right, x + 1);
      ink.bottom = Math.max(ink.bottom, y + 1);
    }
  }
  return sides.map(side => {
    const horizontal = side === "top" || side === "bottom";
    const start = horizontal ? "left" : "top", end = horizontal ? "right" : "bottom";
    const direction = side === "left" || side === "top" ? 1 : -1;
    if (ink.left >= ink.right || ink.top >= ink.bottom) return { side, reason: "invisible" };
    const position = ink[side];
    const limit = horizontal ? height : width;
    const at = Math.round(position);
    if ((box[side] - visible[side]) * direction < 0 || at <= 0 || at >= limit) {
      return { side, reason: "clipped" };
    }
    const offsets: number[] = [];
    let seen = false;
    const from = Math.max(0, Math.ceil(Math.max(ink[start], visible[start])));
    const to = Math.min(horizontal ? width : height, Math.floor(Math.min(ink[end], visible[end])));
    for (let p = from; p < to; p++) {
      const index = (n: number) => horizontal ? n * width + p : p * width + n;
      const boundary = (image: Image, n: number) =>
        image.data.readUInt32LE(index(n - 1) * 4) !== image.data.readUInt32LE(index(n) * 4);
      if (!painted(index(direction === 1 ? at : at - 1)) || !boundary(actual, at)) continue;
      seen = true;
      for (let d = 0; d < limit; d++) {
        const match = [at - d, at + d].find(n => {
          if (n <= 0 || n >= limit || !boundary(reference, n)) return false;
          let alignment = 0;
          for (let c = 0; c < 4; c++) {
            const change = (image: Image, pos: number) =>
              image.data[index(pos) * 4 + c]! - image.data[index(pos - 1) * 4 + c]!;
            alignment += change(actual, at) * change(reference, n);
          }
          return alignment > 0;
        });
        if (match !== undefined) {
          offsets.push(match / scale - position / scale);
          break;
        }
      }
    }
    if (!offsets.length) return { side, reason: seen ? "no reference boundary" : "invisible" };
    offsets.sort((a, b) => Math.abs(a) - Math.abs(b));
    const delta = offsets[Math.floor(offsets.length / 2)]!;
    return { side, actual: position / scale, reference: position / scale + delta, delta };
  });
}

type Result = Pick<Target, "id" | "state" | "viewportWidth" | "selector" | "reference" | "cssWidth"> & {
  figma?: Omit<NonNullable<Target["figma"]>, "nodes">;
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
  const context = { state, id, viewportWidth, selector, reference: target.reference, cssWidth, layoutTolerance, threshold,
    figma: figma && { url: figma.url, version: figma.version, nodeId: figma.nodeId } };
  try {
    if (capture instanceof Error) throw capture;
    if (![state, id, selector, target.reference].every(s => typeof s === "string" && s.trim())
      || ![viewportWidth, cssWidth, layoutTolerance, threshold].every(Number.isFinite)
      || viewportWidth <= 0 || cssWidth <= 0 || viewportWidth !== capture.viewportWidth
      || layoutTolerance < 0 || threshold < 0 || threshold > 1 || !Array.isArray(exclude) || !exclude.every(valid)
      || !valid(capture.box) || !valid(capture.clip)) throw Error("invalid target or geometry");
    const actual = PNG.sync.read(capture.image);
    if (actual.width !== viewportWidth) throw Error("expected CSS pixel screenshot");
    const reference = PNG.sync.read(readFileSync(target.reference));
    if (Math.round(reference.height * actual.width / reference.width) !== actual.height) throw Error("image aspect ratio mismatch");
    const normalized = resize(reference, actual.width, actual.height);
    const scale = viewportWidth / cssWidth;
    const pixel = pixels(normalized, actual, exclude, scale);
    const box = scaleRect(capture.box, 1 / scale);
    let layout;
    if (figma !== undefined) {
      const bounds = figma.nodes?.[figma.nodeId];
      const { x, y } = figma.frameOrigin ?? { x: 0, y: 0 };
      if (!figma.url?.trim() || !figma.version?.trim() || !figma.nodeId?.trim() || !valid(bounds)
        || !Number.isFinite(x) || !Number.isFinite(y)) {
        throw Error("missing Figma source or node");
      }
      const node = { ...bounds, x: bounds.x - x, y: bounds.y - y };
      layout = (["x", "y", "width", "height"] as const).map(side =>
        ({ side, reference: node[side], actual: box[side], delta: box[side] - node[side] }));
    } else {
      layout = pngLayout(normalized, actual, capture, scale);
    }
    const measured = layout.flatMap(edge => edge.delta === undefined ? [] : [Math.abs(edge.delta)]);
    if (!measured.length) return { ...context, pixel, box, layout, status: "unmeasurable", reason: "no measurable edges" };
    const layoutError = Math.max(...measured);
    const status = layoutError <= layoutTolerance && pixel.diffRatio <= threshold ? "pass" : "exceeded";
    return { ...context, pixel, box, layout, layoutError, status };
  } catch (error) {
    return { ...context, status: "unmeasurable", reason: String(error) };
  }
}
