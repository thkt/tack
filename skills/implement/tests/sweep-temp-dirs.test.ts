/// <reference types="node" />
import assert from "node:assert/strict";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { sweepAgeOf, sweepPlacesOf, sweepTempDirs } from "../scripts/sweep-temp-dirs.ts";

const HOUR_MS = 60 * 60 * 1000;

const withRoot = (body: (root: string) => void): void => {
  const root = mkdtempSync(join(tmpdir(), "sweep-test-"));
  try {
    body(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
};

const placeIn = (root: string, name = "place"): string => {
  const place = join(root, name);
  mkdirSync(place);
  return place;
};

const tempDirIn = (place: string, name: string): string => {
  const dir = join(place, name);
  mkdirSync(join(dir, "inner"), { recursive: true });
  writeFileSync(join(dir, "inner", "file.txt"), "content\n");
  return dir;
};

const hoursAfterBirth = (path: string, hours: number): number => lstatSync(path).birthtimeMs + hours * HOUR_MS;

const ownerOf = (path: string): number => lstatSync(path).uid;

test("a directory with contents named with a 6-character suffix and one named with a UUID suffix are both removed 25 hours after their creation", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const short = tempDirIn(place, "launch-AbC123");
    const uuid = tempDirIn(place, "bun-test-0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b");
    sweepTempDirs({ places: [place], now: hoursAfterBirth(short, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(short) });
    assert.equal(existsSync(short), false);
    assert.equal(existsSync(uuid), false);
  });
});

test("a directory named with a 6-character suffix stays 23 hours after its creation", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const dir = tempDirIn(place, "launch-AbC123");
    sweepTempDirs({ places: [place], now: hoursAfterBirth(dir, 23), ageMs: 24 * HOUR_MS, uid: ownerOf(dir) });
    assert.equal(existsSync(dir), true);
  });
});

test("a file, a symlink to a directory, a directory whose name starts with -, and directories without a 6-character or UUID suffix all stay 25 hours after creation, and the symlink's target stays too", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const target = tempDirIn(root, "target");
    writeFileSync(join(place, "file-AbC123"), "content\n");
    symlinkSync(target, join(place, "link-AbC123"));
    const names = ["-Users-x-AbC123", "uv-cache", "rev7", "com.docker.AbC123", "done-gate-AbC12", "done-gate-AbC1234"];
    for (const name of names) tempDirIn(place, name);
    sweepTempDirs({ places: [place], now: hoursAfterBirth(place, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(place) });
    for (const name of ["file-AbC123", "link-AbC123", ...names]) {
      assert.equal(lstatSync(join(place, name), { throwIfNoEntry: false }) !== undefined, true, `${name} stays`);
    }
    assert.equal(existsSync(join(target, "inner", "file.txt")), true);
  });
});

test("a directory owned by another uid stays 25 hours after its creation", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const dir = tempDirIn(place, "launch-AbC123");
    sweepTempDirs({ places: [place], now: hoursAfterBirth(dir, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(dir) + 1 });
    assert.equal(existsSync(dir), true);
  });
});

test("a missing place listed first is skipped without throwing, and the old directory in the next place is removed", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const dir = tempDirIn(place, "launch-AbC123");
    const sweep = { places: [join(root, "missing"), place], now: hoursAfterBirth(dir, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(dir) };
    assert.doesNotThrow(() => sweepTempDirs(sweep));
    assert.equal(existsSync(dir), false);
  });
});

test("a place whose entries cannot be looked up is skipped without throwing, and the old directory in the next place is removed", () => {
  withRoot((root) => {
    const unsearchable = placeIn(root, "unsearchable");
    tempDirIn(unsearchable, "launch-AbC123");
    const place = placeIn(root);
    const dir = tempDirIn(place, "launch-AbC123");
    chmodSync(unsearchable, 0o444);
    try {
      const sweep = { places: [unsearchable, place], now: hoursAfterBirth(dir, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(dir) };
      assert.doesNotThrow(() => sweepTempDirs(sweep));
      assert.equal(existsSync(dir), false);
    } finally {
      chmodSync(unsearchable, 0o755);
    }
  });
});

test("a directory holding an unreadable directory stays without throwing, and the next old directory is removed", () => {
  withRoot((root) => {
    const place = placeIn(root);
    const locked = tempDirIn(place, "aaa-AbC123");
    const unreadable = join(locked, "inner");
    const next = tempDirIn(place, "zzz-AbC123");
    chmodSync(unreadable, 0o000);
    try {
      const sweep = { places: [place], now: hoursAfterBirth(next, 25), ageMs: 24 * HOUR_MS, uid: ownerOf(next) };
      assert.doesNotThrow(() => sweepTempDirs(sweep));
      assert.equal(existsSync(locked), true);
      assert.equal(existsSync(next), false);
    } finally {
      chmodSync(unreadable, 0o755);
    }
  });
});

test("the places are /private/tmp and /private/tmp/claude/claude-<uid> when LAUNCH_SWEEP_PLACES is unset, its non-empty :-separated parts when set, and none when empty", () => {
  assert.deepEqual(sweepPlacesOf(undefined, 501), ["/private/tmp", "/private/tmp/claude/claude-501"]);
  assert.deepEqual(sweepPlacesOf("/a:/b", 501), ["/a", "/b"]);
  assert.deepEqual(sweepPlacesOf("", 501), []);
});

test("the age threshold is 24 hours when LAUNCH_SWEEP_AGE_MS is unset or not all digits, and its value in milliseconds when all digits", () => {
  assert.equal(sweepAgeOf(undefined), 24 * HOUR_MS);
  assert.equal(sweepAgeOf("1h"), 24 * HOUR_MS);
  assert.equal(sweepAgeOf("0"), 0);
});
