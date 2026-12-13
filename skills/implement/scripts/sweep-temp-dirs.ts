/// <reference types="node" />
import { lstatSync, readdirSync, rmSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

const DAY_MS = 24 * 60 * 60 * 1000;

const TEMP_DIR_NAME = /-([A-Za-z0-9]{6}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

interface Sweep {
  places: readonly string[];
  now: number;
  ageMs: number;
  uid: number;
}

export const sweepPlacesOf = (value: string | undefined): string[] =>
  (value ?? "").split(":").filter((place) => place !== "");

export const sweepAgeOf = (value: string | undefined): number =>
  value !== undefined && /^\d+$/.test(value) ? Number(value) : DAY_MS;

const namesIn = (place: string): string[] => {
  try {
    return readdirSync(place);
  } catch {
    return [];
  }
};

const isStaleTempDir = (path: string, { now, ageMs, uid }: Sweep): boolean => {
  const stat = lstatSync(path);
  return stat.isDirectory() && stat.uid === uid && stat.birthtimeMs > 0 && now - stat.birthtimeMs > ageMs;
};

export function sweepTempDirs(sweep: Sweep = {
  places: sweepPlacesOf(process.env.LAUNCH_SWEEP_PLACES),
  ageMs: sweepAgeOf(process.env.LAUNCH_SWEEP_AGE_MS),
  now: Date.now(),
  uid: userInfo().uid,
}): void {
  for (const place of sweep.places) {
    for (const name of namesIn(place)) {
      if (name.startsWith("-") || !TEMP_DIR_NAME.test(name)) continue;
      const path = join(place, name);
      try {
        if (isStaleTempDir(path, sweep)) rmSync(path, { recursive: true, force: true });
      } catch {
        continue;
      }
    }
  }
}
