import {
  assessment,
  application,
  finding,
  missing,
  waived,
} from "../_evidence.ts";
import test from "node:test";
import assert from "node:assert/strict";
import {
  fixture,
  useLaunchFixture,
  commitFile,
  git,
} from "../../fixtures/_launch-fixture.ts";
useLaunchFixture();
test("repairing an independent lock in the same source file preserves the ordering waiver", () => {
  const { repo } = fixture();
  const source = "export const read = (x: unknown) => 1;\n";
  const item = {
    ...finding,
    evidence: { ...finding.evidence, occurrence: "queue.ts" },
  };
  const assess = () =>
    assessment(
      item,
      missing.self.treatments[0],
      {},
      [],
      git(repo, "show", "HEAD:queue.ts"),
    );
  commitFile(repo, "queue.ts", source + "export const lockOwner = () => 0;");
  const history = waived(assess());
  commitFile(repo, "queue.ts", source + "export const lockOwner = () => 1;");
  assert.deepEqual(
    application(history, assess(), true, "Only lockOwner changed").inherited,
    { round: 1, key: "1-self-1" },
  );
});
