import type { Prepared } from "../../../scripts/launch/state.ts";
// oxlint-disable-next-line no-restricted-imports
import { mock } from "bun:test";
import { existsSync, renameSync } from "node:fs";
import { treeHash } from "../../../../_lib/gate.ts";
import * as state from "../../../scripts/launch/state.ts";
import * as verification from "../../../scripts/verification/independent.ts";
import * as integration from "../../../scripts/verification/join.ts";

await mock.module("../../../scripts/verification/independent.ts", () => ({
  ...verification,
  verify: async () => null,
  passedIntegration: () => true,
  pendingVerification: () => false,
  reviewTree: ({ gate: { root }, stored, launch }: Prepared) => {
    const tree = treeHash(root);
    const status = state.worktreeStateOf(root, stored, launch);
    const problem =
      !status.done &&
      status.dirty &&
      state.objectOf(stored.integration)?.tree !== tree
        ? state.unverifiedCheck("Unjoined edit.")
        : null;
    return { tree, problem };
  },
}));
await mock.module("../../../scripts/verification/join.ts", () => ({
  ...integration,
  integrateCopy: async (
    { gate, stored, launchPath }: Prepared,
    _session: unknown,
    _ask: unknown,
    _drift: unknown,
    action: string,
  ) => {
    stored.integration = { tree: treeHash(gate.root), action };
    state.writeLaunch(launchPath, stored);
    return null;
  },
}));
const { preparedAt } = state;
const file = process.env.LAUNCH_TEST_REPLACEMENT;
await mock.module("../../../scripts/launch/state.ts", () => ({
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
