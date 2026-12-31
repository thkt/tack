// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import * as gate from "../../../../_lib/gate.ts";
import { fixtureTree, fixtureGate } from "../tree.ts";
const original = { ...gate };
await mock.module("../../../../_lib/gate.ts", () => ({
  ...original,
  gateLocation: fixtureGate(original.gateLocation),
  treeHash: fixtureTree(original.treeHash),
}));
