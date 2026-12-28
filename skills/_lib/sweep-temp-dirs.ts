import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;
const FINISHED = ".finished";
const created = new Map<string, { id: string; managed: boolean }>();

export const sweepPlacesOf = (value: string | undefined): string[] =>
  (value ?? "").split(":").filter((place) => place !== "");

export const sweepAgeOf = (value: string | undefined): number =>
  value !== undefined && /^\d+$/.test(value) ? Number(value) : DAY_MS;

const places = () => sweepPlacesOf(process.env.LAUNCH_SWEEP_PLACES);

function privateRoot(place: string, uid: number, create: boolean) {
  const root = join(place, `.tack-${uid}`);
  if (create) mkdirSync(root, { recursive: true, mode: 0o700 });
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== uid || (stat.mode & 0o077) !== 0)
    throw new Error(`Not a private tack directory: ${root}`);
  return root;
}

function identity(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isDirectory()
    ? `${stat.dev}:${stat.ino}:${stat.birthtimeMs}`
    : null;
}

export function trackNewDirectory(scope: DisposableStack, path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })) return;
  return () => {
    const id = identity(path);
    if (!id) return;
    scope.defer(() => {
      try {
        if (identity(path) === id)
          rmSync(path, { recursive: true, force: true });
      } catch (error) {
        console.warn("Cannot clean temporary directory:", error);
      }
    });
  };
}

export function createTempDir(prefix: string, parent = tmpdir()) {
  const managed = places().some((place) => {
    try {
      return realpathSync(place) === realpathSync(parent);
    } catch {
      return false;
    }
  });
  const root = managed ? privateRoot(parent, userInfo().uid, true) : parent;
  const path = mkdtempSync(join(root, prefix));
  const id = identity(path);
  if (!id) throw new Error(`Cannot identify temporary directory: ${path}`);
  created.set(path, { id, managed });
  return path;
}

export function removeTempDir(path: string) {
  const record = created.get(path);
  created.delete(path);
  if (!record || identity(path) !== record.id) return;
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (error) {
    if (record.managed)
      writeFileSync(path + FINISHED, record.id, { flag: "wx", mode: 0o600 });
    throw error;
  }
}

export function cleanupOnExit() {
  for (const path of created.keys()) {
    try {
      removeTempDir(path);
    } catch {
      continue;
    }
  }
}

function sweepFinished(
  root: string,
  name: string,
  uid: number,
  cutoff: number,
) {
  if (!name.endsWith(FINISHED)) return;
  const dir = name.slice(0, -FINISHED.length);
  if (!dir || dir === "." || dir === "..") return;
  try {
    const file = join(root, name);
    const path = join(root, dir);

    const record = lstatSync(file);
    if (
      !record.isFile() ||
      record.uid !== uid ||
      record.mtimeMs >= cutoff ||
      lstatSync(path).uid !== uid ||
      readFileSync(file, "utf8") !== identity(path)
    )
      return;
    rmSync(path, { recursive: true, force: true });
    unlinkSync(file);
  } catch {}
}

export function sweepTempDirs() {
  const uid = userInfo().uid;
  const cutoff = Date.now() - sweepAgeOf(process.env.LAUNCH_SWEEP_AGE_MS);
  for (const place of places()) {
    try {
      const root = privateRoot(place, uid, false);
      for (const name of readdirSync(root))
        sweepFinished(root, name, uid, cutoff);
    } catch {
      continue;
    }
  }
}
