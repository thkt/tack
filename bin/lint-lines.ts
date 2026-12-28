import { execFileSync } from "node:child_process";

interface Diagnostic {
  filename: string;
  code: string;
  message: string;
  severity: string;
  labels: { span: { line: number; column: number } }[];
}

const mode = process.argv[2];
const options = { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 } as const;
const { diagnostics }: { diagnostics: Diagnostic[] } = JSON.parse(
  execFileSync(
    process.execPath,
    ["run", "lint:style", "--format=json", mode],
    options,
  ),
);
if (!diagnostics.length) process.exit(0);

const diff = execFileSync(
  "git",
  [
    "-c",
    "core.quotePath=false",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "--no-renames",
    "--diff-filter=M",
    "--dst-prefix=b/",
    "-U0",
    mode === "--staged" ? "--cached" : "HEAD",
    "--",
    "bin",
    "hooks",
    "proofs",
    "skills",
  ],
  options,
);

const ranges = new Map<string, [number, number][]>();
for (const patch of diff.split(/^diff --git /m)) {
  const path = /^\+\+\+ b\/([^\t\n]+)/m.exec(patch)?.[1];
  if (!path) continue;
  const hunks = patch.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm);
  ranges.set(
    path,
    Array.from(hunks, ([, start, count = "1"]) => [
      Number(start),
      Number(count),
    ]),
  );
}

for (const { filename, labels, message, code, severity } of diagnostics) {
  const changed = ranges.get(filename);
  if (
    severity === "warning" &&
    changed &&
    labels.length &&
    !labels.some(({ span: { line } }) =>
      changed.some(([start, count]) => line >= start && line < start + count),
    )
  )
    continue;
  const { line, column } = labels[0]?.span ?? { line: 1, column: 1 };
  console.log(`${filename}:${line}:${column}: ${message} [${code}]`);
}
