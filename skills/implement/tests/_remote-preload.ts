/// <reference types="node" />
import { existsSync, readFileSync } from "node:fs";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const remote = process.env.LAUNCH_TEST_REMOTE_GIT;
if (remote) {
  childProcess.spawnSync = new Proxy(childProcess.spawnSync, {
    apply(spawn, receiver, args) {
      const [file, argv] = args;
      if (file === "git" && argv?.at(-2) === "remote" && argv.at(-1) === "-v")
        args[0] = remote;
      return Reflect.apply(spawn, receiver, args);
    },
  });
  syncBuiltinESMExports();
}

if (process.env.TEST_CHILD_LIMITS) {
  const roles = ["implement", "verify"];
  globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
    apply(timer, receiver, args) {
      if (args[1] !== 3_600_000 || !roles.length)
        return Reflect.apply(timer, receiver, args);
      const marker = process.env.LOGS + "/timeout-" + roles.shift();
      const deadline = Date.now() + 15000;
      const interval = setInterval(() => {
        if (!existsSync(marker) && Date.now() < deadline) return;
        clearInterval(interval);
        args[0]();
      }, 100);
      return interval;
    },
  });
}

if (
  process.env.TEST_FINAL_LIMIT &&
  readFileSync(process.env.LOGS + "/outcome", "utf8") === "wait"
) {
  globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
    apply(timer, receiver, args) {
      if (args[1] === 600_000)
        args[1] = process.env.TEST_FINAL_LIMIT === "incremental" ? 2000 : 300;
      return Reflect.apply(timer, receiver, args);
    },
  });
}
