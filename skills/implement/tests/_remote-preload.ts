/// <reference types="node" />
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const remote = process.env.LAUNCH_TEST_REMOTE_GIT;
if (remote) {
  childProcess.spawnSync = new Proxy(childProcess.spawnSync, {
    apply(spawn, receiver, args) {
      const [file, argv] = args;
      if (file === "git" && argv?.at(-2) === "remote" && argv.at(-1) === "-v") args[0] = remote;
      return Reflect.apply(spawn, receiver, args);
    },
  });
  syncBuiltinESMExports();
}
