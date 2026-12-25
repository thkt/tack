import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { driver, type Drift } from "./_measurement.ts";
import { join } from "node:path";
import test from "node:test";
import {
  assertSucceeded,
  commitToBase,
  fixture,
  interceptGit,
  launchEnv,
  launchRecord,
  prepare,
  replayFixture,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

useLaunchFixture();

function run(
  f: ReturnType<typeof fixture>,
  step: "verify" | "integrate",
  drift?: Drift,
) {
  assertSucceeded(
    spawnSync(process.execPath, [driver, step], {
      encoding: "utf8",
      env: launchEnv(f, {
        MEASUREMENT_ROOT: worktreeOf(f),
        MEASUREMENT_DRIFT: JSON.stringify(drift ?? null),
      }),
    }),
  );
}

const measurementFixture = replayFixture(() => {
  const f = fixture();
  const files = Object.fromEntries(
    Array.from({ length: 100 }, (_, i) => [
      `tracked-${i}`,
      `${i}${"a".repeat(1024)}\n`,
    ]),
  );
  commitToBase(f, files);
  assertSucceeded(prepare(f));
  run(f, "verify");
  return f;
});

const changes = { unchanged: 0, small: 1, bulk: 100 } as const;
const drifts = (["independent", "joined", "apply"] as const).flatMap((at) =>
  (["addition", "deletion", "same mtime"] as const).map((edit) => ({
    at,
    edit,
  })),
);

for (const [name, changed] of Object.entries(changes))
  test("real integration checks each copy with a private index: " + name, () =>
    measure(changed),
  );
for (const drift of drifts)
  test(`real integration rejects original drift ${drift.edit} during ${drift.at}`, () =>
    measure(0, drift));

function measure(changed: number, drift?: Drift) {
  const f = measurementFixture();
  const root = worktreeOf(f);
  const count = drift && drift.edit !== "same mtime" ? 1 : 100;
  for (let i = 0; i < count; i++) {
    writeFileSync(join(root, "new-" + i), i + "u".repeat(1024) + "\n");
    if (i < changed)
      writeFileSync(join(root, "tracked-" + i), i + "b".repeat(1024) + "\n");
  }
  interceptGit(
    f,
    `${
      drift?.at === "apply"
        ? `if [ "$PWD" = "${worktreeOf(f)}" ] && [ "$1" = apply ] && [ "$2" = --whitespace=nowarn ]; then
'${process.execPath}' '${driver}' edit >/dev/null || exit 92
fi`
        : ""
    }
  if [ "$1" = fetch ]; then echo "$PWD" >> "$LOGS/fetches"; fi
  if [ "$1" = checkout ]; then
    [ ! -e .git/checkout-marker ] && [ ! -e tracked-0 ] || exit 93
    echo "$PWD" > .git/checkout-marker
    echo "$PWD" >> "$LOGS/checkouts"
  fi
case " $* " in *" write-tree "*)
if [ -n "$GIT_INDEX_FILE" ]; then
[ -s "$GIT_INDEX_FILE" ] || exit 91
: > "$LOGS/private-index"
fi;;
esac`,
  );
  run(f, "integrate", drift);
  const locations = (name: string) =>
    readFileSync(join(f.logs, name), "utf8").trimEnd().split("\n");
  const seeds = locations("fetches");
  assert.equal(seeds.length, 1);
  assert.equal(existsSync(seeds[0]), false);
  const copies = locations("checkouts");
  assert.equal(new Set(copies).size, 3);
  for (const dir of copies) {
    assert.equal(
      readFileSync(join(dir, ".git", "checkout-marker"), "utf8"),
      dir + "\n",
    );
    assert.equal(
      existsSync(join(dir, ".git", "objects", "info", "alternates")),
      false,
    );
  }
  if (drift) {
    assert.equal(launchRecord(worktreeOf(f)).integration, undefined);
    return;
  }
  const receipt = launchRecord(worktreeOf(f)).integration as {
    passed: boolean;
    dir: string;
    files: { path: string }[];
  };
  assert.equal(receipt.passed, true);
  assert.ok(receipt.files.some((item) => item.path === "independent.test.ts"));
  assert.ok(existsSync(join(f.logs, "private-index")));
  const roots = locations("hashes").map((line) => {
    const { root, tree } = JSON.parse(line);
    assert.match(tree, /^[0-9a-f]{40,64}$/);
    return root as string;
  });
  const { independentDir, branchDir } = JSON.parse(
    readFileSync(join(receipt.dir, ".git", "original.json"), "utf8"),
  );
  assert.equal(roots.filter((root) => root === independentDir).length, 2);
  assert.equal(roots.filter((root) => root === branchDir).length, 1);
  assert.ok(roots.includes(worktreeOf(f)));
  assert.ok(roots.includes(receipt.dir));
  for (let i = 0; i < 100; i++)
    assert.equal(
      readFileSync(join(receipt.dir, "tracked-" + i), "utf8"),
      i + (i < changed ? "b" : "a").repeat(1024) + "\n",
    );
}
