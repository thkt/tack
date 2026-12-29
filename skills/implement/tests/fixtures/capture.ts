import { writeFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import {
  type Fixture,
  reused,
  executable,
  fakeClaude,
  SESSION_REPLY,
  SESSION_CHANGE,
  run,
  assertSucceeded,
  worktreeOf,
  finalize,
  implementAt,
  gateDir,
  CLEAN,
  fakeReviewer,
  rewriteLaunch,
  reviewOut,
  prepared,
  FAKE,
} from "./launcher.ts";

export const WAIT_FOR_CAPTURE = `echo $$ >> "$LOGS/capture-pids"
sleep 60 &
echo $! >> "$LOGS/capture-pids"
wait
`;

export const PNG = Buffer.from("shot");

export const reportMedia = (...names: string[]) =>
  `echo '${JSON.stringify(names)}' > "$last.json"\nexit 0\n`;

export const WRITE_PNG = `cp "$LOGS/shot.png" "$last/list.png"\n${reportMedia("list.png")}`;

export const SCREEN = "app.tsx";

const WRITE_SCREEN = `echo screen >> ${SCREEN}\n`;

export function fakeCapture(f: Fixture, body: string): void {
  writeFileSync(
    join(f.bin, "capture-preload.mjs"),
    `import { spawnSync } from "node:child_process";
if (process.argv[1] === ${JSON.stringify(join(import.meta.dirname, "../../scripts/capture/runner.ts"))}) {
  const ran = spawnSync("fake-capture", process.argv.slice(2), { stdio: "inherit" });
  if (ran.signal) process.kill(process.pid, ran.signal);
  process.exit(ran.status ?? 1);
}`,
  );
  executable(
    f,
    FAKE,
    `#!/bin/sh
echo call >> "$LOGS/capture-calls"
printf '%s\\n' "$@" > "$LOGS/capture-args"
last=$2
${body}`,
  );
}

export function writeCaptureScript(
  f: Fixture,
  script = "export default () => {}",
): void {
  writeFileSync(join(gateDir(worktreeOf(f)), "capture.ts"), script);
}

export function planCapture(f: Fixture) {
  rewriteLaunch(f, (stored) => ({ ...stored, capture_required: true }));
  writeCaptureScript(f);
}

export const captureReady = reused((session = WRITE_SCREEN): Fixture => {
  const f = prepared({ check: "true" });
  writeFileSync(join(f.logs, "shot.png"), PNG);
  planCapture(f);
  fakeClaude(f, session + SESSION_CHANGE + SESSION_REPLY);
  assertSucceeded(implementAt(f));
  return f;
});

export function capturing(body = WRITE_PNG, session?: string): Fixture {
  const f = captureReady(session);
  fakeCapture(f, body);
  return f;
}

export const captureAt = (f: Fixture, env: Record<string, string> = {}) =>
  run(f, { action: "capture", worktree: worktreeOf(f) }, env);

export function capturedAndReviewed(f: Fixture): void {
  assertSucceeded(captureAt(f));
  fakeReviewer(f, CLEAN);
  assert.equal(reviewOut(f).verdict, "accepted");
  assertSucceeded(finalize(f));
}
