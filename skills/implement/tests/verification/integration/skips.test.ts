import { reachability, standard, all } from "../fixtures/reachability.ts";

reachability([
  ["repair returns", standard, { repair: true, skipped: true }],
  ["base failure", all, { boundary: true, skipped: true }],
  ["partial addition", all, { partial: true, addition: true, skipped: true }],
  ["product throws", all, { throws: true, skipped: true }],
  ["product removed", standard, { partial: true, removed: true }],
]);
