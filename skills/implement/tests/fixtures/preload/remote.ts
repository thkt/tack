import { rmSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const remote = process.env.LAUNCH_TEST_REMOTE_GIT;
const logs = process.env.LOGS;
const success = (stdout: string) => ({
  status: 0,
  stdout,
  stderr: "",
  signal: null,
});

function fixedReply(path: string, script: Buffer, original: string) {
  if (
    existsSync(original) &&
    script.equals(readFileSync(original)) &&
    existsSync(path)
  )
    return success(readFileSync(path, "utf8"));
}

function fixedGh(dir: string, args: string[]) {
  const fixed = dir + "/fixed-gh";
  const command = join(dir, "../bin/commands/gh");
  const gh = existsSync(command) ? command + ".js" : join(dir, "../bin/gh");
  if (!existsSync(gh)) return;
  const script = readFileSync(gh);
  const reader = dir + "/publish-reader";
  if (existsSync(reader) && script.equals(readFileSync(reader))) {
    const [action, target] = args;
    const user = action === "api" && target === "user";
    if (
      !user &&
      (target !== "view" || (action !== "issue" && action !== "repo"))
    )
      return;
    const call = user ? "user" : action;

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
    return success(stdout);
  }
  const adjacent = (a: string, b: string) =>
    args.some((arg, i) => arg === a && args[i + 1] === b);
  const reply = (name: string) => fixedReply(join(dir, name), script, fixed);
  if (adjacent("api", "repos/owner/repo/pulls/9")) return reply("gh-one.json");
  if (adjacent("api", "user")) return reply("gh-user-reply.txt");
  if (args.includes("api") && args.some((arg) => arg.endsWith("/pulls"))) {
    const result = reply("gh-pulls-reply.json");
    if (result) writeFileSync(dir + "/gh-pulls-args", args.join("\n") + "\n");
    return result;
  }
  return reply(
    adjacent("repo", "view") ? "gh-repo-reply.json" : "gh-reply.json",
  );
}

if (logs) {
  childProcess.spawnSync = new Proxy(childProcess.spawnSync, {
    apply(spawn, receiver, args) {
      const [file, argv] = args;
      if (
        file === "./bin/rein" &&
        argv?.[0] === "--repo" &&
        argv[2] === "selection" &&
        process.env.TEST_SELECTION
      ) {
        writeFileSync(logs + "/selection-input", args[2].input);
        return success(process.env.TEST_SELECTION);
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
        const result =
          args[2]?.encoding === "utf8" &&
          existsSync(remote) &&
          fixedReply(
            logs + "/git-remotes.txt",
            readFileSync(remote),
            logs + "/fixed-remote",
          );
        if (result) return result;
        args[0] = remote;
      }
      return Reflect.apply(spawn, receiver, args);
    },
  });
  syncBuiltinESMExports();
}

function expireAtMarker(
  timeout: number,
  marker: () => string | undefined,
  limit: number,
  poll: number,
) {
  globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
    apply(timer, receiver, args) {
      const file = args[1] === timeout && marker();
      if (!file) return Reflect.apply(timer, receiver, args);
      const deadline = Date.now() + limit;
      const interval = setInterval(() => {
        if (!existsSync(file) && Date.now() < deadline) return;
        clearInterval(interval);
        args[0]();
      }, poll);
      return interval;
    },
  });
}

if (process.env.TEST_CHILD_LIMITS) {
  const markers = ["implement", "plan", "verify"].map(
    (role) => logs + "/timeout-" + role,
  );
  expireAtMarker(3_600_000, () => markers.shift(), 15000, 100);
}

if (
  process.env.TEST_FINAL_LIMIT &&
  readFileSync(logs + "/outcome", "utf8") === "wait"
) {
  const marker = logs + "/final-ready";
  rmSync(marker, { force: true });
  expireAtMarker(
    600_000,
    () => marker,
    Number(process.env.TEST_FINAL_LIMIT),
    10,
  );
}
