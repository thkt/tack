import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  createTempDir,
  trackNewDirectory,
  removeTempDir,
  sweepAgeOf,
  sweepPlacesOf,
  sweepTempDirs,
} from "../../_lib/sweep-temp-dirs.ts";

const HOUR_MS = 60 * 60 * 1000;

function withPlace(body: (place: string) => void) {
  const place = mkdtempSync(join(tmpdir(), "sweep-test-"));
  const { LAUNCH_SWEEP_PLACES, LAUNCH_SWEEP_AGE_MS } = process.env;
  try {
    process.env.LAUNCH_SWEEP_PLACES = join(place, "missing") + ":" + place;
    delete process.env.LAUNCH_SWEEP_AGE_MS;
    body(place);
  } finally {
    for (const [key, value] of Object.entries({
      LAUNCH_SWEEP_PLACES,
      LAUNCH_SWEEP_AGE_MS,
    })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(place, { recursive: true, force: true });
  }
}

function leftAfterCleanup(place: string) {
  const dir = createTempDir("launch-proof-", place);
  const inner = join(dir, "inner");
  mkdirSync(inner);
  writeFileSync(join(inner, "file"), "test");
  chmodSync(inner, 0);
  try {
    assert.throws(() => removeTempDir(dir));
  } finally {
    chmodSync(inner, 0o700);
  }
  return dir;
}

function ageRecord(dir: string) {
  const old = new Date(Date.now() - 25 * HOUR_MS);
  utimesSync(dir + ".finished", old, old);
}

test("only completed tack directories with failed cleanup are retried after the waiting period", () => {
  withPlace((place) => {
    const failed = leftAfterCleanup(place);
    const active = createTempDir("launch-proof-", place);
    const unrelated = join(dirname(active), "backup-ABC123");
    mkdirSync(unrelated);
    sweepTempDirs();
    assert.ok(existsSync(failed));
    ageRecord(failed);
    sweepTempDirs();
    assert.ok(!existsSync(failed));
    assert.ok(!existsSync(failed + ".finished"));
    process.env.LAUNCH_SWEEP_AGE_MS = "0";
    sweepTempDirs();
    assert.ok(existsSync(active));
    assert.ok(existsSync(unrelated));
    removeTempDir(active);
    assert.ok(!existsSync(active));
    assert.ok(!existsSync(active + ".finished"));
  });
});

test("a replacement directory, symlink, or invalid completion record is left alone", () => {
  withPlace((place) => {
    for (const kind of ["directory", "symlink", "record"]) {
      const dir = leftAfterCleanup(place);
      if (kind === "record") writeFileSync(dir + ".finished", "invalid");
      else {
        renameSync(dir, dir + ".saved");
        if (kind === "directory") mkdirSync(dir);
        else symlinkSync(dir + ".saved", dir);
      }
      ageRecord(dir);
      sweepTempDirs();
      assert.ok(existsSync(dir), kind);
    }
  });
});

test("only the new directory observed after installation is removed", () => {
  withPlace((place) => {
    const existing = join(place, "existing");
    const linked = join(place, "linked");
    const replaced = join(place, "replaced");
    const created = join(place, "created");
    mkdirSync(existing);
    {
      using scope = new DisposableStack();
      trackNewDirectory(scope, existing)?.();
      const link = trackNewDirectory(scope, linked);
      symlinkSync(existing, linked);
      link?.();
      for (const path of [created, replaced]) {
        const installed = trackNewDirectory(scope, path);
        mkdirSync(path);
        installed?.();
      }
      renameSync(replaced, join(place, "moved"));
      mkdirSync(replaced);
      assert.ok(existsSync(created));
    }
    assert.ok(!existsSync(created));
    assert.ok(existsSync(existing));
    assert.ok(existsSync(linked));
    assert.ok(existsSync(replaced));
  });
});

test("immediate cleanup ignores unregistered paths and replaced scratch directories", () => {
  withPlace((place) => {
    const dir = createTempDir("launch-proof-", place);
    renameSync(dir, dir + ".saved");
    mkdirSync(dir);
    removeTempDir(dir);
    removeTempDir(dir);
    assert.ok(existsSync(dir));
    removeTempDir(dir + ".saved");
    assert.ok(existsSync(dir + ".saved"));
  });
});

test("a symlink or shared directory cannot serve as the private tack root", () => {
  withPlace((place) => {
    const root = join(place, `.tack-${userInfo().uid}`);
    const create = () => createTempDir("launch-proof-", place);
    symlinkSync(place, root);
    assert.throws(create, /Not a private tack directory/);
    rmSync(root);
    mkdirSync(root);
    chmodSync(root, 0o755);
    assert.throws(create, /Not a private tack directory/);
    chmodSync(root, 0o700);
    const dir = create();
    assert.equal(dirname(dir), root);
    removeTempDir(dir);
  });
});

test("unconfigured parents retain normal immediate cleanup", () => {
  withPlace((place) => {
    delete process.env.LAUNCH_SWEEP_PLACES;
    const dir = createTempDir("launch-proof-", place);
    assert.equal(dirname(dir), place);
    removeTempDir(dir);
    assert.ok(!existsSync(dir));
  });
});

test("only explicitly configured places are swept, never shared temporary roots by default", () => {
  assert.deepEqual(sweepPlacesOf(undefined), []);
  assert.deepEqual(sweepPlacesOf("/a:/b"), ["/a", "/b"]);
  assert.deepEqual(sweepPlacesOf(""), []);
});

test("the age threshold is 24 hours when LAUNCH_SWEEP_AGE_MS is unset or not all digits, and its value in milliseconds when all digits", () => {
  assert.equal(sweepAgeOf(undefined), 24 * HOUR_MS);
  assert.equal(sweepAgeOf("1h"), 24 * HOUR_MS);
  assert.equal(sweepAgeOf("0"), 0);
});

test("an interrupt cleans later scratch directories even if the first cannot be removed", () => {
  withPlace((place) => {
    const code = `
      import { execute } from "../scripts/launch.ts";
      import { createTempDir } from "../../_lib/sweep-temp-dirs.ts";
      import { chmodSync, writeFileSync } from "node:fs";
      await execute(async () => {
        const blocked = createTempDir("launch-proof-", process.argv[1]);
        writeFileSync(blocked + "/file", "test");
        chmodSync(blocked, 0);
        console.log(JSON.stringify([blocked, createTempDir("launch-media-", process.argv[1])]));
        process.emit("SIGTERM");
      }, false);
    `;
    const child = spawnSync(process.execPath, ["-e", code, place], {
      cwd: new URL(".", import.meta.url),
      encoding: "utf8",
    });
    const [blocked, media] = JSON.parse(child.stdout);
    chmodSync(blocked, 0o700);
    assert.equal(child.status, 143, child.stderr);
    assert.ok(!existsSync(media));
    assert.ok(existsSync(blocked + ".finished"));
  });
});
