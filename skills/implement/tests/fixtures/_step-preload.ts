import type { Prepared } from "../../scripts/launch-state.ts";
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import { treeHash } from "../../../_lib/gate_record.ts";
import * as state from "../../scripts/launch-state.ts";
import * as verification from "../../scripts/verification/verify.ts";
import * as integration from "../../scripts/verification/integration.ts";

await mock.module("../../scripts/verification/verify.ts", () => ({
  ...verification,
  verify: async () => null,
  passedIntegration: () => true,
  pendingVerification: () => false,
  reviewTree: ({ gate: { root } }: Prepared) => ({
    tree: treeHash(root),
    problem: null,
  }),
}));
await mock.module("../../scripts/verification/integration.ts", () => ({
  ...integration,
  integrateCopy: async () => null,
}));
const { preparedAt } = state;
const file = process.env.LAUNCH_TEST_REPLACEMENT;
await mock.module("../../scripts/launch-state.ts", () => ({
  ...state,
  preparedAt(worktree: string) {
    const prepared = preparedAt(worktree);
    if (prepared && file && existsSync(file))
      renameSync(file, prepared.launchPath);
    return prepared;
  },
  appliedImplementation: (stored: Record<string, unknown>) => ({
    tree: state.finishedSessionOf(stored)
      ? state.objectOf(stored.implement)?.tree
      : stored.previous_implementation,
    base: stored.base,
  }),
}));
