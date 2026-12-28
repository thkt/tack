import assert from "node:assert/strict";
import test from "node:test";
import { hasReference } from "../../scripts/publish/body.ts";

test("publication detects references in prose even next to code, punctuation or Markdown escapes", () => {
  for (const input of [
    "a/#7",
    "v1.#7",
    "x-@someone",
    "path/to/@someone",
    "someone#7",
    "GH-7",
    "gh-7",
    "修正 GH-7",
    "(GH-7)",
    "@someone@other",
    "#7#8",
    "@a/b#7",
    "x@someone#7",
    "_@someone_",
    "は#7",
    "x@a-gh-1",
    "thkt/tack#83",
    "foo\\#7",
    "x\\GH-7",
    "x\\\\@a",
    "\\@a",
    "@a\\@b",
    "`x`@owner",
    "`@owner",
    "\\`@someone`",
    "https://example.com/a<@someone",
    "ftp://example.com/@someone",
    "example.com/@someone",
    "[a](url)@owner",
    "- x\n- @owner",
    "`x`https://example.com/@someone",
    "https://example.com/a\\<b/@someone",
    "https://example.com/\n\n@owner",
    "&#64;someone",
  ])
    assert.equal(hasReference(input), true, input);
});

test("publication accepts code, email addresses and HTTP URLs without editing Markdown", () => {
  for (const input of [
    "see https://www.npmjs.com/package/@types/node",
    "see https://example.com/page#7",
    "see https://example.com/`x`/@someone",
    "user@example.com",
    "ops@high-1.example.com",
    "x@aGH-1",
    "`@someone` and `#7`",
    "Use ``a ` #7 @user ``` b`` here.",
    "```ts\n@owner #7\n```",
    "~~~\nCloses #7\n~~~",
  ])
    assert.equal(hasReference(input), false, input);
});
