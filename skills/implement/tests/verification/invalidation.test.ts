import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { preparedAt } from "../../scripts/launch-state.ts";
import { verify } from "../../scripts/verification/verify.ts";
import {
  startIssue,
  commitToBase,
  fakeGh,
  fakeRounds,
  assertStopped,
  fixture,
  git,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  sampleTest,
  useLaunchFixture,
  worktreeOf,
} from "../fixtures/_launch-fixture.ts";

useLaunchFixture();

for (const change of ["agreement", "base"]) {
  test(
    `a delayed comparison preserves the draft and the reason for its invalidation after ${change} changes`,
    { timeout: 60000 },
    async () => {
      const f = fixture();
      fakeRounds(f, {
        verify: [{ exit: 1 }, { exit: 1 }, { exit: 1 }],
        implement: [{ exit: 1 }, { exit: 1 }, { exit: 1 }],
      });
      const start = (issue: typeof ISSUE_REPLY) => {
        fakeGh(f, issue);
        assertStopped(startIssue(f), "verification-failed", "ask");
      };
      start(ISSUE_REPLY);
      const root = worktreeOf(f);
      const old = preparedAt(root)!;
      const changed = { ...ISSUE_REPLY, body: ISSUE_REPLY.body + " changed" };
      const draft = (dir: string, id: string) => {
        writeFileSync(join(dir, "result.test.ts"), sampleTest(id));
        return {
          session_id: id,
          result: JSON.stringify({ expected: id, findings: [] }),
        };
      };
      const approval = (id: string) => ({
        session_id: id,
        result: JSON.stringify({ reason: "matches", findings: [] }),
      });
      let original = "";
      let current: unknown;
      const snapshot = () => {
        const state = launchRecord(root);
        const [entry] = state.invalidated_work as {
          verification: Record<string, unknown>;
        }[];
        return {
          state,
          record: entry.verification,
          testSource: readFileSync(join(original, "result.test.ts"), "utf8"),
        };
      };
      let before: ReturnType<typeof snapshot> | undefined;
      const check = ({
        state,
        record,
        testSource,
      }: ReturnType<typeof snapshot>) => {
        assert.deepEqual(state.verification, current);
        assert.partialDeepStrictEqual(state, {
          invalidated_verification_dirs: [original],
          invalidated_work: [
            {
              reason: change,
              verification: { history: { original: { dir: original } } },
            },
          ],
        });
        assert.equal(testSource, sampleTest("first"));
        assert.equal(record.base, old.launch.base);
        assert.equal(record.body, ISSUE_REPLY.body);
        if (change === "base") {
          assert.notEqual(state.base, record.base);
          assert.equal(state.issue_digest, record.issue_digest);
        }
      };
      await verify(old, ISSUE_REPLY.body, async (dir) => {
        if (!original) {
          original = dir;
          return draft(dir, "first");
        }
        if (change === "agreement") {
          start(changed);
        } else {
          commitToBase(f, { "edition.txt": "updated" });
          const base = git(f.repo, "rev-parse", "HEAD");
          git(root, "merge", "--ff-only", base);
          rewriteLaunch(f, (record) => ({ ...record, base }));
        }
        start(ISSUE_REPLY);
        let submitted = false;
        assert.equal(
          await verify(preparedAt(root)!, ISSUE_REPLY.body, async (path) => {
            if (submitted) return approval("fresh");
            submitted = true;
            return draft(path, "latest");
          }),
          null,
        );
        current = launchRecord(root).verification;
        assert.partialDeepStrictEqual(current, {
          history: { original: { session_id: "latest", expected: "latest" } },
        });
        before = snapshot();
        return approval("late");
      });
      assert.ok(before);
      check(before);
      check(snapshot());
    },
  );
}
