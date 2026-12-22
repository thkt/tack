/// <reference types="node" />
import assert from "node:assert/strict";
import test from "node:test";
import { quoteReferences } from "../scripts/quote.ts";

const outsideCodeOf = (text: string): string => {
  const delimiters: { at: number; length: number }[] = [];
  for (const run of text.matchAll(/`+/g)) {
    const backslashes = (
      /\\*$/.exec(text.slice(0, run.index)) as RegExpExecArray
    )[0].length;
    if (backslashes % 2 === 0)
      delimiters.push({ at: run.index, length: run[0].length });
  }
  let outside = "";
  let copied = 0;
  for (let open = 0; open < delimiters.length; open += 1) {
    const close = delimiters.findIndex(
      (delimiter, index) =>
        index > open && delimiter.length === delimiters[open].length,
    );
    if (close === -1) continue;
    outside += `${text.slice(copied, delimiters[open].at)}\u0000`;
    copied = delimiters[close].at + delimiters[close].length;
    open = close;
  }
  return outside + text.slice(copied);
};

const withoutUrlsOf = (text: string): string =>
  text.replace(/(^|\s)https?:\/\/[^\s<]*/gi, "$1 ");

const linksLeftIn = (quoted: string): string[] => {
  const plain = withoutUrlsOf(outsideCodeOf(quoted));
  const references = plain.match(/#\d+|gh-\d+/gi) ?? [];
  const mentions = plain.matchAll(/@[A-Za-z0-9-]+/g).filter(({ index }) => {
    const before = plain[index - 1] ?? "";
    if (/[A-Za-z0-9]/.test(before)) return false;
    return !(before === "\\" && /[A-Za-z0-9]/.test(plain[index - 2] ?? ""));
  });
  return [...references, ...mentions.map((found) => found[0])];
};

const backtickAfterOddBackslashesIn = (text: string): boolean =>
  text.matchAll(/\\*`/g).some((found) => found[0].length % 2 === 0);

test("quoteReferences quotes a reference or mention after a slash, dot, hyphen, user name, non-ASCII letter, or underscore, GH-number in any case, a mention whose name holds a GH-number, and words written back to back", () => {
  const cases: [string, string][] = [
    ["a/#7", "`a/#7`"],
    ["v1.#7", "`v1.#7`"],
    ["x-@someone", "x-`@someone`"],
    ["path/to/@someone", "path/to/`@someone`"],
    ["someone#7", "`someone#7`"],
    ["GH-7", "`GH-7`"],
    ["gh-7", "`gh-7`"],
    ["@someone@other", "`@someone@other`"],
    ["#7#8", "`#7#8`"],
    ["@a/b#7", "`@a/b#7`"],
    ["x@someone#7", "x@someone`#7`"],
    ["x@a.b#7", "x@a`.b#7`"],
    ["_@someone_", "_`@someone`_"],
    ["は#7", "は`#7`"],
    ["x@aGH-1", "x`@aGH-1`"],
    ["x@a-gh-1", "x`@a-gh-1`"],
    ["x@aGH-1#7", "x`@aGH-1#7`"],
    ["x@a.bGH-1", "x@a`.bGH-1`"],
    ["ops@high-1.example.com", "ops`@high-1`.example.com"],
    ["see thkt/tack#83 for the filing", "see `thkt/tack#83` for the filing"],
    ["ping @gh-1 now", "ping `@gh-1` now"],
    ["user@high-1.com", "user`@high-1`.com"],
    ["x@foogh-1", "x`@foogh-1`"],
    ["@gh-1", "`@gh-1`"],
    ["@foogh-12x", "`@foogh-12x`"],
  ];
  for (const [input, expected] of cases)
    assert.equal(quoteReferences(input), expected, input);
});

test("quoteReferences drops the backslash GitHub removes before a quoted # or @ and joins that word to the word before it, keeps an unquoted one, keeps a prefix from crossing an escape pair, and doubles a lone backslash before an added opening backtick", () => {
  const cases: [string, string][] = [
    ["foo\\#7", "foo`#7`"],
    ["x\\@someone", "x\\@someone"],
    ["x\\GH-7", "x\\\\`GH-7`"],
    ["x\\\\GH-7", "x\\\\`GH-7`"],
    ["x\\\\@a", "x\\\\`@a`"],
    ["\\\\#1", "\\\\`#1`"],
    ["x\\@aGH-1", "x`@aGH-1`"],
    ["@a\\@b", "`@a@b`"],
    ["#1\\#1", "`#1#1`"],
    ["a\\.b#7", "a\\.`b#7`"],
  ];
  for (const [input, expected] of cases)
    assert.equal(quoteReferences(input), expected, input);
});

test("quoteReferences keeps a URL that starts a line or follows a space, also across an escape pair or a code span, and an email address, as they are", () => {
  const inputs = [
    "see https://www.npmjs.com/package/@types/node",
    "see https://example.com/page#7",
    "see https://example.com/a\\_b/@someone",
    "see https://example.com/a\\_b#7",
    "see https://example.com/`x`/@someone",
    "user@example.com",
  ];
  for (const input of inputs) {
    assert.equal(quoteReferences(input), input);
  }
});

test("quoteReferences quotes a mention in or after a URL that does not follow a space, that ends at < even after a backslash, that follows a code span or starts inside one, or that is not http or https", () => {
  const cases: [string, string][] = [
    ["<https://example.com>@someone", "<https://example.com>`@someone`"],
    ['"https://example.com/@someone"', '"https://example.com/`@someone`"'],
    ["https://example.com/a<@someone", "https://example.com/a<`@someone`"],
    ["ftp://example.com/@someone", "ftp://example.com/`@someone`"],
    ["example.com/@someone", "example.com/`@someone`"],
    ["`x`https://example.com/@someone", "`x`https://example.com/`@someone`"],
    [
      "see https://example.com/a\\<b/@someone",
      "see https://example.com/a\\<b/`@someone`",
    ],
    ["`a https://example.com/`@someone", "`a https://example.com/` `@someone`"],
  ];
  for (const [input, expected] of cases)
    assert.equal(quoteReferences(input), expected, input);
});

test("quoteReferences keeps words already in a code span and adds a space between an input code span and a quoted word", () => {
  assert.equal(quoteReferences("`@someone` and `#7`"), "`@someone` and `#7`");
  assert.equal(quoteReferences("`x`@owner"), "`x` `@owner`");
});

test("quoteReferences leaves no reference, no linkable mention, and no escaped added backtick for every sequence of up to four of x, @a, #1, GH-1, backslash, slash, dot, hyphen, underscore, and space", () => {
  const parts = ["x", "@a", "#1", "GH-1", "\\", "/", ".", "-", "_", " "];
  let inputs = [""];
  const failures: string[] = [];
  for (let length = 1; length <= 4; length += 1) {
    inputs = inputs.flatMap((input) => parts.map((part) => input + part));
    for (const input of inputs) {
      const quoted = quoteReferences(input);
      const left = linksLeftIn(quoted);
      if (left.length > 0 || backtickAfterOddBackslashesIn(quoted))
        failures.push(
          `${JSON.stringify(input)} -> ${JSON.stringify(quoted)} leaves ${left.join(", ")}`,
        );
    }
  }
  assert.deepEqual(failures, []);
});

test("stray and escaped backticks keep the following mentions and Issue numbers in code spans", () => {
  for (const text of [
    "Running `foo before @owner and #7 logs on load.",
    "Type \\` then @someone and `x` logs #7.",
    "Passing a ` to the shell makes @someone see #7 on load.",
    "Writing \\`@someone` in a reply pings #7 on load.",
  ]) {
    const quoted = quoteReferences(text);
    assert.match(quoted, /@someone|@owner/);
    assert.match(quoted, /#7/);
    assert.doesNotMatch(outsideCodeOf(quoted), /@[A-Za-z0-9-]+|#\d+/, quoted);
  }
});

test("quoting preserves existing spans and separates adjacent references", () => {
  const spans =
    "Running `npm i @types/node` after `gh issue view #12` logs on load.";
  assert.equal(quoteReferences(spans), spans);
  assert.equal(
    quoteReferences(
      "Running `npm i @types/node` with ` before @owner and #7 logs.",
    ),
    "Running `npm i @types/node` with \\` before ``@owner`` and ``#7`` logs.",
  );
  assert.equal(
    quoteReferences("Run `x`@owner and \\#9 now."),
    "Run `x` `@owner` and `#9` now.",
  );
});
