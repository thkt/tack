import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { junitReport, type JUnitCase, proofEnv } from "../proof.ts";
import { assertionImports } from "./assertion-imports.ts";

export interface MeasuredCase extends JUnitCase {
  nodeAssertions?: number;
}

export function junitCommand(
  command: string[],
  path: string,
  xml: string,
  preload?: string,
) {
  return [
    ...command,
    "./" + path,
    ...(preload ? ["--preload", preload] : []),
    "--reporter=junit",
    "--reporter-outfile=" + xml,
  ];
}

export const readJUnit = (xml: string, path: string) =>
  junitReport(existsSync(xml) ? readFileSync(xml, "utf8") : "", path);

interface AssertionTrace {
  preload: string;
  env: NodeJS.ProcessEnv;
  collect(cases: MeasuredCase[]): string | undefined;
}

export const assertionTrace = (
  dir: string,
  path: string,
  xml: string,
  enabled: boolean,
): AssertionTrace | string | undefined => {
  if (!enabled) return;
  const file = realpathSync(join(dir, path));
  const original = readFileSync(file, "utf8");
  if (!original.includes("assert")) return;
  const imports = assertionImports(path, original);
  if (typeof imports === "string") return imports;
  if (!imports.length) return;
  const preload = xml + ".preload.mjs";
  const report = xml + ".assert";
  let source = Buffer.from(original);
  for (const { start, end, name } of imports) {
    const binding = name.endsWith("/strict") ? "strictMode" : "normal";
    const wrapper = xml + "." + binding + ".cjs";
    writeFileSync(
      wrapper,
      "module.exports = require(" +
        JSON.stringify(preload) +
        ")." +
        binding +
        ";",
    );
    source = Buffer.concat([
      source.subarray(0, start),
      Buffer.from(JSON.stringify(wrapper)),
      source.subarray(end),
    ]);
  }
  const loader = path.endsWith("tsx")
    ? "tsx"
    : path.endsWith("jsx")
      ? "jsx"
      : path.endsWith("ts")
        ? "ts"
        : "js";
  writeFileSync(
    preload,
    `import { afterEach, beforeEach } from "bun:test";
import { plugin } from "bun";
import { appendFileSync } from "node:fs";
import plain from "node:assert";
import strict from "node:assert/strict";

let loaded = false;
plugin({ name: "test-assertions", setup(build) {
  build.onLoad({ filter: new RegExp("^" + RegExp.escape(${JSON.stringify(file)}) + "$") }, () => {
    loaded = true;
    return { contents: ${JSON.stringify(source.toString())}, loader: "${loader}" };
  });
} });
const record = value => appendFileSync(${JSON.stringify(report)}, value + "\\n");
let count;
beforeEach(() => {
  if (!loaded || count !== undefined) record("unattributed");
  count = 0;
});
afterEach(() => {
  record(count);
  count = undefined;
});
const counted = fn => function(...args) {
  if (count !== undefined) count++;
  return Reflect.apply(fn, this, args);
};
const instrument = base => Object.assign(counted(base), Object.fromEntries(Object.entries(base).map(([key, value]) =>
  [key, key !== "fail" && typeof value === "function" && /^[a-z]/.test(key) ? counted(value) : value])));
const normal = instrument(plain);
const strictMode = instrument(strict);
normal.strict = strictMode.strict = strictMode;
export { normal, strictMode };
`,
  );
  return {
    preload,
    env: proofEnv(),
    collect(cases: MeasuredCase[]) {
      const executed = cases.filter((item) => !item.skipped);
      const counts = existsSync(report)
        ? readFileSync(report, "utf8").trim().split("\n")
        : [];
      if (
        counts.length !== executed.length ||
        counts.some((value) => !/^\d+$/.test(value))
      )
        return "Cannot attribute node:assert calls: " + path;
      executed.forEach((item, index) => {
        item.nodeAssertions = Number(counts[index]);
      });
    },
  };
};
