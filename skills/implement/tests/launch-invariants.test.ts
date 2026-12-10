/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { introducedMatches, type Judgment, type Match } from "../scripts/proof.ts";
import { recheckOf } from "../scripts/rechecks.ts";
import { type Found } from "../scripts/scope.ts";

const SAME_TEXT_FIRST: Match = { file: "a.ts", text: "x", line: 1, end_line: 1 };
const SAME_TEXT_SECOND: Match = { file: "a.ts", text: "x", line: 5, end_line: 5 };
const OTHER_TEXT: Match = { file: "b.ts", text: "y", line: 2, end_line: 2 };
const UNIVERSE = [SAME_TEXT_FIRST, SAME_TEXT_SECOND, OTHER_TEXT];

const listsUpTo = (length: number): Match[][] =>
  length === 0 ? [[]] : [[], ...listsUpTo(length - 1).flatMap((list) => UNIVERSE.map((match) => [...list, match]))];

const subsets = UNIVERSE.reduce<Match[][]>((sets, match) => [...sets, ...sets.map((set) => [...set, match])], [[]]);

const keyOf = ({ file, text }: Match): string => `${file}\n${text}`;

const countOf = (matches: Match[], key: string): number => matches.filter((match) => keyOf(match) === key).length;

const exceeds = (matches: Match[], base: Match[]): boolean => matches.some((match) => countOf(matches, keyOf(match)) > countOf(base, keyOf(match)));

test("introducedMatches keeps, in order, as many matches of each file and text as the current tree has beyond the base, for every pair of lists of up to 3 matches", () => {
  const lists = listsUpTo(3);
  for (const base of lists) {
    for (const current of lists) {
      const introduced = introducedMatches(base, current);
      const label = JSON.stringify({ base, current, introduced });
      for (const key of new Set(UNIVERSE.map(keyOf))) {
        assert.equal(countOf(introduced, key), Math.max(0, countOf(current, key) - countOf(base, key)), label);
      }
      let from = 0;
      for (const match of introduced) {
        const at = current.indexOf(match, from);
        assert.ok(at >= 0, label);
        from = at + 1;
      }
    }
  }
});

const fails = (matches: Match[]): Judgment => ({ verdict: "fails", output: "", matches });
const PASSES: Judgment = { verdict: "passes", output: "", matches: [] };
const UNRUNNABLE: Judgment = { verdict: "unrunnable", reason: "timeout", output: "" };

const JUDGMENTS = [PASSES, UNRUNNABLE, ...subsets.map(fails)];

const FOUNDS: (Found & { inScope: Match[] })[] = [
  { failed: "git diff did not run", inScope: [] },
  ...subsets.map((inScope) => ({ scope: new Map(UNIVERSE.map(({ file }) => [file, inScope.filter((match) => match.file === file)])), inScope })),
];

const SCOPE_RECORDS: [boolean, Record<string, unknown>][] = [
  [true, { basis: "in-scope", in_scope: [] }],
  [false, { basis: "in-scope" }],
  [false, { basis: "proven", in_scope: [] }],
  [false, { basis: "proven" }],
];

const matchesOf = (judgment: Judgment): Match[] => (judgment.verdict === "fails" ? (judgment.matches ?? []) : []);

test("recheckOf judges a required finding from its proof alone, for every combination of proof kind, basis, base, earlier, and current result, and of changed lines", async () => {
  let cases = 0;
  for (const kind of ["test", "ast-grep"]) {
    for (const [scoped, recorded] of SCOPE_RECORDS) {
      for (const base of JUDGMENTS) {
        for (const earlier of subsets) {
          for (const now of JUDGMENTS) {
            for (const found of FOUNDS) {
              cases += 1;
              let scopeCalls = 0;
              const scope = async (): Promise<Found> => {
                scopeCalls += 1;
                return found;
              };
              const entry = { key: "1-self-1", proof: { kind }, base, current: fails(earlier), ...recorded };
              const recheck = await recheckOf(entry, now, scope);
              const label = JSON.stringify({ kind, scoped, base, earlier, now, inScope: found.inScope, failed: "failed" in found, recheck });
              const current = matchesOf(now);
              const beyondBase = exceeds(current, matchesOf(base));
              const scopeRead = kind === "ast-grep" && scoped && now.verdict === "fails";
              assert.equal(recheck.key, "1-self-1", label);
              assert.equal(recheck.current, now, label);
              assert.notEqual(recheck.reason, "", label);
              assert.equal(scopeCalls, scopeRead ? 1 : 0, label);
              if (now.verdict === "unrunnable") assert.equal(recheck.state, "unrunnable", label);
              else if (now.verdict === "passes") {
                assert.equal(recheck.state, "fixed", label);
                assert.deepEqual(recheck.out_of_scope, scoped ? [] : undefined, label);
              }
              else if (kind === "test") assert.equal(recheck.state, "open", label);
              else if (scoped && "failed" in found) assert.equal(recheck.state, "unrunnable", label);
              else if (scoped) {
                const touched = current.filter((match) => found.inScope.includes(match));
                assert.equal(recheck.state, touched.length === 0 && !beyondBase ? "fixed" : "open", label);
                assert.deepEqual(recheck.in_scope, touched, label);
                assert.deepEqual(recheck.out_of_scope, current.filter((match) => !found.inScope.includes(match)), label);
              } else {
                const left = exceeds(earlier, matchesOf(base)) ? beyondBase : current.length > 0;
                assert.equal(recheck.state, left ? "open" : "fixed", label);
              }
            }
          }
        }
      }
    }
  }
  assert.equal(cases, 2 * SCOPE_RECORDS.length * JUDGMENTS.length * subsets.length * JUDGMENTS.length * FOUNDS.length);
});
