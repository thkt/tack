// @ts-expect-error
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../../_lib/gate_record.ts";
import { fixtureTree, fixtureGate, fixtureGit } from "./_fixture-tree.ts";
const original = { ...gate };
mock.module("../../_lib/gate_record.ts", () => ({
  ...original,
  git: fixtureGit(original.git),
  gateLocation: fixtureGate(original.gateLocation),
  treeHash: fixtureTree(original.treeHash),
}));
