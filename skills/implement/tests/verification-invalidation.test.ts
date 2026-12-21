import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { digestOf, preparedAt } from "../scripts/launch-state.ts";
import { verify } from "../scripts/verification.ts";
import {
  assertSucceeded,
  commitToBase,
  fakeGh,
  fakeRounds,
  fixture,
  git,
  ISSUE_REPLY,
  launchRecord,
  rewriteLaunch,
  run,
  sampleTest,
  useLaunchFixture,
  worktreeOf,
} from "./_launch-fixture.ts";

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
        const plan = assertSucceeded(
          run(f, ["start", "42", "--repo", f.repo, "--no-publish"]),
        );
        assert.notEqual(
          run(f, (plan.next as { args: string[] }).args).status,
          0,
        );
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
      const snapshot = () => ({
        state: launchRecord(root),
        record: JSON.parse(
          readFileSync(join(original, ".git", "verification.json"), "utf8"),
        ),
        testSource: readFileSync(join(original, "result.test.ts"), "utf8"),
      });
      let before: ReturnType<typeof snapshot> | undefined;
      const check = ({
        state,
        record,
        testSource,
      }: ReturnType<typeof snapshot>) => {
        assert.deepEqual(state.verification, current);
        assert.ok(
          JSON.stringify(state).includes(original),
          "missing link to the original draft",
        );
        assert.equal(testSource, sampleTest("first"));
        assert.equal(record.base, old.launch.base);
        assert.equal(record.body, ISSUE_REPLY.body);
        const { verification: _, ...rest } = state;
        const history = JSON.stringify([rest, record]).replaceAll(original, "");
        if (change === "agreement") {
          assert.ok(
            history.includes(digestOf(changed)) ||
              history.includes(JSON.stringify(changed.body)) ||
              /:"(?:agreement|requirements|issue)"|(?:requirements|agreement|issue).chang|chang[a-z]*.(?:requirements|agreement|issue)|合意.{0,6}変/i.test(
                history,
              ),
            "missing agreement change",
          );
        } else {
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
        assert.match(JSON.stringify(current), /latest/);
        before = snapshot();
        return approval("late");
      });
      assert.ok(before);
      check(before);
      check(snapshot());
    },
  );
}
