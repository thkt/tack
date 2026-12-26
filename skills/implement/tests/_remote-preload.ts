import { rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const remote = process.env.LAUNCH_TEST_REMOTE_GIT;
const logs = process.env.LOGS;
function fixedGh(dir: string, args: string[]) {
  const fixed = dir + "/fixed-gh";
  const command = join(dir, "../bin/commands/gh");
  const gh = existsSync(command) ? command + ".js" : join(dir, "../bin/gh");
  if (!existsSync(gh)) return;
  const script = readFileSync(gh);
  const reader = dir + "/publish-reader";
  if (existsSync(reader) && script.equals(readFileSync(reader))) {
    const call =
      args[0] === "issue" && args[1] === "view"
        ? "issue"
        : args[0] === "api" && args[1] === "user"
          ? "user"
          : args[0] === "repo" && args[1] === "view"
            ? "repo"
            : null;
    if (!call) return;
    const path = dir + "/publish-gh-state.json";
    const state = JSON.parse(readFileSync(path, "utf8"));
    state.counts[call] = (state.counts[call] ?? 0) + 1;
    writeFileSync(path, JSON.stringify(state));
    const stdout =
      call === "user"
        ? "launch-test\n"
        : readFileSync(
            dir + (call === "repo" ? "/publish-repo" : "/gh-reply.json"),
            "utf8",
          );
    return { status: 0, stdout, stderr: "", signal: null };
  }
  if (!existsSync(fixed) || !script.equals(readFileSync(fixed))) return;
  const adjacent = (a: string, b: string) =>
    args.some((arg, i) => arg === a && args[i + 1] === b);
  const pulls =
    args.includes("api") && args.some((arg) => arg.endsWith("/pulls"));
  if (pulls) writeFileSync(dir + "/gh-pulls-args", args.join("\n") + "\n");
  const name = adjacent("api", "user")
    ? "gh-user-reply.txt"
    : pulls
      ? "gh-pulls-reply.json"
      : adjacent("repo", "view")
        ? "gh-repo-reply.json"
        : "gh-reply.json";
  const path = dir + "/" + name;
  if (!existsSync(path)) return;
  return {
    status: 0,
    stdout: readFileSync(path, "utf8"),
    stderr: "",
    signal: null,
  };
}

if (logs) {
  childProcess.spawnSync = new Proxy(childProcess.spawnSync, {
    apply(spawn, receiver, args) {
      const [file, argv] = args;
      if (file === "bun" && argv?.[0] === "install") {
        const fixed = logs + "/fixed-bun";
        const bun = join(logs, "../bin/bun");
        if (
          existsSync(fixed) &&
          process.env.PATH?.startsWith(
            join(logs, "../bin/commands") + ":" + join(logs, "../bin") + ":",
          ) &&
          !existsSync(join(logs, "../bin/commands/bun")) &&
          existsSync(bun) &&
          readFileSync(bun).equals(readFileSync(fixed))
        )
          return { status: 0, stdout: null, stderr: null, signal: null };
      }
      if (file === "gh" && argv && args[2]?.encoding === "utf8") {
        const result = fixedGh(logs, argv);
        if (result) return result;
      }
      if (
        remote &&
        file === "git" &&
        argv?.at(-2) === "remote" &&
        argv.at(-1) === "-v"
      ) {
        const fixture = logs + "/fixed-remote";
        const path = logs + "/git-remotes.txt";
        if (
          existsSync(fixture) &&
          existsSync(remote) &&
          existsSync(path) &&
          args[2]?.encoding === "utf8" &&
          readFileSync(remote).equals(readFileSync(fixture))
        )
          return {
            status: 0,
            stdout: readFileSync(path, "utf8"),
            stderr: "",
            signal: null,
          };
        args[0] = remote;
      }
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
  const marker = process.env.LOGS + "/final-ready";
  rmSync(marker, { force: true });
  const limit = Number(process.env.TEST_FINAL_LIMIT);
  globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
    apply(timer, receiver, args) {
      if (args[1] !== 600_000) return Reflect.apply(timer, receiver, args);
      const deadline = Date.now() + limit;
      const interval = setInterval(() => {
        if (!existsSync(marker) && Date.now() < deadline) return;
        clearInterval(interval);
        args[0]();
      }, 10);
      return interval;
    },
  });
}
