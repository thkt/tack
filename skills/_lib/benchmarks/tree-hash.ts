/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { arch, platform } from "node:os";
// @ts-expect-error
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../gate_record.ts";
import { createTempDir, removeTempDir } from "../sweep-temp-dirs.ts";
import { candidate } from "./tree-hash-candidates.ts";
import {
  integrationScenario,
  legacyInventory,
} from "../../implement/tests/_tree-hash-integration.ts";

let current = candidate(false);
let trace: (string | null)[] = [];
mock.module("../gate_record.ts", () => ({
  ...gate,
  treeHash: (root: string, paths?: string[]) => {
    const tree = current.hash(root);
    if (tree && paths) legacyInventory(root, tree, paths);
    trace.push(tree);
    return tree;
  },
}));
const { integrateCopy } =
  await import("../../implement/scripts/integration.ts");
const summarize = () => ({
  hashCalls: current.samples.length,
  gitCalls: current.samples.reduce((n, s) => n + s.calls, 0),
  hashMs: Math.round(current.samples.reduce((n, s) => n + s.ms, 0)),
  finalIndexBytesSum: current.samples.reduce((n, s) => n + s.bytes, 0),
  peakFinalIndexBytes: Math.max(0, ...current.samples.map((s) => s.bytes)),
});
console.log(
  JSON.stringify({
    platform: platform(),
    arch: arch(),
    runtime: process.version,
    bun: spawnSync(process.execPath, ["--revision"], {
      encoding: "utf8",
    }).stdout.trim(),
    git: gate.git(["--version"], process.cwd()),
    bytesPerFile: 65_536,
    integrationRepeats: 3,
  }),
);
for (const count of [0, 100, 1000]) {
  for (const changed of new Set([0, 1, count])) {
    if (count === 0 && changed !== 0) continue;
    const changes = Math.min(count, changed);
    const root = createTempDir("tree-hash-benchmark-");
    try {
      assert.notEqual(gate.git(["init", "-q"], root), null);
      for (let i = 0; i < count / 2; i++)
        writeFileSync(join(root, `data-${i}`), i + "a".repeat(65_536));
      assert.notEqual(gate.git(["add", "."], root), null);
      for (let i = Math.ceil(count / 2); i < count; i++)
        writeFileSync(join(root, `data-${i}`), i + "a".repeat(65_536));
      let expected: (string | null)[] = [];
      for (const seed of [false, true]) {
        const trial = createTempDir("tree-hash-trial-");
        try {
          cpSync(root, trial, { recursive: true });
          current = candidate(seed);
          trace = [];
          assert.ok(current.hash(trial));
          current.samples.length = 0;
          for (let round = 0; round < 5; round++) {
            for (let i = 0; i < changes; i++)
              writeFileSync(
                join(trial, `data-${i}`),
                i + String(round % 2).repeat(65_536),
              );
            trace.push(current.hash(trial));
          }
          if (seed) assert.deepEqual(trace, expected);
          else expected = trace;
          console.log(
            JSON.stringify({
              path: "repeated",
              count,
              changes,
              seed,
              ...summarize(),
            }),
          );
        } finally {
          removeTempDir(trial);
        }
      }
    } finally {
      removeTempDir(root);
    }
    let expected: (string | null)[] = [];
    for (const seed of [false, true]) {
      current = candidate(seed);
      trace = [];
      let totalMs = 0;
      for (let round = 0; round < 3; round++) {
        const result = await integrationScenario(integrateCopy, count, changes);
        assert.equal(result.problem, null);
        assert.equal(result.joined, true);
        totalMs += result.ms;
      }
      if (seed) assert.deepEqual(trace, expected);
      else expected = trace;
      console.log(
        JSON.stringify({
          path: "integrateCopy",
          count,
          changes,
          seed,
          totalMs: Math.round(totalMs),
          ...summarize(),
        }),
      );
    }
  }
}
mock.restore();
