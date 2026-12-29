import { reachability, standard } from "../fixtures/reachability.ts";

reachability([
  ["target", standard, { repair: true }],
  ["partial target", standard, { partial: true, repair: true }],
  [
    "partial kept",
    standard,
    { partial: true, repair: true, addition: true, breakOrdinary: true },
  ],
  ["partial conflict", standard, { partial: true, conflict: true }],
]);
