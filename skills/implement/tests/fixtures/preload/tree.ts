// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../../../../_lib/gate.ts";
import { fixtureTree, fixtureGate } from "../tree.ts";
const original = { ...gate };
const read = fixtureTree((root, paths, expected) => {
  if (expected === undefined) return original.treeHash(root, paths);
  return original.treeMatches(root, expected, paths) ? expected : null;
});
await mock.module("../../../../_lib/gate.ts", () => ({
  ...original,
  gateLocation: fixtureGate(original.gateLocation),
  treeHash: read,
  treeMatches: (root: string, tree: string, paths?: string[]) =>
    read(root, paths, tree) === tree,
}));
