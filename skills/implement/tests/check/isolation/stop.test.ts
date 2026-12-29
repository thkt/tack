import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import {
  checkedPackage,
  commitToBase,
  fixture,
  launchEnv,
  useLaunchFixture,
} from "../../fixtures/launcher.ts";
import { waitFor } from "../../fixtures/process.ts";

useLaunchFixture();

for (const mode of ["signal", "timeout"])
  for (const detached of [false, true])
    test(
      `isolated check cleans a TERM-resistant group on ${mode}, detached=${detached}`,
      { timeout: 20000 },
      async () => {
        const f = fixture();
        const marker = join(f.logs, "child");
        commitToBase(f, {
          ...checkedPackage("sh check.sh"),
          "check.sh": 'if [ "$REIN_FULL" = 1 ]; then exec bun worker.ts; fi\n',
          "worker.ts": `
      import { spawn } from "node:child_process";
      spawn("sh", ["-c", 'trap "" TERM; echo "$$ $PWD" > "$LOGS/child.tmp" && mv "$LOGS/child.tmp" "$LOGS/child" || exit 1; while :; do sleep 1; done'], { detached: ${detached}, stdio: "ignore" });
      setInterval(() => {}, 1000);
    `,
        });
        const child = spawn(
          process.execPath,
          [
            "-e",
            `
    import { execute } from "${join(import.meta.dirname, "../../../scripts/launch.ts")}";
    import { checkTurn } from "${join(import.meta.dirname, "../../../scripts/check.ts")}";
    import { treeHash } from ${JSON.stringify(new URL("../../../../_lib/gate.ts", import.meta.url).pathname)};
    const timer = globalThis.setTimeout;
    if (${mode === "timeout"}) globalThis.setTimeout = (fn, ms, ...args) => timer(fn, ms === 600000 ? 2500 : ms, ...args);
    process.exitCode = await execute(async () => {
      const result = await checkTurn({gate:{root:process.cwd(),dir:${JSON.stringify(f.logs)}},stored:{}},treeHash(process.cwd()),["bun","run","check:feedback"]);
      return { action: "run", ok: result?.timed_out === true };
    }, false);
  `,
          ],
          { cwd: f.repo, env: launchEnv(f), stdio: "ignore" },
        );
        const closed = new Promise<number | null>((resolve) =>
          child.once("close", resolve),
        );
        assert.ok(await waitFor(() => existsSync(marker), 10000));
        const [id, ...parts] = readFileSync(marker, "utf8").trim().split(" ");
        const pid = Number(id);
        assert.ok(Number.isSafeInteger(pid) && pid > 1 && pid <= 0x7fffffff);
        const cwd = parts.join(" ");
        assert.ok(cwd.startsWith("/"));
        const alive = () => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        try {
          if (mode === "signal") child.kill("SIGTERM");
          assert.equal(await closed, mode === "signal" ? 143 : 0);
          assert.ok(
            await waitFor(() => !alive() && !existsSync(dirname(cwd)), 1500),
          );
        } finally {
          if (alive()) process.kill(pid, "SIGKILL");
        }
      },
    );
