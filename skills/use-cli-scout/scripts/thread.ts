#!/usr/bin/env bun
/// <reference types="node" />
import { readFileSync } from "node:fs";

declare const Bun: { YAML: { parse(input: string): unknown } };

function postId(value: unknown) {
  if (typeof value !== "string") return;
  if (/^\d+$/.test(value)) return value;
  const url = URL.parse(value);
  if (!url || !/(^|\.)(x|twitter)\.com$/.test(url.hostname)) return;
  return /\/status(?:es)?\/(\d+)(?:\/|$)/.exec(url.pathname)?.[1];
}

try {
  const id = postId(process.argv[2]);
  const posts = Bun.YAML.parse(readFileSync(0, "utf8"));
  if (!id || !Array.isArray(posts))
    throw new Error("Expected a post ID or URL and xr thread YAML.");
  const author = posts.find(
    (post) => post.id === id || postId(post.url) === id,
  )?.author;
  if (
    typeof author !== "string" ||
    !/^@\w+$/.test(author) ||
    author === "@unknown"
  ) {
    throw new Error("Requested post or author missing.");
  }
  console.log(JSON.stringify(posts.filter((post) => post.author === author)));
} catch (error) {
  console.error("Cannot select post author.", String(error));
  process.exitCode = 1;
}
