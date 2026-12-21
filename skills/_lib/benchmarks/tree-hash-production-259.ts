/// <reference types="node" />
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import * as child from "node:child_process";
import { cpSync, statSync, writeFileSync } from "node:fs";
import { cpus, loadavg, platform, arch } from "node:os";
import { join } from "node:path";
// @ts-expect-error
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../gate_record.ts";
import { legacyTreeHash } from "./legacy-tree-hash-259.ts";
import { createTempDir, removeTempDir } from "../sweep-temp-dirs.ts";
import {
  integrationScenario,
  legacyInventory,
} from "../../implement/tests/_tree-hash-integration.ts";

const production = gate.treeHash;
const execute = spawnSync;
const childModule = { ...child };
type Sample = { ms: number; calls: number; bytes: number };
let active: Sample | null = null;
mock.module("node:child_process", () => ({
  ...childModule,
  spawnSync: (...args: Parameters<typeof spawnSync>) => {
    if (active && args[0] === "git") active.calls++;
    const result = execute(...args);
    const index = args[2]?.env?.GIT_INDEX_FILE;
    if (active && index)
      active.bytes = statSync(index, { throwIfNoEntry: false })?.size ?? 0;
    return result;
  },
}));
let implementation: typeof production = legacyTreeHash;
let samples: Sample[] = [];
let trace: (string | null)[] = [];
function measured(root: string, paths?: string[]) {
  const sample = { ms: 0, calls: 0, bytes: 0 };
  active = sample;
  const start = performance.now();
  try {
    const tree = implementation(root, paths);
    if (implementation === legacyTreeHash && tree && paths)
      legacyInventory(root, tree, paths);
    trace.push(tree);
    return tree;
  } finally {
    sample.ms = performance.now() - start;
    samples.push(sample);
    active = null;
  }
}
mock.module("../gate_record.ts", () => ({ ...gate, treeHash: measured }));
const { integrateCopy } =
  await import("../../implement/scripts/integration.ts");
const summary = () => ({
  hashCalls: samples.length,
  gitCalls: samples.reduce((n, s) => n + s.calls, 0),
  hashMs: Math.round(samples.reduce((n, s) => n + s.ms, 0)),
  finalIndexBytesSum: samples.reduce((n, s) => n + s.bytes, 0),
  peakFinalIndexBytes: Math.max(0, ...samples.map((s) => s.bytes)),
  load: loadavg(),
});
console.log(
  JSON.stringify({
    platform: platform(),
    arch: arch(),
    cpus: cpus().length,
    load: loadavg(),
    bun: execute(process.execPath, ["--revision"], {
      encoding: "utf8",
    }).stdout.trim(),
    git: gate.git(["--version"], process.cwd()),
    payloadCharacters: 65536,
    integrationRepeats: 3,
    timingIncludesCleanup: true,
  }),
);
for (const count of (process.env.TACK259_COUNTS ?? "0,100,1000")
  .split(",")
  .map(Number)) {
  for (const changes of new Set([0, Math.min(1, count), count])) {
    const template = createTempDir("production259-template-");
    try {
      assert.notEqual(gate.git(["init", "-q"], template), null);
      for (let i = 0; i < count / 2; i++)
        writeFileSync(join(template, `data-${i}`), i + "a".repeat(65536));
      assert.notEqual(gate.git(["add", "."], template), null);
      for (let i = Math.ceil(count / 2); i < count; i++)
        writeFileSync(join(template, `data-${i}`), i + "a".repeat(65536));
      let expected: (string | null)[] = [];
      for (const mode of ["before", "production"]) {
        const root = createTempDir("production259-trial-");
        try {
          cpSync(template, root, { recursive: true });
          implementation = mode === "before" ? legacyTreeHash : production;
          trace = [];
          samples = [];
          assert.ok(measured(root));
          trace = [];
          samples = [];
          for (let round = 0; round < 5; round++) {
            for (let i = 0; i < changes; i++)
              writeFileSync(
                join(root, `data-${i}`),
                i + String(round % 2).repeat(65536),
              );
            assert.ok(measured(root));
          }
          assert.ok(samples.every((s) => s.calls >= 3));
          if (mode === "before") expected = trace;
          else assert.deepEqual(trace, expected);
          console.log(
            JSON.stringify({
              path: "repeated",
              count,
              changes,
              mode,
              ...summary(),
            }),
          );
        } finally {
          removeTempDir(root);
        }
      }
    } finally {
      removeTempDir(template);
    }
    let expected: (string | null)[] = [];
    for (const mode of ["before", "production"]) {
      implementation = mode === "before" ? legacyTreeHash : production;
      trace = [];
      samples = [];
      let totalMs = 0;
      for (let round = 0; round < 3; round++) {
        const result = await integrationScenario(integrateCopy, count, changes);
        assert.equal(result.problem, null);
        assert.equal(result.joined, true);
        totalMs += result.ms;
      }
      if (mode === "before") expected = trace;
      else assert.deepEqual(trace, expected);
      assert.ok(samples.every((s) => s.calls >= 3));
      console.log(
        JSON.stringify({
          path: "integrateCopy",
          count,
          changes,
          mode,
          totalMs: Math.round(totalMs),
          ...summary(),
        }),
      );
    }
  }
}
